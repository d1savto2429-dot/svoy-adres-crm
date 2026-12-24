import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"81000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5),old=id(6),invitation=id(7),link=id(8);
const flag="data-tenant-intake data-tenant-portal-grant";
const read="tenant_portal_grant_state",write="tenant_portal_grant_issue",revoke="tenant_portal_grant_revoke";
const code="a5".repeat(32),emailValue="synthetic@example.invalid";
const team=(agency_id,role)=>({agency_id,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"},role});
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));

async function crm(t,{mode=flag,origin="http://127.0.0.1:25467",role="owner",handler,delayClose=false}={}){
  const events=[],closeEvents=[];
  const data={members:[team(A,role),team(B,role)],invitation:null,link:null,available:true,accepted:true};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url:origin,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.confirm=()=>data.accepted;
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){
        this.open=false;
        const emit=()=>this.dispatchEvent(new w.Event("close"));
        if(delayClose)closeEvents.push(emit);else emit();
      };
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body),{action,agency_id,client_id}=body;
        events.push(body);
        const custom=await handler?.(body,data);
        if(custom)return custom;
        if(action==="tenant_login")return Response.json({memberships:data.members,user_id:staff,token:"synthetic"});
        if(action==="tenant_memberships")return Response.json(data.members);
        if(action==="tenant_clients")return Response.json([{id:agency_id===A?X:Y,full_name:"Учебный клиент",phone:"+79000001111"}]);
        if(action===read)return Response.json({agency_id,client_id,link_id:data.link,invitation_id:data.invitation,site_available:data.available});
        if(action===write){
          data.invitation=invitation;
          return Response.json({agency_id,client_id,request_id:body.request_id,invitation_id:invitation,code,expires_at:new Date(Date.now()+900000).toISOString()});
        }
        if(action===revoke){
          data.invitation=null;data.link=null;
          return Response.json({agency_id,client_id,link_id:body.link_id,invitation_id:body.invitation_id,revoked:true});
        }
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document,el=s=>doc.querySelector(s);
  const btn=(name,node=doc)=>node&&[...node.querySelectorAll("button")].find(x=>x.textContent===name);
  const status=()=>el("dialog [role=status]")?.textContent||el("#message").textContent;
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick();}throw Error(status()+" "+el("#rows").textContent);};
  const clients=async()=>{btn("Клиенты").click();await until(()=>el("#heading").textContent==="Клиенты агентства"&&el("#rows article"));};
  const open=async()=>{await clients();btn("Доступ к кабинету").click();await until(()=>el("dialog")&&events.some(x=>x.action===read));};
  const close=()=>btn("Закрыть",el("dialog")).click();
  const fill=async(verified=true)=>{await until(()=>el("dialog input[type=email]"));el("dialog input[type=email]").value=emailValue;el("dialog input[type=checkbox]").checked=verified;};
  const submit=()=>el("dialog form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden);
  return {el,w,data,btn,status,until,clients,open,close,fill,submit,events,closeEvents};
}

test("only owner in paired loopback can open grant dialog",async t=>{
  for(const options of [{mode:"data-tenant-intake"},{role:"realtor"},{origin:"https://crm.invalid"}]){
    const ui=await crm(t,options);await ui.clients();
    assert.equal(ui.btn("Доступ к кабинету"),undefined);
    assert.ok(!ui.events.some(x=>[read,write,revoke].includes(x.action)));
  }
});

test("explicit check, exact grant scope, first code removed after close",async t=>{
  const ui=await crm(t);
  await ui.open();await ui.fill(false);ui.submit();assert.equal(ui.events.filter(x=>x.action===write).length,0);
  await ui.fill();ui.submit();await ui.until(()=>ui.el(".agency-portal-grant-code"));
  assert.equal(ui.el(".agency-portal-grant-code").textContent,code);
  const accepted=ui.events.filter(x=>x.action===write);assert.equal(accepted.length,1);
  assert.deepEqual(Object.keys(accepted[0]).sort(),["account_email","action","agency_id","client_id","replace_invitation_id","request_id","verified"]);
  assert.deepEqual([accepted[0].agency_id,accepted[0].client_id,accepted[0].replace_invitation_id],[A,X,null]);
  assert.equal(ui.w.localStorage.length,0);assert.equal(ui.w.sessionStorage.length,0);
  ui.close();assert.ok(!ui.el("body").textContent.includes(code));
  await ui.open();await ui.until(()=>ui.btn("Заменить действующий код"));
  assert.ok(!ui.el("body").textContent.includes(code));
});

