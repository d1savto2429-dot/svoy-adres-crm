import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5);
const action="tenant_staff_viewing_calendar",flags="data-tenant-intake data-tenant-staff-viewings data-tenant-staff-calendar";
const stamp="2029-01-02T03:04:12.123456Z",card=(i,app=X)=>({id:id(i),application_id:app,due_at:stamp,property_title:"<Объект "+i+">"});
const team=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function crm(t,{mode=flags,url="http://127.0.0.1:25471",onCalendar}={}){
  const events=[],state={members:[team(A,"owner"),team(B,"realtor")]};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body),{action:a,agency_id}=body;
        events.push(body);
        if(a==="tenant_login")return Response.json({memberships:state.members,user_id:staff,token:"synthetic"});
        if(a==="tenant_memberships")return Response.json(state.members);
        if(a===action)return await onCalendar(body,state);
        if(a==="tenant_applications")return Response.json([X,Y].map((app,i)=>({id:app,agency_id,client_id:id(i+13),
          service:"Заявка "+(i+1),status:"Новая",details:"Учебная заявка",source:"manual"})));
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());const w=dom.window,d=w.document,el=s=>d.querySelector(s);
  const btn=name=>[...d.querySelectorAll("button")].find(x=>x.textContent===name);
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick(5);}throw Error(el("#message").textContent+" "+el("#rows").textContent);};
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden&&el("#rows article"));
  return {w,d,el,btn,until,events,state};
}
const response=(agency_id,role,rows,has_more=false)=>Response.json({agency_id,role,rows,has_more,
  next_cursor:has_more?{due_at:rows.at(-1).due_at,id:rows.at(-1).id}:null});

test("calendar control requires paired local flags, no request when disabled",async t=>{
  for(const opt of [{mode:"data-tenant-intake data-tenant-staff-viewings"},{url:"https://crm.invalid"}]){
    const ui=await crm(t,opt);assert.equal(ui.btn("Показы"),undefined);assert.ok(ui.events.every(x=>x.action!==action));
  }
});

test("renders minimal rows, preserves the exact cursor, and focuses the linked current application",async t=>{
  const first=Array.from({length:25},(_,i)=>card(i+20,id(i+70))),next=card(99,Y);
  const ui=await crm(t,{onCalendar(body){return body.after_id?response(A,"owner",[next]):response(A,"owner",first,true);}});
  ui.btn("Показы").click();await ui.until(()=>ui.btn("Следующие показы"));
  assert.equal(ui.el("#rows article h3").textContent,first[0].property_title);
  assert.equal(ui.el("#rows объект"),null);
  assert.equal(ui.el("#rows time").dateTime,stamp);
  ui.btn("Следующие показы").click();await ui.until(()=>ui.btn("Предыдущие показы"));
  assert.deepEqual(ui.events.filter(x=>x.action===action),[
    {action,agency_id:A,after_due:null,after_id:null},{action,agency_id:A,after_due:stamp,after_id:first.at(-1).id}]);
  ui.btn("К заявке").click();await ui.until(()=>ui.d.activeElement.textContent.includes("Заявка 2"));
  assert.equal(ui.d.activeElement.querySelector("h3").textContent,"Заявка 2");
  assert.equal(ui.w.localStorage.length,0);assert.equal(ui.w.sessionStorage.length,0);
});

test("late agency response, wrong role, malformed private field and revoked access fail closed",async t=>{
  let reply,scenario="delay";
  const ui=await crm(t,{onCalendar(body){
    if(scenario==="delay")return new Promise(resolve=>{reply=resolve;});
    if(scenario==="wrong-role")return response(B,"owner",[card(20)]);
    if(scenario==="private")return response(B,"realtor",[{...card(20),location:"ПРИВАТНО"}]);
    return response(B,"realtor",[card(20)]);
  }});
  ui.btn("Показы").click();await ui.until(()=>typeof reply==="function");
  ui.el("#agency-chooser").value=B;ui.el("#agency-chooser").dispatchEvent(new ui.w.Event("change"));
  reply(response(A,"owner",[card(20)]));await ui.until(()=>ui.el("#heading").textContent==="Заявки агентства");
  assert.equal(ui.el("#rows time"),null);
  for(const value of ["wrong-role","private"]){
    scenario=value;ui.btn("Показы").click();await ui.until(()=>ui.el("#message").textContent.includes("Не удалось загрузить показы"));
    assert.equal(ui.el("#rows time"),null);assert.ok(!ui.el("#rows").textContent.includes("ПРИВАТНО"));
  }
  scenario="good";ui.btn("Показы").click();await ui.until(()=>ui.el("#rows time"));
  ui.state.members=[];ui.w.dispatchEvent(new ui.w.Event("focus"));await ui.until(()=>ui.el("#panel").hidden);
  assert.equal(ui.el("#rows time"),null);
});
