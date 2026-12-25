import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),actor=id(3);
const action="tenant_staff_agency_access_register",flag="data-tenant-staff-agency-access-register";
const team=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const response=(agency_id,more)=>Response.json({agency_id,truncated:false,rows:[
  {position:1,role:"owner",self:true,active:true},{position:2,role:"realtor",self:false,active:false,...more}
]});
async function start(t,{onRead=({agency_id})=>response(agency_id),mode="data-tenant-intake "+flag,url="http://127.0.0.1:25476"}={}){
  const events=[],state={members:[team(A,"owner"),team(B,"realtor")]};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body);events.push(body);
        if(body.action==="tenant_login")return Response.json({memberships:state.members,user_id:actor,token:"synthetic"});
        if(body.action==="tenant_memberships")return Response.json(state.members);
        if(body.action===action)return onRead(body);
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,d=w.document,el=s=>d.querySelector(s),tab=()=>el("#tenant-staff-agency-access-register");
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick(5);}throw Error(el("#message").textContent+" "+el("#rows").textContent);};
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden&&/пока нет/.test(el("#rows").textContent));
  return {w,d,el,tab,until,events,state};
}
test("owner can see a minimal read-only register only with the local preview enabled",async t=>{
  for(const opt of [{mode:"data-tenant-intake"},{url:"https://crm.invalid"}]){
    const ui=await start(t,opt);
    assert.equal(ui.tab(),null);assert.ok(ui.events.every(x=>x.action!==action));
  }
  const ui=await start(t);
  ui.tab().click();await ui.until(()=>ui.el("#rows li:last-child"));
  assert.match(ui.el("#rows").textContent,/Вы · Владелец · Доступ включён/);
  assert.match(ui.el("#rows").textContent,/Участник 2 · Риелтор · Доступ отключён/);
  assert.equal(ui.el("#rows button,#rows input,#rows a"),null);
  assert.deepEqual(ui.events.filter(x=>x.action===action),[{action,agency_id:A}]);
  assert.equal(ui.w.localStorage.length,0);assert.equal(ui.w.sessionStorage.length,0);
});
test("switching to a realtor scope clears pending results; stale response cannot paint",async t=>{
  let reply;
  const ui=await start(t,{onRead:()=>new Promise(resolve=>{reply=resolve;})});
  ui.tab().click();await ui.until(()=>typeof reply==="function");
  ui.el("#agency-chooser").value=B;ui.el("#agency-chooser").dispatchEvent(new ui.w.Event("change"));
  reply(response(A));
  await ui.until(()=>ui.el("#heading").textContent==="Заявки агентства"&&/пока нет/.test(ui.el("#rows").textContent)&&!ui.el("#message").textContent);
  assert.equal(ui.tab().hidden,true);
  assert.equal(ui.el("#rows li"),null);
  ui.tab().click();assert.equal(ui.events.filter(x=>x.action===action).length,1);
});
test("unexpected private field and lost owner role fail closed",async t=>{
  let scenario="malformed";
  const ui=await start(t,{onRead:()=>scenario==="malformed"?response(A,{email:"test@example.invalid"}):response(A)});
  ui.tab().click();await ui.until(()=>/Не удалось проверить доступ сотрудников/.test(ui.el("#rows").textContent));
  assert.equal(ui.el("#rows li"),null);
  assert.ok(!ui.el("#rows").textContent.includes("example.invalid"));
  scenario="valid";ui.tab().click();await ui.until(()=>ui.el("#rows li"));
  ui.state.members=[team(A,"realtor"),team(B,"realtor")];
  ui.w.dispatchEvent(new ui.w.Event("focus"));assert.equal(ui.el("#rows li"),null);
  await ui.until(()=>ui.tab().hidden&&/Права доступа изменились/.test(ui.el("#message").textContent));
});
