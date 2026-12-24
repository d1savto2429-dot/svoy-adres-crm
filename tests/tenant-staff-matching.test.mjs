import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),actor=id(4),action="tenant_staff_property_matching";
const title="<Опубликованный учебный объект>",row={id:id(8),title,kind:"apartment",operation:"sale",price_rub:"3000000.00",area_m2:"52.25",rooms:2};
const ok=(fields={},record=row)=>Response.json({agency_id:A,application_id:X,role:"owner",rows:[record],has_more:false,...fields});
const membership=(agency_id,role)=>({agency_id,role,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"}});
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function crm(t,{mode="data-tenant-intake data-tenant-staff-matching",url="http://127.0.0.1:25472",role="owner",
  onMatching=()=>ok()}={}){
  const events=[],state={members:[membership(A,role),membership(B,"realtor")]};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body),{action:a,agency_id}=body;
        events.push(body);
        if(a==="tenant_login")return Response.json({memberships:state.members,user_id:actor,token:"synthetic"});
        if(a==="tenant_memberships")return Response.json(state.members);
        if(a===action)return await onMatching(body,state,options.signal);
        if(a==="tenant_applications")return Response.json([
          {id:X,agency_id,client_id:id(10),assignee_user_id:actor,service:"Заявка 1",status:"Новая",details:"Учебная заявка"},
          {id:id(5),agency_id,client_id:id(11),assignee_user_id:id(9),service:"Заявка 2",status:"В работе",details:"Учебная заявка"},
          {id:id(6),agency_id,client_id:id(12),assignee_user_id:actor,service:"Заявка 3",status:"Отменена",details:"Учебная заявка"}
        ]);
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());const w=dom.window,d=w.document,el=s=>d.querySelector(s);
  const btn=(name,root=d)=>[...root.querySelectorAll("button")].find(x=>x.textContent===name);
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick(5);}throw Error(el("#message").textContent+" "+el("#rows").textContent+" "+(el("dialog")?.textContent??""));};
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden&&el("#rows article"));
  const open=()=>btn("Подобрать объекты",el("#rows article")).click();
  const field=(title,value)=>{const control=el('dialog [aria-label="'+title+'"]');control.value=value;control.dispatchEvent(new w.Event("input",{bubbles:true}));};
  const submit=()=>el("dialog form").dispatchEvent(new w.Event("submit",{cancelable:true,bubbles:true}));
  return {w,d,el,btn,until,events,state,open,field,submit};
}

test("matching entry requires local paired flag, current role and non-closed app",async t=>{
  for(const opt of [{mode:"data-tenant-intake"},{url:"https://crm.invalid"}]){
    const ui=await crm(t,opt);assert.equal(ui.btn("Подобрать объекты"),undefined);assert.ok(ui.events.every(x=>x.action!==action));
  }
  const r=await crm(t,{role:"realtor"});assert.equal([...r.d.querySelectorAll("#rows button")].filter(x=>x.textContent==="Подобрать объекты").length,1);
  const o=await crm(t);assert.equal([...o.d.querySelectorAll("#rows button")].filter(x=>x.textContent==="Подобрать объекты").length,2);
});
test("manual exact decimal filters, safe result and edits clear old results; no storage or send",async t=>{
  const ui=await crm(t);ui.open();assert.ok(ui.events.every(x=>x.action!==action));
  ui.field("Сделка","sale");ui.field("Тип объекта","apartment");ui.field("Цена от, ₽","3000000,01");ui.field("Цена до, ₽","3000000");
  ui.submit();assert.match(ui.el('dialog [role="status"]').textContent,/Проверьте вид сделки/);assert.ok(ui.events.every(x=>x.action!==action));
  ui.field("Цена от, ₽","3000000,00");ui.field("Площадь от, м²","52,25");ui.field("Точное число комнат (0 — студия)","2");
  ui.submit();await ui.until(()=>ui.el("dialog article h3")?.textContent===title);
  assert.deepEqual(ui.events.filter(x=>x.action===action),[{action,agency_id:A,id:X,operation:"sale",kind:"apartment",
    min_price:"3000000.00",max_price:"3000000",min_area:"52.25",max_area:null,rooms:2}]);
  assert.equal(ui.el("dialog опубликованный"),null);
  ui.field("Цена от, ₽","3000001");assert.equal(ui.el("dialog article"),null);
  assert.equal(ui.w.localStorage.length,0);assert.equal(ui.w.sessionStorage.length,0);
});
test("foreign, private and out-of-filter rows rejected; late reply and revoked access clear dialog",async t=>{
  let reply,scenario="foreign";
  const ui=await crm(t,{onMatching(){
    if(scenario==="foreign")return ok({agency_id:B});
    if(scenario==="private")return ok({}, {...row,address:"Не выводить"});
    if(scenario==="outside")return ok({}, {...row,price_rub:"3000000.01"});
    if(scenario==="delay")return new Promise(resolve=>{reply=resolve;});
    return new Response("scope revoked",{status:403});
  }});
  ui.open();ui.field("Сделка","sale");ui.field("Цена до, ₽","3000000");
  for(const value of ["foreign","private","outside"]){
    scenario=value;ui.submit();await ui.until(()=>ui.el('dialog [role="status"]').textContent==="Не удалось получить актуальный подбор.");
    assert.equal(ui.el("dialog article"),null);assert.ok(!ui.el("dialog").textContent.includes("Не выводить"));
  }
  scenario="delay";ui.submit();await ui.until(()=>typeof reply==="function");
  ui.el("#agency-chooser").value=B;ui.el("#agency-chooser").dispatchEvent(new ui.w.Event("change"));
  reply(ok());await ui.until(()=>!ui.el("dialog"));
  assert.equal(ui.el("dialog article"),null);
  ui.el("#agency-chooser").value=A;ui.el("#agency-chooser").dispatchEvent(new ui.w.Event("change"));
  await ui.until(()=>ui.btn("Подобрать объекты"));
  scenario="revoked";ui.open();ui.field("Сделка","sale");ui.submit();
  await ui.until(()=>!ui.el("dialog"));assert.match(ui.el("#message").textContent,/Подбор недоступен/);
});
