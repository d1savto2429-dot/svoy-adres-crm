import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5);
const action="tenant_staff_client_quarantine_review",flags="data-tenant-intake data-tenant-staff-client-quarantine-review";
const time=(shift)=>new Date(Date.now()+shift).toISOString();
const row=(state="clean",expiry=60000)=>({received_at:time(-1000),expires_at:time(expiry),scan_state:state});
const team=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function crm(t,{mode=flags,url="http://127.0.0.1:25474",onReview}={}){
  const events=[],state={members:[team(A,"owner"),team(B,"realtor")]};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;setTimeout(()=>this.dispatchEvent(new w.Event("close")),10);};
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body),{action:a,agency_id}=body;
        events.push(body);
        if(a==="tenant_login")return Response.json({memberships:state.members,user_id:staff,token:"synthetic"});
        if(a==="tenant_memberships")return Response.json(state.members);
        if(a===action)return await onReview(body,state);
        if(a==="tenant_applications")return Response.json([X,Y].map((app,i)=>({id:app,agency_id,client_id:id(i+13),
          service:"Заявка "+(i+1),status:"Новая",details:"Учебная заявка",source:"manual",assignee_user_id:i===0?staff:id(6)})));
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());const w=dom.window,d=w.document,el=s=>d.querySelector(s);
  const btn=(name,root=d)=>[...root.querySelectorAll("button")].find(x=>x.textContent===name);
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick(5);}throw Error(el("#message").textContent+" "+el("#rows").textContent);};
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden&&el("#rows article"));
  return {w,d,el,btn,until,events,state};
}
const response=(agency_id,role,rows)=>Response.json({agency_id,application_id:X,role,rows});

test("review requires paired local flags, no request when disabled",async t=>{
  for(const opt of [{mode:"data-tenant-intake"},{url:"https://crm.invalid"}]){
    const ui=await crm(t,opt);assert.equal(ui.btn("Карантин клиента"),undefined);assert.ok(ui.events.every(x=>x.action!==action));
  }
});

test("status is scoped metadata, timeout refreshes, close synchronously clears",async t=>{
  let round=0;
  const ui=await crm(t,{onReview(){return response(A,"owner",++round===1?[row("clean",100),row("pending")]:[row("error")]);}});
  ui.btn("Карантин клиента").click();
  await ui.until(()=>ui.el("dialog li")?.textContent.includes("Сигнатуры не обнаружены"));
  assert.match(ui.el("dialog").textContent,/файл остаётся в карантине/);
  assert.equal(ui.el("dialog a"),null);
  await ui.until(()=>ui.el("dialog li")?.textContent.includes("Проверку завершить не удалось"));
  assert.deepEqual(ui.events.filter(x=>x.action===action),[{action,agency_id:A,id:X},{action,agency_id:A,id:X}]);
  ui.btn("Закрыть",ui.el("dialog")).click();
  assert.equal(ui.el("dialog li"),null);
  await ui.until(()=>!ui.el("dialog"));
  assert.equal(ui.w.localStorage.length,0);assert.equal(ui.w.sessionStorage.length,0);
});

test("late team response, extra private field and role loss fail closed",async t=>{
  let reply,scenario="delay";
  const ui=await crm(t,{onReview(){
    if(scenario==="delay")return new Promise(resolve=>{reply=resolve;});
    if(scenario==="private")return response(B,"realtor",[{...row(),digest:"private-data"}]);
    if(scenario==="denied")return new Response("Forbidden",{status:403});
    return response(B,"realtor",[row("pending")]);
  }});
  ui.btn("Карантин клиента").click();await ui.until(()=>typeof reply==="function");
  ui.el("#agency-chooser").value=B;ui.el("#agency-chooser").dispatchEvent(new ui.w.Event("change"));
  reply(response(A,"owner",[row()]));
  await ui.until(()=>ui.el("#rows article")&&ui.el("#agency-chooser").value===B);
  assert.equal(ui.el("dialog"),null);assert.equal(ui.d.querySelectorAll("#rows article").length,2);
  assert.ok(!ui.btn("Карантин клиента",ui.d.querySelectorAll("#rows article")[1]));
  scenario="private";ui.btn("Карантин клиента").click();
  await ui.until(()=>ui.el("dialog")?.textContent.includes("Не удалось проверить актуальный статус карантина"));
  assert.equal(ui.el("dialog li"),null);assert.ok(!ui.el("dialog").textContent.includes("private-data"));
  scenario="good";ui.btn("Проверить актуальный статус").click();
  await ui.until(()=>ui.el("dialog li")?.textContent.includes("Ожидает проверки"));
  scenario="denied";ui.w.dispatchEvent(new ui.w.Event("focus"));
  assert.equal(ui.el("dialog li"),null);
  await ui.until(()=>!ui.el("dialog"));assert.match(ui.el("#message").textContent,/Карантин недоступен/);
});
