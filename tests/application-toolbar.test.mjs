import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="196b4f2a-ed33-4b13-8510-7da19ca238a4";
const app={id,service:"Учебная заявка · показ квартиры",status:"Новая",details:"Учебная запись",assigned_telegram_id:null};

async function legacy(t,role){
  const events=[];
  const dom=new JSDOM(html,{
    url:"http://127.0.0.1:25438",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body);events.push(body);
        if(body.action==="login")return Response.json({token:"fixture",role,telegram_id:1});
        if(body.action==="apps")return Response.json([app]);
        if(body.action==="clients"||body.action==="application_trash_list")return Response.json([]);
        throw Error("Unexpected action "+body.action);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,d=w.document,el=s=>d.querySelector(s);
  const btn=(name,node=d)=>[...node.querySelectorAll("button")].find(x=>x.textContent===name);
  const until=async fn=>{for(let n=0;n<100;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}
    throw Error(el("#message").textContent+" "+el("#rows").textContent);};
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>el("#rows>.application-list-toolbar"));
  return {el,btn,until,events};
}

test("legacy applications place the same queue and owner trash in one row, separate from cards",async t=>{
  const {el,btn,until,events}=await legacy(t,"owner");
  const toolbar=el("#rows>.application-list-toolbar");
  assert.equal(toolbar.nextElementSibling.tagName,"ARTICLE");
  assert.equal(toolbar.querySelector("nav").getAttribute("aria-label"),"Очередь заявок");
  assert.equal(btn("Все",toolbar).getAttribute("aria-pressed"),"true");
  btn("Новые",toolbar).click();
  await until(()=>btn("Новые",el("#rows>.application-list-toolbar")).getAttribute("aria-pressed")==="true");
  assert.deepEqual(events.filter(x=>x.action==="apps").map(x=>x.scope),["all","new"]);
  btn("Корзина заявок").click();
  await until(()=>el("dialog")?.open);
  assert.match(el("dialog").textContent,/Корзина пуста/);
  assert.equal(events.at(-1).action,"application_trash_list");
  btn("Закрыть",el("dialog")).click();
  btn("Клиенты").click();
  await until(()=>!el("#rows>.application-list-toolbar"));
  assert.equal(btn("Корзина клиентов")?.parentElement,el("#rows"));
});

test("partner has queue actions but not the owner trash control",async t=>{
  const {el,btn,events}=await legacy(t,"partner");
  assert.ok(el("#rows>.application-list-toolbar nav"));
  assert.equal(btn("Корзина заявок"),undefined);
  assert.equal(events.some(x=>x.action==="application_trash_list"),false);
});
