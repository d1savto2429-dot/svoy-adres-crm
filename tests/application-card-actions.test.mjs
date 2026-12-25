import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="196b4f2a-ed33-4b13-8510-7da19ca238a4";

async function open(t,role){
  const events=[];
  const item={id,service:"Учебная заявка · аренда",status:"В работе",priority:"normal",details:"Учебная запись",
    source:"unknown",assigned_telegram_id:1,deadline:"2030-01-01T00:00:00Z"};
  const dom=new JSDOM(html,{
    url:"http://127.0.0.1:25438",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(window){
      window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new window.Event("close"));};
      window.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body);events.push(body);
        if(body.action==="login")return Response.json({token:"fixture",role,telegram_id:role==="owner"?1:2});
        if(body.action==="apps")return Response.json([item]);
        if(body.action==="application_priority"){item.priority=body.priority;return Response.json({ok:true});}
        if(body.action==="change"){item.status=body.status;return Response.json({ok:true,notified:false});}
        if(body.action==="application_notes"||body.action==="application_messages")return Response.json([]);
        throw Error("Unexpected action "+body.action);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,d=w.document,el=selector=>d.querySelector(selector);
  const card=()=>el("#rows>article.application-card");
  const button=(name,node=card())=>[...(node?.querySelectorAll("button")||[])].find(x=>x.textContent===name);
  const until=async fn=>{for(let n=0;n<100;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}
    throw Error(el("#message").textContent+" "+el("#rows").textContent);};
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(card);
  return {el,card,button,events,until};
}

test("ordinary application actions, labeled fields and write commands stay separate and intact",async t=>{
  const {el,card,button,events,until}=await open(t,"owner");
  const actions=card().querySelector(":scope>.application-card-actions");
  assert.equal(actions.getAttribute("aria-label"),"Действия по заявке");
  for(const name of ["Отметить первый контакт","Переписка с клиентом","Внутренние заметки","Сменить ответственного"])
    assert.ok(button(name,actions),name);
  const fields=card().querySelector(":scope>.application-card-fields");
  assert.equal(fields.getAttribute("aria-label"),"Параметры заявки");
  const [priority,status]=fields.querySelectorAll(".application-card-field");
  assert.equal(priority.querySelector("label").firstChild.textContent,"Приоритет");
  assert.equal(status.querySelector("label").firstChild.textContent,"Статус");
  assert.equal(priority.querySelector("select").value,"normal");
  assert.equal(status.querySelector("select").value,"В работе");
  priority.querySelector("select").value="high";
  button("Сохранить приоритет",priority).click();
  await until(()=>card().querySelector(".application-card-field select").value==="high"&&fields!==card().querySelector(".application-card-fields"));
  assert.deepEqual(events.find(x=>x.action==="application_priority"),{action:"application_priority",id,priority:"high"});
  const updated=card().querySelectorAll(".application-card-field")[1];
  updated.querySelector("select").value="Ожидаем документы";
  button("Сохранить статус",updated).click();
  await until(()=>el("#message").textContent.includes("Клиент")||el("#message").textContent.includes("Сохранено"));
  assert.deepEqual(events.find(x=>x.action==="change"),{action:"change",id,status:"Ожидаем документы"});
  button("Внутренние заметки").click();
  await until(()=>el("dialog")?.open);
  assert.equal(el("dialog h2").textContent,"Внутренние заметки");
  assert.deepEqual(events.find(x=>x.action==="application_notes"),{action:"application_notes",id});
});

test("non-assignee sees read-only priority and no newly granted application edits",async t=>{
  const {card,button,events}=await open(t,"partner");
  const fields=card().querySelector(":scope>.application-card-fields");
  assert.equal(fields.textContent,"Приоритет: Обычный");
  assert.equal(fields.querySelectorAll("select,button").length,0);
  for(const name of ["Внутренние заметки","Сменить ответственного","Сохранить приоритет","Сохранить статус","В корзину"])
    assert.equal(button(name),undefined,name);
  assert.ok(events.every(x=>x.action==="login"||x.action==="apps"));
});
