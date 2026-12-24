import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5),property=id(6);
const flags="data-tenant-intake data-tenant-photos data-tenant-catalog-publication data-tenant-catalog-edit data-tenant-owner-draft";
const read="tenant_owner_draft_state",write="tenant_owner_draft_create";
const makeTeam=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));

async function crm(t,{mode=flags,origin="http://127.0.0.1:25466",role="owner",handler}={}){
  const events=[];
  const data={members:[makeTeam(A,role),makeTeam(B,role)],operation:"sale",canCreate:true,confirmations:[],accepted:true};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url:origin,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.confirm=message=>{data.confirmations.push(message);return data.accepted;};
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body),{action,agency_id}=body;
        events.push(body);
        const custom=await handler?.(body,data);
        if(custom)return custom;
        if(action==="tenant_login")return Response.json({memberships:data.members,user_id:staff,token:"synthetic"});
        if(action==="tenant_memberships")return Response.json(data.members);
        if(action==="tenant_applications")return Response.json([{id:agency_id===A?X:Y,agency_id,
          status:"Новая",service:agency_id===A?"Продажа недвижимости":"Сдать недвижимость",
          details:"Частные данные заявки <b>текст</b>"}]);
        if(action===read)return Response.json({agency_id,id:body.id,operation:agency_id===A?data.operation:"rent",can_create:agency_id===A?data.canCreate:true});
        if(action===write){
          data.canCreate=false;
          return Response.json({agency_id,id:body.id,request_id:body.request_id,property_id:property,replayed:false});
        }
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document,el=s=>doc.querySelector(s);
  const btn=(name,node=doc)=>node&&[...node.querySelectorAll("button")].find(x=>x.textContent===name);
  const field=name=>el("dialog [aria-label='"+name+"']");
  const status=()=>el("dialog [role=status]")?.textContent||el("#message").textContent;
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick();}throw Error(status()+" "+el("#rows").textContent);};
  const select=agency=>{
    el("#agency-chooser").value=agency;
    el("#agency-chooser").dispatchEvent(new w.Event("change"));
  };
  const draft=(name,value)=>{const input=field(name);assert.ok(input,name);input.value=value;input.dispatchEvent(new w.Event("input",{bubbles:true}));};
  const submit=()=>el("dialog form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  const open=async()=>{await until(()=>btn("Карточка объекта"));btn("Карточка объекта").click();await until(()=>el("dialog"));};
  const close=()=>btn("Закрыть",el("dialog")).click();
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>el("#rows article"));
  return {el,w,data,btn,field,status,until,select,draft,submit,open,close,events};
}

test("owner draft is only offered in the fully paired loopback owner interface",async t=>{
  for(const options of [{mode:flags.replace(" data-tenant-owner-draft","")},
    {mode:flags.replace(" data-tenant-catalog-edit","")},{role:"realtor"},{origin:"https://crm.invalid"}]){
    const ui=await crm(t,options);assert.equal(ui.btn("Карточка объекта"),undefined);
    assert.ok(!ui.events.some(x=>x.action===read||x.action===write));
  }
});

test("narrow reviewed draft fields, explicit confirmation and no automatic publication",async t=>{
  const ui=await crm(t);await ui.open();await ui.until(()=>ui.field("Название объекта"));
  assert.equal(ui.el("dialog").textContent.includes("Частные данные"),false);
  ui.draft("Название объекта","<b>Карточка</b>");
  ui.draft("Адрес объекта (необязательно)","а".repeat(301));ui.submit();
  assert.match(ui.status(),/до 300 символов/);
  ui.draft("Адрес объекта (необязательно)","");ui.data.accepted=false;ui.submit();
  assert.ok(!ui.events.some(x=>x.action===write));
  ui.data.accepted=true;ui.submit();await ui.until(()=>ui.status().includes("Скрытая карточка создана"));
  const writes=ui.events.filter(x=>x.action===write);assert.equal(writes.length,1);
  assert.deepEqual(Object.keys(writes[0]).sort(),["action","address","agency_id","id","kind","operation","request_id","title"]);
  assert.deepEqual([writes[0].agency_id,writes[0].id,writes[0].operation,writes[0].title],[A,X,"sale","<b>Карточка</b>"]);
  assert.ok(!ui.events.some(x=>x.action==="tenant_catalog_set_publication"));
  await ui.open();await ui.until(()=>ui.el("dialog").textContent.includes("уже связана"));
  assert.equal(ui.btn("Создать скрытую карточку"),undefined);
});

test("lost acknowledgement leaves the exact command, scoped to its agency and application",async t=>{
  let ack;
  const ui=await crm(t,{handler(body,data){
    if(body.action!==write)return;
    if(ack)return Response.json(ack);
    ack={agency_id:A,id:X,request_id:body.request_id,property_id:property,replayed:true};
    data.canCreate=false;throw Error("Lost response");
  }});
  await ui.open();await ui.until(()=>ui.field("Название объекта"));
  ui.draft("Название объекта","Первый черновик");ui.submit();
  await ui.until(()=>ui.btn("Повторить создание"));ui.close();ui.select(B);
  await ui.until(()=>ui.el("#rows article")?.textContent.includes("Сдать недвижимость"));
  await ui.open();await ui.until(()=>ui.field("Название объекта"));
  assert.equal(ui.field("Название объекта").value,"");assert.equal(ui.btn("Повторить создание"),undefined);
  ui.close();ui.select(A);await ui.until(()=>ui.el("#rows article")?.textContent.includes("Продажа недвижимости"));
  await ui.open();await ui.until(()=>ui.btn("Повторить создание"));
  ui.btn("Повторить создание").click();await ui.until(()=>ui.status().includes("Скрытая карточка создана"));
  const writes=ui.events.filter(x=>x.action===write);assert.deepEqual(writes,[writes[0],writes[0]]);
});

test("stale service requires a fresh review; revoked membership removes draft controls",async t=>{
  const ui=await crm(t,{handler(body,data){
    if(body.action===write){
      data.operation="rent";
      return new Response("hidden reason",{status:409});
    }
  }});
  await ui.open();await ui.until(()=>ui.field("Название объекта"));
  ui.draft("Название объекта","Несохранённое значение");ui.submit();
  await ui.until(()=>ui.field("Название объекта")?.value===""&&ui.el("dialog").textContent.includes("Аренда"));
  assert.match(ui.status(),/Проверьте текущее состояние/);
  ui.data.members=[makeTeam(B,"owner")];ui.w.dispatchEvent(new ui.w.Event("focus"));
  await ui.until(()=>!ui.el("dialog")&&ui.el("#agency-chooser").value===B);
  assert.equal(ui.el("#rows").textContent.includes("Несохранённое значение"),false);
});
