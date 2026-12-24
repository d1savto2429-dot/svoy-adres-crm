import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"82000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5),assignee=id(6),property=id(7),site=id(8),link=id(9),slot=id(10);
const flag="data-tenant-intake data-tenant-staff-viewings";
const read="tenant_staff_viewing_state",write="tenant_staff_viewing_command";
const future=new Date(Date.now()+20*86400000).toISOString();
const local=new Date(Date.parse(future)+420*60000).toISOString().slice(0,16);
const inputPlace="<Учебное место без разметки>";
const team=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));

async function crm(t,{mode=flag,origin="http://127.0.0.1:25470",role="owner",assigned=assignee,source="portal",handler}={}){
  const events=[];
  const data={members:[team(A,role),team(B,role)],accepted:true,denied:false,location:inputPlace,history:[],current:null,lastNotice:""};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url:origin,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.TextEncoder=TextEncoder;
      w.confirm=message=>{data.lastNotice=message;return data.accepted;};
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
        if(action==="tenant_applications")return Response.json([{id:agency_id===A?X:Y,agency_id,status:"В работе",
          source,service:"Показ объекта",client_id:id(15),assignee_user_id:assigned,tenant_revision:1}]);
        if(action===read){
          if(data.denied)return new Response("scope removed",{status:403});
          return Response.json({agency_id,id:body.id,revision:String(data.history.length),property_id:property,legacy_conflict:false,
            share_site_id:site,share_link_id:link,current:data.current,history:data.history});
        }
        if(action===write){
          const revision=String(data.history.length+1),operation=body.operation,at=new Date().toISOString();
          if(operation==="schedule")data.current={id:slot,due_at:future,assignee_id:assigned,shared:false,location:data.location};
          if(operation==="share")data.current={...data.current,shared:true};
          if(operation==="hide")data.current={...data.current,shared:false};
          if(operation==="cancel")data.current=null;
          data.history.unshift({operation,at,revision,task_id:slot,previous_task_id:null});
          return Response.json({agency_id,id:body.id,request_id:body.request_id,task_id:slot,previous_task_id:null,revision,operation});
        }
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document,el=s=>doc.querySelector(s);
  const btn=(name,node=doc)=>node&&[...node.querySelectorAll("button")].find(x=>x.textContent===name);
  const status=()=>el("dialog [role=status]")?.textContent||el("#message").textContent;
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick();}throw Error(status()+" "+el("body").textContent.slice(-1000));};
  const open=async()=>{btn("Управление показом").click();await until(()=>el("dialog")&&btn("Проверить состояние",el("dialog")));};
  const close=()=>btn("Закрыть",el("dialog")).click();
  const fill=()=>{el("dialog input[type=datetime-local]").value=local;el("dialog input[aria-label='Место для сотрудников']").value=inputPlace;};
  const submit=()=>el("dialog form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden&&el("#rows article"));
  return {el,w,data,btn,status,until,open,close,fill,submit,events};
}

test("viewing controls are limited to paired agency portal requests and assigned staff",async t=>{
  for(const options of [{mode:"data-tenant-intake"},{origin:"https://crm.invalid"},{role:"realtor"},{source:"manual"}]){
    const ui=await crm(t,options);assert.equal(ui.btn("Управление показом"),undefined);
    assert.ok(!ui.events.some(x=>x.action===read||x.action===write));
  }
  const allowed=await crm(t,{role:"realtor",assigned:staff});await allowed.open();
  assert.ok(allowed.btn("Назначить время"));
});

test("schedule requires explicit review; share/hide separate and scoped; no markup injection",async t=>{
  const ui=await crm(t);
  await ui.open();ui.fill();ui.data.accepted=false;ui.submit();
  assert.equal(ui.events.filter(x=>x.action===write).length,0);
  ui.data.accepted=true;ui.submit();await ui.until(()=>ui.status()==="Показ записан для сотрудников.");
  assert.match(ui.el("dialog").textContent,/<Учебное место без разметки>/);
  assert.equal(ui.el("dialog учебное"),null);
  const requests=()=>ui.events.filter(x=>x.action===write);
  const {request_id,...body}=requests()[0];
  assert.match(request_id,/^[a-f0-9-]{36}$/);
  assert.deepEqual(body,{action:write,agency_id:A,id:X,property_id:property,expected_revision:"0",operation:"schedule",
    task_id:null,due_at:local+":00+07:00",location:inputPlace,site_id:null,link_id:null});
  assert.match(ui.data.lastNotice,/Время пока не будет видно клиенту/);
  ui.btn("Открыть время клиенту").click();await ui.until(()=>ui.btn("Скрыть время от клиента"));
  assert.deepEqual([requests()[1].operation,requests()[1].task_id,requests()[1].site_id,requests()[1].link_id],["share",slot,site,link]);
  assert.match(ui.data.lastNotice,/Место и контакты не передаются/);
  ui.btn("Скрыть время от клиента").click();await ui.until(()=>ui.btn("Открыть время клиенту"));
  assert.deepEqual([requests()[2].operation,requests()[2].site_id,requests()[2].link_id],["hide",null,null]);
  assert.equal(ui.w.localStorage.length,0);assert.equal(ui.w.sessionStorage.length,0);
});

test("uncertain response is retried exactly after reopening, then access revocation clears every control",async t=>{
  let attempt=0;
  const ui=await crm(t,{handler(body){if(body.action===write&&++attempt===1)return Response.json({unexpected:true});}});
  await ui.open();ui.fill();ui.submit();await ui.until(()=>ui.btn("Повторить ту же операцию"));
  assert.equal(ui.btn("Назначить время"),undefined);
  ui.close();await ui.open();assert.ok(ui.btn("Повторить ту же операцию"));
  ui.btn("Повторить ту же операцию").click();await ui.until(()=>ui.btn("Открыть время клиенту"));
  const writes=ui.events.filter(x=>x.action===write);assert.deepEqual(writes,[writes[0],writes[0]]);
  ui.data.denied=true;
  ui.w.dispatchEvent(new ui.w.Event("focus"));await ui.until(()=>!ui.el("dialog"));
  assert.match(ui.status(),/Показ или доступ к заявке недоступен/);
  assert.ok(!ui.el("body").textContent.includes(inputPlace));
});

test("stale revision requires a new review, not replay or optimistic success",async t=>{
  let attempt=0;
  const ui=await crm(t,{handler(body){
    if(body.action===write&&++attempt===1)return new Response("conflict",{status:409});
  }});
  await ui.open();ui.fill();ui.submit();await ui.until(()=>ui.status().includes("Состояние изменилось"));
  assert.equal(ui.btn("Открыть время клиенту"),undefined);
  assert.equal(ui.btn("Повторить ту же операцию"),undefined);
  ui.fill();ui.submit();await ui.until(()=>ui.btn("Открыть время клиенту"));
  const writes=ui.events.filter(x=>x.action===write);assert.notEqual(writes[0].request_id,writes[1].request_id);
});
