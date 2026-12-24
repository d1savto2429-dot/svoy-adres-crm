import assert from "node:assert/strict";
import {TextEncoder} from "node:util";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2),X=id(3),Y=id(4),staff=id(5);
const row=(id,service,extra={})=>({id,service,status:"В работе",assignee_user_id:staff,details:"",...extra});
const rows={[A]:[row(X,"Открытая заявка А"),row(id(6),"Неназначенная",{assignee_user_id:null}),
  row(id(7),"Закрытая заявка",{status:"Завершена"})],[B]:[row(Y,"Открытая заявка Б")]};
const at="2026-12-24T05:30:18+00:00";
const message=(body,sender_kind="client")=>({sender_kind,body,created_at:at});
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
const flags="data-tenant-intake data-tenant-staff-chat";

async function crm(t,{mode=flags,origin="http://127.0.0.1:25463",role="owner",handler}={}){
  const events=[];
  const data={members:[{agency_id:A,agencies:{name:"Агентство А"},role},{agency_id:B,agencies:{name:"Бюро Б"},role}],
    history:{[A]:[],[B]:[]}};
  const dom=new JSDOM(html.replace("<main>","<main "+mode+">"),{
    url:origin,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.TextEncoder=TextEncoder;w.confirm=()=>true;
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.fetch=async (path,options)=>{
        const body=JSON.parse(options.body),{action}=body;
        assert.equal(path,"/crm-api");
        events.push({body,options});
        const custom=await handler?.(body,data,options);
        if(custom)return custom;
        if(action==="tenant_login")return Response.json({memberships:data.members,user_id:staff,token:"synthetic"});
        if(action==="tenant_memberships")return Response.json(data.members);
        if(action==="tenant_applications")return Response.json(rows[body.agency_id]);
        if(action==="tenant_staff_chat")return Response.json(data.history[body.agency_id]);
        if(action==="tenant_staff_chat_send")return Response.json(true);
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document,el=s=>doc.querySelector(s);
  const btn=(name,node=doc)=>node&&[...node.querySelectorAll("button")].find(x=>x.textContent===name);
  const status=()=>el("dialog [role=status]")?.textContent||el("#message").textContent;
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick();}throw Error(status()+" "+el("#rows").textContent);};
  const card=name=>[...doc.querySelectorAll("#rows article")].find(a=>a.querySelector("h3")?.textContent===name);
  const dialog=()=>el("dialog");
  const open=name=>{const b=btn("Переписка с клиентом",card(name));assert.ok(b);b.click();};
  const close=()=>btn("Закрыть",dialog()).click();
  const select=agency=>{
    el("#agency-chooser").value=agency;
    el("#agency-chooser").dispatchEvent(new w.Event("change"));
  };
  const draft=value=>{
    const input=el("dialog textarea");assert.ok(input);input.value=value;
    input.dispatchEvent(new w.Event("input"));
  };
  const submit=()=>el("dialog form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>card(rows[A][0].service));
  return {el,w,data,card,btn,open,close,dialog,select,draft,submit,until,status,events};
}

test("chat only appears in opted-in local staff and for open assigned/owned applications",async t=>{
  for(const options of [{mode:"data-tenant-intake"},{origin:"https://crm.invalid"}]){
    const ui=await crm(t,options);
    assert.equal(ui.btn("Переписка с клиентом"),undefined);
  }
  const owner=await crm(t);assert.ok(owner.btn("Переписка с клиентом",owner.card("Неназначенная")));
  const realtor=await crm(t,{role:"realtor"});
  assert.ok(realtor.btn("Переписка с клиентом",realtor.card("Открытая заявка А")));
  assert.equal(realtor.btn("Переписка с клиентом",realtor.card("Неназначенная")),undefined);
  assert.equal(realtor.btn("Переписка с клиентом",realtor.card("Закрытая заявка")),undefined);
});

test("periodic membership and chat rechecks conceal history without erasing a draft in the same scope",async t=>{
  const plain="<img src=x onerror=alert(1)> Учебный вопрос";let release,wait=false;
  const ui=await crm(t,{handler(body){
    if(wait&&body.action==="tenant_memberships")return new Promise(resolve=>{release=resolve;});
  }});
  ui.data.history[A]=[message(plain)];
  ui.open("Открытая заявка А");
  await ui.until(()=>ui.el("dialog textarea"));
  assert.match(ui.dialog().textContent,/img src/);assert.equal(ui.el("dialog img"),null);
  ui.draft("Отвечаю после проверки");
  wait=true;
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await ui.until(()=>release);
  assert.equal(ui.el("dialog textarea"),null);assert.doesNotMatch(ui.dialog().textContent,/Учебный вопрос/);
  wait=false;release(Response.json(ui.data.members));
  await ui.until(()=>ui.el("dialog textarea"));
  assert.equal(ui.el("dialog textarea").value,"Отвечаю после проверки");
  ui.close();ui.open("Открытая заявка А");await ui.until(()=>ui.el("dialog textarea"));
  assert.equal(ui.el("dialog textarea").value,"");
});

test("lost response retries the exact UUID and body across a switch without leaking pending scope",async t=>{
  const writes=[],draft="  Ответ <текст>\n😀  ";
  const ui=await crm(t,{handler(body,data){
    if(body.action!=="tenant_staff_chat_send")return;
    writes.push(body);
    if(writes.length===1){data.history[A]=[message(body.message.trim(),"agency")];throw Error("lost");}
    return Response.json(true);
  }});
  ui.open("Открытая заявка А");await ui.until(()=>ui.el("dialog textarea"));
  ui.draft(draft);ui.submit();await ui.until(()=>ui.btn("Повторить отправку"));
  assert.equal(ui.el("dialog textarea"),null);assert.equal(writes.length,1);
  ui.close();ui.select(B);await ui.until(()=>ui.card("Открытая заявка Б"));
  ui.open("Открытая заявка Б");await ui.until(()=>ui.el("dialog textarea"));
  assert.equal(ui.btn("Повторить отправку"),undefined);assert.doesNotMatch(ui.dialog().textContent,/Ответ <текст>/);
  ui.close();ui.select(A);await ui.until(()=>ui.card("Открытая заявка А"));
  ui.open("Открытая заявка А");await ui.until(()=>ui.btn("Повторить отправку"));
  ui.btn("Повторить отправку").click();
  await ui.until(()=>ui.status()==="Ответ сохранён.");
  assert.deepEqual(writes,[writes[0],writes[0]]);
  assert.equal(writes[0].message,draft);assert.equal(writes[0].agency_id,A);assert.equal(writes[0].id,X);
  assert.ok(writes[0].request_id);assert.equal(ui.btn("Повторить отправку"),undefined);
});

test("denied, stale, and conflicting responses cannot keep private history or queue a changed retry",async t=>{
  let pendingRead,readDenied=false,writes=0;
  const ui=await crm(t,{handler(body){
    if(body.action==="tenant_staff_chat"&&body.agency_id===A){
      if(readDenied)return new Response("private internal reason",{status:403});
      if(!pendingRead)return new Promise(resolve=>{pendingRead=resolve;});
    }
    if(body.action==="tenant_staff_chat_send"){
      writes++;return new Response("private conflict",{status:409});
    }
  }});
  ui.data.history[B]=[message("Только другой диалог")];
  ui.open("Открытая заявка А");await ui.until(()=>pendingRead);
  ui.select(B);await ui.until(()=>ui.card("Открытая заявка Б"));
  ui.open("Открытая заявка Б");await ui.until(()=>ui.el("dialog textarea"));
  pendingRead(Response.json([message("Первый старый диалог")]));await tick();
  assert.match(ui.dialog().textContent,/Только другой диалог/);
  assert.doesNotMatch(ui.dialog().textContent,/Первый старый диалог/);
  ui.draft("Один ответ");ui.submit();
  await ui.until(()=>ui.status().includes("Команда уже использована."));
  assert.equal(writes,1);assert.equal(ui.btn("Повторить отправку"),undefined);
  ui.close();ui.select(A);await ui.until(()=>ui.card("Открытая заявка А"));
  readDenied=true;ui.open("Открытая заявка А");
  await ui.until(()=>!ui.dialog()&&ui.status().includes("недоступна"));
  assert.doesNotMatch(ui.status(),/private/);
});

test("role revocation on focus clears uncertain request and retained history",async t=>{
  const ui=await crm(t,{handler(body){
    if(body.action==="tenant_staff_chat_send")throw Error("lost");
  }});
  ui.data.history[A]=[message("Приватный вопрос")];
  ui.open("Открытая заявка А");await ui.until(()=>ui.el("dialog textarea"));
  ui.draft("Неизвестно, отправлено ли");ui.submit();
  await ui.until(()=>ui.btn("Повторить отправку"));
  const memberA=ui.data.members[0];ui.data.members=ui.data.members.slice(1);
  ui.w.dispatchEvent(new ui.w.Event("focus"));
  await ui.until(()=>ui.card("Открытая заявка Б"));
  assert.equal(ui.dialog(),null);assert.doesNotMatch(ui.el("body").textContent,/Приватный вопрос|Неизвестно, отправлено/);
  ui.data.members=[memberA,...ui.data.members];ui.w.dispatchEvent(new ui.w.Event("focus"));
  await ui.until(()=>ui.el("#agency-chooser option").value===A);
  ui.select(A);await ui.until(()=>ui.card("Открытая заявка А"));
  ui.open("Открытая заявка А");await ui.until(()=>ui.el("dialog textarea"));
  assert.equal(ui.btn("Повторить отправку"),undefined);
});
