import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5);
const action="tenant_staff_client_quarantine_decision_state",accept="tenant_staff_client_quarantine_decision_accept",flags="data-tenant-intake data-tenant-staff-client-quarantine-review data-tenant-staff-client-quarantine-decision";
const time=(shift)=>new Date(Date.now()+shift).toISOString();
const row=(extra={})=>({received_at:time(-1000),expires_at:time(60000),accepted:false,selector:id(27),selector_expires_at:time(50000),...extra});
const team=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function crm(t,{mode=flags,url="http://127.0.0.1:25475",onReview,onAccept}={}){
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
        if(a===accept)return await onAccept(body,state);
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

const response=(rows,agency_id=A)=>Response.json({agency_id,application_id:X,rows});
test("decision requires paired local flags and owner access",async t=>{
  for(const opt of [{mode:"data-tenant-intake data-tenant-staff-client-quarantine-review"},{url:"https://crm.invalid"}]){
    const ui=await crm(t,opt);assert.equal(ui.btn("Решение по карантину"),undefined);
  }
  const ui=await crm(t);ui.el("#agency-chooser").value=B;ui.el("#agency-chooser").dispatchEvent(new ui.w.Event("change"));
  await ui.until(()=>ui.el("#rows article"));assert.equal(ui.btn("Решение по карантину"),undefined);
  assert.ok(ui.events.every(x=>x.action!==action&&x.action!==accept));
});
test("explicit check, exact uncertain retry and synchronous conceal",async t=>{
  let done=false,tries=0;
  const ui=await crm(t,{onReview(){return response([done?row({accepted:true,selector:null,selector_expires_at:null}):row()]);},
    onAccept(body){if(++tries===1)return new Response("Lost",{status:503});done=true;
      return Response.json({agency_id:A,application_id:X,request_id:body.request_id,accepted:true});}});
  ui.btn("Решение по карантину").click();await ui.until(()=>ui.btn("Выбрать для решения"));
  assert.ok(!ui.el("dialog").innerHTML.includes(id(27)));
  ui.btn("Выбрать для решения").click();
  const go=ui.btn("Записать решение");assert.equal(go.disabled,true);
  go.click();assert.equal(tries,0);
  ui.el("dialog input[type=checkbox]").click();go.click();
  await ui.until(()=>ui.el("dialog").textContent.includes("Подтверждение не получено"));
  go.click();await ui.until(()=>ui.el("dialog").textContent.includes("Решение записано · файл остаётся закрытым"));
  const writes=ui.events.filter(x=>x.action===accept);
  assert.equal(writes.length,2);assert.deepEqual(writes[0],writes[1]);
  assert.equal(writes[0].confirm,true);assert.equal(ui.el("dialog a"),null);
  ui.btn("Закрыть",ui.el("dialog")).click();
  assert.equal(ui.el("dialog li"),null);await ui.until(()=>!ui.el("dialog"));
  assert.equal(ui.w.localStorage.length,0);assert.equal(ui.w.sessionStorage.length,0);
});
test("private response fields and revoked or stale scopes never render",async t=>{
  let mode="private";
  const ui=await crm(t,{onReview(){return mode==="private"?response([row({sha:"private"})]):
    mode==="expired"?response([row({expires_at:time(-100),selector:null,selector_expires_at:null})]):
    new Response("Forbidden",{status:403});}});
  ui.btn("Решение по карантину").click();
  await ui.until(()=>ui.el("dialog")?.textContent.includes("Не удалось проверить актуальный список"));
  assert.equal(ui.el("dialog li"),null);assert.ok(!ui.el("dialog").textContent.includes("private"));
  mode="expired";ui.btn("Проверить заново").click();
  await ui.until(()=>ui.el("dialog")?.textContent.includes("Нет текущих учебных файлов"));
  assert.equal(ui.btn("Выбрать для решения"),undefined);
  mode="revoked";ui.w.dispatchEvent(new ui.w.Event("focus"));await ui.until(()=>!ui.el("dialog"));
  assert.ok(ui.events.every(x=>x.action!==accept));
});
