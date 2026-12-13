import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="32000000-0000-0000-0000-000000000001";
const dealId="33000000-0000-0000-0000-000000000002";
const docId="34000000-0000-0000-0000-000000000003";
const scope={application_id:id,deal_id:dealId};
const record={...scope,id:docId,title:"Договор № 1",document_kind:"deal_contract",versions:[]};
const docFile={version_no:1,file_name:"draft.pdf",scan_state:"pending",client_shared_at:null};
const prepared={id:docId,version:1,url:"https://storage.example.test/upload",key:"test-key"};
const item={id,assigned_telegram_id:111,status:"В работе",service:"Снять квартиру",clients:{full_name:"Учебный клиент"}};
const currentDeal={id:dealId,application_id:id,revision:1,stage:"preparation",history:[]};
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));

async function crm(t,respond,{role="owner",deal=currentDeal}={}){
  const calls=[],uploads=[],confirmations=[];
  let allow=true;
  const ui=new JSDOM(html.replace("<main>","<main data-session-watch>"),{
    url:"https://crm.test.invalid/",runScripts:"dangerously",beforeParse(w){
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.confirm=text=>{confirmations.push(text);return allow;};
      w.fetch=async (target,options)=>{
        if(target===prepared.url){
          uploads.push(options);
          return new Response(null,{status:200});
        }
        assert.equal(target,"/crm-api");
        const request=JSON.parse(options.body);
        if(request.action==="login")return Response.json({token:"synthetic",role,telegram_id:111});
        if(request.action==="apps")return Response.json([item]);
        if(request.action==="application_deal")return Response.json(deal);
        calls.push(request);
        const result=await respond(request);
        return result instanceof Response?result:Response.json(result);
      };
    }
  });
  t.after(()=>ui.window.close());
  const w=ui.window,doc=w.document;
  const button=text=>[...doc.querySelectorAll("button")].find(node=>node.textContent===text);
  const click=text=>{const b=button(text);assert.ok(b,text);b.click();};
  const rows=()=>doc.getElementById("rows").textContent;
  const message=()=>doc.getElementById("message").textContent;
  async function until(check){
    for(let i=0;i<100;i++){
      if(check())return;
      await tick();
    }
    throw Error(rows()+" "+message());
  }
  function submit(form){form.dispatchEvent(new w.Event("submit",{cancelable:true}));}
  function upload(form,name="draft.pdf"){
    const input=form.querySelector('input[type="file"]');
    Object.defineProperty(input,"files",{value:[new w.File(["%PDF-Synthetic"],name,{type:"application/pdf"})]});
    submit(form);
  }
  submit(doc.getElementById("form"));
  await until(()=>button("Сделка"));
  click("Сделка");
  await until(()=>button(deal?"Подписать":"Открыть сделку"));
  return {calls,uploads,confirmations,doc,button,click,rows,message,until,upload,submit,confirm:value=>{allow=value;}};
}

test("owner uses scoped upload and versions; quarantine, explicit share and revocation keep the same application",async t=>{
  const versions=[];
  const ui=await crm(t,r=>{
    if(r.action==="document_list")return versions.length?[{...record,versions}]:[];
    if(r.action==="document_reserve")return {...prepared,version:versions.length+1};
    if(r.action==="document_confirm")versions.push({...docFile,version_no:r.version});
    if(r.action==="document_share")versions[r.version-1].client_shared_at=r.share?"2030-01-01":null;
    return {ok:true};
  });
  ui.click("Документы сделки");
  await ui.until(()=>ui.button("Загрузить документ"));
  assert.deepEqual(ui.calls,[{action:"document_list",...scope}]);
  assert.match(ui.rows(),/Учебный клиент/);
  const form=ui.doc.getElementById("dealDocumentForm");
  assert.equal(form.elements.namedItem("parent"),null);
  const kind=form.elements.namedItem("document_kind");
  kind.value="deal_contract";kind.onchange();
  assert.equal(form.elements.namedItem("title").value,"Договор");
  form.elements.namedItem("title").value=record.title;
  ui.upload(form);ui.submit(form);
  await ui.until(()=>ui.rows().includes("в карантине"));
  assert.equal(ui.uploads.length,1);
  assert.equal(ui.uploads[0].redirect,"error");
  assert.equal(ui.button("Открыть клиенту версию 1"),undefined);
  assert.equal(ui.button("Скачать версию 1 · draft.pdf"),undefined);
  versions[0].scan_state="clean";
  ui.click("Обновить результаты проверки");
  await ui.until(()=>ui.button("Открыть клиенту версию 1"));
  ui.confirm(false);ui.click("Открыть клиенту версию 1");
  assert.match(ui.confirmations[0],/Договор № 1.*draft.pdf/);
  assert.equal(ui.calls.some(r=>r.action==="document_share"),false);
  ui.confirm(true);ui.click("Открыть клиенту версию 1");
  await ui.until(()=>ui.button("Закрыть доступ к версии 1"));
  ui.upload(ui.button("Загрузить новую версию").closest("form"));
  await ui.until(()=>ui.rows().includes("Версия 2"));
  assert.equal(ui.button("Открыть клиенту версию 2"),undefined);
  ui.click("Закрыть доступ к версии 1");
  await ui.until(()=>ui.button("Открыть клиенту версию 1"));
  assert.deepEqual(ui.calls.filter(r=>r.action==="document_share").map(r=>[r.id,r.version,r.share]),
    [[docId,1,true],[docId,1,false]]);
  const reservations=ui.calls.filter(r=>r.action==="document_reserve");
  assert.equal(reservations.length,2);
  assert.equal(reservations[1].id,docId);
  for(const r of reservations){
    assert.equal(r.deal_id,dealId);
    assert.equal(r.document_kind,"deal_contract");
    assert.deepEqual(r.parent,{kind:"application",id});
  }
  for(const r of ui.calls.filter(r=>r.action==="document_list"))assert.deepEqual(r,{action:"document_list",...scope});
});

