import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5);
const base={revision:"9007199254740993",published_at:"2026-12-24T05:30:18+00:00",kind:"apartment",operation:"rent",
  price_rub:"3500000.17",area_m2:"44.15",rooms:2,address:"Учебный адрес",description:"Текст <b>только текст</b>",
  rent_commission_percent:65,publishable:true};
const stateA={...base,id:X,agency_id:A,title:"Учебная квартира A"};
const stateB={...base,id:Y,agency_id:B,title:"Учебная квартира Б"};
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
const flags="data-tenant-intake data-tenant-photos data-tenant-catalog-publication data-tenant-catalog-edit";
const team=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});

async function crm(t,{mode=flags,origin="http://127.0.0.1:25464",role="owner",handler}={}){
  const events=[];
  const data={members:[team(A,role),team(B,role)],states:{[A]:{...stateA},[B]:{...stateB}},confirmations:[]};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url:origin,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.confirm=message=>{data.confirmations.push(message);return true;};
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.fetch=async (path,options)=>{
        if(path==="/crm-photo"){
          const x=data.states[options.headers["X-Agency-Id"]];
          return Response.json([{id:x.id,title:x.title,address:x.address,published_at:x.published_at}]);
        }
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body),{action}=body;
        events.push(body);
        const custom=await handler?.(body,data);
        if(custom)return custom;
        if(action==="tenant_login")return Response.json({memberships:data.members,user_id:staff,token:"synthetic"});
        if(action==="tenant_memberships")return Response.json(data.members);
        if(action==="tenant_catalog_publication_state")return Response.json(data.states[body.agency_id]);
        if(action==="tenant_catalog_edit_property"){
          const x=data.states[body.agency_id];
          if(x.revision!==body.expected_revision)return new Response("internal details",{status:409});
          const revision=(BigInt(x.revision)+1n).toString();
          data.states[body.agency_id]={...x,...body.fields,revision,published_at:null};
          return Response.json({agency_id:body.agency_id,id:body.id,request_id:body.request_id,revision,published_at:null,changed:true});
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
  const props=async()=>{btn("Недвижимость").click();await until(()=>btn("Фотографии"));};
  const open=async()=>{btn("Редактировать карточку").click();await until(()=>field("Название"));};
  const close=()=>btn("Закрыть",el("dialog")).click();
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden);
  return {el,w,data,btn,field,status,until,select,draft,submit,props,open,close,events};
}

test("edit is opt-in only after local paired publication and is not offered to a realtor",async t=>{
  for(const options of [{mode:flags.replace(" data-tenant-catalog-edit","")},{mode:flags.replace(" data-tenant-catalog-publication","")}]) {
    const ui=await crm(t,options);await ui.props();
    assert.equal(ui.btn("Редактировать карточку"),undefined);
  }
  for(const options of [{role:"realtor"},{origin:"https://crm.invalid"}]){
    const ui=await crm(t,options);assert.equal(ui.btn("Редактировать карточку"),undefined);
    assert.ok(!ui.btn("Недвижимость")||ui.btn("Недвижимость").hidden);
  }
});

test("valid exact decimals and bounded fields submit only the reviewed revision; publish is a separate action",async t=>{
  const ui=await crm(t);await ui.props();await ui.open();
  assert.equal(ui.field("Цена, ₽").value,"3500000.17");
  assert.equal(ui.field("Публичное описание").value,base.description);
  assert.equal(ui.el("dialog b"),null);
  ui.draft("Цена, ₽","1e12");ui.submit();
  assert.match(ui.status(),/Проверьте поля/);
  assert.equal(ui.events.filter(x=>x.action==="tenant_catalog_edit_property").length,0);
  ui.draft("Цена, ₽","999999999999,99");ui.draft("Площадь, м²","9999999,99");ui.draft("Комнат (0 — студия)","0");
  ui.draft("Назначение","sale");
  assert.equal(ui.field("Комиссия с арендатора, %").disabled,true);
  ui.submit();await ui.until(()=>ui.status().includes("Изменения сохранены"));
  const writes=ui.events.filter(x=>x.action==="tenant_catalog_edit_property");
  assert.equal(writes.length,1);const [w]=writes;
  assert.equal(w.expected_revision,base.revision);assert.equal(w.id,X);assert.equal(w.agency_id,A);
  assert.ok(w.request_id);assert.equal(w.fields.price_rub,"999999999999.99");assert.equal(w.fields.area_m2,"9999999.99");
  assert.equal(w.fields.rooms,0);assert.equal(w.fields.rent_commission_percent,null);
  assert.deepEqual(Object.keys(w.fields).sort(),["address","area_m2","description","kind","operation","price_rub","rent_commission_percent","rooms","title"]);
  assert.equal(ui.data.states[A].published_at,null);assert.equal(ui.events.some(x=>x.action==="tenant_catalog_set_publication"),false);
  assert.ok(ui.btn("Публикация"));
});