test("one-time grant is scrubbed synchronously before delayed browser close after button or Escape",async t=>{
  for(const escape of [false,true]){
    const ui=await crm(t,{delayClose:true});
    await ui.open();await ui.fill();ui.submit();await ui.until(()=>ui.el(".agency-portal-grant-code"));
    const dialog=ui.el("dialog");
    assert.ok(dialog.textContent.includes(code));
    if(escape){
      const cancel=new ui.w.Event("cancel",{cancelable:true});
      // This is the native dismiss path: the browser closes unless canceled.
      if(dialog.dispatchEvent(cancel))dialog.close();
      assert.equal(cancel.defaultPrevented,true);
    }else ui.close();
    assert.equal(dialog.open,false);
    assert.ok(dialog.isConnected,"native close event is still queued");
    assert.equal(ui.closeEvents.length,1);
    assert.equal(ui.el(".agency-portal-grant-code"),null);
    assert.ok(!ui.el("body").outerHTML.includes(code));
    ui.closeEvents.shift()();
    assert.equal(ui.el("dialog"),null);
  }
});

test("unknown issue repeats exact command without code disclosure; rotation needs explicit review",async t=>{
  let count=0;
  const ui=await crm(t,{handler(body,data){
    if(body.action!==write)return;
    data.invitation=old;
    if(++count===1)throw Error("Lost response");
    if(count===2)return Response.json({agency_id:A,client_id:X,request_id:body.request_id,invitation_id:old,code:null,expires_at:new Date(Date.now()+900000).toISOString()});
  }});
  await ui.open();await ui.fill();ui.submit();
  await ui.until(()=>ui.btn("Проверить выдачу тем же запросом"));ui.btn("Проверить выдачу тем же запросом").click();
  await ui.until(()=>ui.status().includes("нельзя показать повторно"));
  assert.equal(ui.el(".agency-portal-grant-code"),null);
  const requests=()=>ui.events.filter(x=>x.action===write);
  assert.deepEqual(requests(),[requests()[0],requests()[0]]);
  await ui.fill();ui.data.accepted=false;ui.submit();assert.equal(requests().length,2);
  ui.data.accepted=true;ui.submit();await ui.until(()=>requests().length===3);
  assert.equal(requests()[2].replace_invitation_id,old);
  assert.notEqual(requests()[2].request_id,requests()[0].request_id);
});

test("two revoke choices are separate; disallowed/changed scope clears code",async t=>{
  const ui=await crm(t);
  ui.data.available=false;ui.data.link=link;
  await ui.open();await ui.until(()=>ui.btn("Отозвать доступ"));ui.btn("Отозвать доступ").click();
  await ui.until(()=>ui.status().includes("Доступ отозван"));
  assert.equal(ui.el("dialog form"),null);
  let requests=ui.events.filter(x=>x.action===revoke);
  assert.deepEqual(requests,[{action:revoke,agency_id:A,client_id:X,link_id:link,invitation_id:null}]);
  ui.close();ui.data.available=true;ui.data.invitation=old;
  await ui.open();await ui.until(()=>ui.btn("Отозвать код"));ui.btn("Отозвать код").click();
  await ui.until(()=>ui.status().includes("Код отозван"));
  requests=ui.events.filter(x=>x.action===revoke);
  assert.deepEqual(requests[1],{action:revoke,agency_id:A,client_id:X,link_id:null,invitation_id:old});
  await ui.fill();ui.submit();await ui.until(()=>ui.el(".agency-portal-grant-code"));
  ui.data.members=[team(B,"owner")];ui.w.dispatchEvent(new ui.w.Event("focus"));
  await ui.until(()=>!ui.el("dialog")&&ui.el("#agency-chooser").value===B);
  assert.ok(!ui.el("body").textContent.includes(code));
});