test("act selection required; retry keeps its request ID and never sends an automatic share",async t=>{
  const ui=await crm(t,r=>r.action==="document_list"?[]:new Response(null,{status:503}));
  ui.click("Документы сделки");
  await ui.until(()=>ui.button("Загрузить документ"));
  const form=ui.doc.getElementById("dealDocumentForm");
  ui.upload(form);
  assert.equal(ui.calls.length,1);
  const kind=form.elements.namedItem("document_kind");
  kind.value="deal_act";kind.onchange();
  ui.submit(form);
  await ui.until(()=>!ui.button("Загрузить документ").disabled);
  ui.submit(form);
  await ui.until(()=>!ui.button("Загрузить документ").disabled);
  assert.equal(ui.calls.length,3);
  assert.equal(ui.calls[1].document_kind,"deal_act");
  assert.equal(ui.calls[1].title,"Акт");
  assert.deepEqual(ui.calls[2],ui.calls[1]);
  assert.equal(ui.uploads.length,0);
});

test("without an existing deal or without owner rights there is no documents shortcut",async t=>{
  for(const options of [{role:"partner"},{deal:null}]){
    const ui=await crm(t,()=>null,options);
    assert.equal(ui.button("Документы сделки"),undefined);
    assert.equal(ui.calls.length,0);
  }
});

test("unrelated or incomplete documents never render; retry stays scoped",async t=>{
  for(const invalid of [{application_id:docId},{deal_id:docId},{document_kind:undefined},{versions:[null]}]){
    const ui=await crm(t,()=>[{...record,...invalid}]);
    ui.click("Документы сделки");
    await ui.until(()=>ui.button("Повторить загрузку документов сделки"));
    assert.doesNotMatch(ui.rows(),/Договор № 1/);
    assert.equal(ui.button("Загрузить документ"),undefined);
    ui.click("Повторить загрузку документов сделки");
    await ui.until(()=>ui.calls.length===2);
    assert.deepEqual(ui.calls[1],{action:"document_list",...scope});
  }
});

test("returning to applications ignores a late list and a late reservation",async t=>{
  for(const action of ["document_list","document_reserve"]){
    const late=Promise.withResolvers();
    const ui=await crm(t,r=>r.action===action?late.promise:[]);
    ui.click("Документы сделки");
    if(action==="document_reserve"){
      await ui.until(()=>ui.button("Загрузить документ"));
      const form=ui.doc.getElementById("dealDocumentForm"),kind=form.elements.namedItem("document_kind");
      kind.value="deal_act";kind.onchange();
      ui.upload(form);
    }
    await ui.until(()=>ui.calls.at(-1)?.action===action);
    ui.doc.getElementById("apps").click();
    await ui.until(()=>ui.button("Сделка"));
    late.resolve(action==="document_list"?[record]:prepared);
    await tick();
    assert.equal(ui.doc.getElementById("heading").textContent,"Заявки");
    assert.equal(ui.uploads.length,0);
    assert.equal(ui.button("Загрузить документ"),undefined);
  }
});