test("same-scope routine recheck keeps draft but changed revision discards it",async t=>{
  let pending,delay=false;
  const ui=await crm(t,{handler(body){
    if(delay&&body.action==="tenant_memberships")return new Promise(resolve=>{pending=resolve;});
  }});
  await ui.props();await ui.open();
  ui.draft("Название","Черновик первого агентства");delay=true;
  ui.w.dispatchEvent(new ui.w.Event("focus"));await ui.until(()=>pending);
  assert.equal(ui.field("Название"),null);delay=false;pending(Response.json(ui.data.members));
  await ui.until(()=>ui.field("Название"));assert.equal(ui.field("Название").value,"Черновик первого агентства");
  ui.data.states[A]={...stateA,title:"Новая проверенная версия",revision:"9007199254740994"};
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await ui.until(()=>ui.field("Название")?.value==="Новая проверенная версия");
  assert.match(ui.status(),/Карточка изменилась/);
  ui.select(B);await ui.until(()=>!ui.el("dialog"));await ui.props();await ui.open();
  assert.equal(ui.field("Название").value,stateB.title);
});

test("uncertain response is scoped and retries precisely; publication blocked until checking it",async t=>{
  let first=true,ack;
  const ui=await crm(t,{handler(body,data){
    if(body.action!=="tenant_catalog_edit_property")return;
    if(!first)return Response.json(ack);
    first=false;
    const revision=(BigInt(body.expected_revision)+1n).toString();
    data.states[A]={...stateA,...body.fields,revision,published_at:null};
    ack={agency_id:A,id:X,request_id:body.request_id,revision,changed:true,published_at:null};
    throw Error("response lost");
  }});
  await ui.props();await ui.open();ui.draft("Название","Новая карточка");ui.submit();
  await ui.until(()=>ui.btn("Повторить сохранение"));ui.close();
  ui.select(B);await ui.props();await ui.open();
  assert.equal(ui.btn("Повторить сохранение"),undefined);assert.equal(ui.field("Название").value,stateB.title);
  ui.close();ui.select(A);await ui.props();
  ui.btn("Публикация").click();assert.match(ui.status(),/неподтверждённое редактирование/);
  ui.btn("Редактировать карточку").click();await ui.until(()=>ui.btn("Повторить сохранение"));
  ui.btn("Повторить сохранение").click();await ui.until(()=>ui.status().includes("Изменения сохранены"));
  const writes=ui.events.filter(x=>x.action==="tenant_catalog_edit_property");
  assert.deepEqual(writes,[writes[0],writes[0]]);
  assert.equal(ui.el("dialog"),null);
});

test("conflict requires a new review, direct denial and revoked owner clear the form",async t=>{
  let conflict=true;
  const ui=await crm(t,{handler(body,data){
    if(body.action==="tenant_catalog_edit_property"&&conflict){
      conflict=false;data.states[A]={...stateA,title:"Версия после конфликта",revision:"9007199254740994"};
      return new Response("internal hidden reason",{status:409});
    }
    if(body.action==="tenant_catalog_edit_property")return new Response("internal denied reason",{status:403});
  }});
  await ui.props();await ui.open();ui.draft("Название","Старая версия");ui.submit();
  await ui.until(()=>ui.field("Название")?.value==="Версия после конфликта");
  assert.match(ui.status(),/Карточка изменилась/);assert.doesNotMatch(ui.status(),/internal/);
  assert.equal(ui.btn("Повторить сохранение"),undefined);
  ui.draft("Название","Следующий черновик");ui.submit();
  await ui.until(()=>!ui.el("dialog")&&ui.status().includes("Нет доступа"));
  assert.doesNotMatch(ui.status(),/internal/);
  ui.data.members=[team(B,"realtor")];ui.w.dispatchEvent(new ui.w.Event("focus"));
  await ui.until(()=>ui.btn("Недвижимость").hidden);assert.equal(ui.el("dialog"),null);
});
