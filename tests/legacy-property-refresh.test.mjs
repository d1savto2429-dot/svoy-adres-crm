import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="75000000-0000-0000-0000-000000000001";
const title="Учебное объявление: квартира";
const old={id,title,address:"Учебный адрес",status:"active",kind:"apartment",operation:"rent",price_rub:3500000.17,
  area_m2:null,rooms:null,property_description:null,rent_commission_percent:null,published_at:null};
const refreshed={...old,rent_commission_percent:60,area_m2:"45.5",rooms:2};
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));

async function setup(t,readback){
  const events=[];
  let row={...old},gateUsed=false;
  const dom=new JSDOM(html,{
    url:"http://127.0.0.1:25464",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.confirm=()=>true;
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.fetch=async (path,options)=>{
        assert.equal(path,"/crm-api");
        const body=JSON.parse(options.body),{action}=body;
        events.push(body);
        if(action==="login")return Response.json({token:"fixture",role:"owner",telegram_id:1});
        if(action==="apps"||action==="session_status")return Response.json([]);
        if(action==="properties"){
          if(row.rent_commission_percent===60&&!gateUsed){gateUsed=true;return readback();}
          return Response.json([row]);
        }
        if(action==="property_edit"){row={...refreshed};return Response.json({ok:true,id});}
        if(action==="property_publish"){row={...row,published_at:"2026-12-24T05:30:18+00:00"};return Response.json({ok:true});}
        throw Error("Unexpected action "+action);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,d=w.document,el=s=>d.querySelector(s);
  const btn=(name,node=d)=>[...node.querySelectorAll("button")].find(x=>x.textContent===name);
  const status=()=>el("dialog [role=status]")?.textContent||el("#message").textContent;
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick();}throw Error(status()+" "+el("#rows").textContent);};
  const submit=(form=el("dialog form"))=>form.dispatchEvent(new w.Event("submit",{cancelable:true}));
  submit(el("#form"));await until(()=>!el("#panel").hidden);
  btn("Недвижимость").click();await until(()=>btn("Редактировать"));
  const stale=el("#rows article");
  btn("Редактировать",stale).click();await until(()=>el("dialog"));
  const commission=[...el("dialog").querySelectorAll("label")].find(l=>l.textContent==="Комиссия с арендатора, %").querySelector("input");
  commission.value="60";
  submit();
  return {w,el,btn,status,until,submit,events,stale};
}

test("legacy editor removes stale publish action and holds modal until confirmed save list finishes",async t=>{
  let finish;
  const ui=await setup(t,()=>new Promise(resolve=>{finish=resolve;}));
  await ui.until(()=>finish);
  const dlg=ui.el("dialog");
  assert.ok(dlg.open);assert.equal(ui.stale.isConnected,false);
  assert.equal(ui.el("#rows article"),null);
  assert.match(ui.status(),/Карточка сохранена. Обновляю список/);
  assert.equal(ui.btn("Сохранить",dlg).disabled,true);
  assert.equal(ui.btn("Отмена",dlg).disabled,true);
  const escape=new ui.w.Event("cancel",{cancelable:true});
  dlg.dispatchEvent(escape);assert.equal(escape.defaultPrevented,true);
  ui.submit();assert.equal(ui.events.filter(x=>x.action==="property_edit").length,1);
  finish(Response.json([refreshed]));
  await ui.until(()=>ui.el("dialog")===null&&ui.btn("Опубликовать на сайте"));
  ui.btn("Опубликовать на сайте").click();
  await ui.until(()=>ui.el("#rows article")?.textContent.includes("Опубликован на сайте"));
  assert.equal(ui.events.filter(x=>x.action==="property_publish").length,1);
});

test("after a confirmed legacy edit and failed read, retry refresh only, never the mutation",async t=>{
  const ui=await setup(t,()=>new Response("synthetic transport issue",{status:503}));
  await ui.until(()=>ui.btn("Обновить список",ui.el("dialog")));
  assert.equal(ui.el("#rows article"),null);
  assert.match(ui.status(),/Карточка сохранена, но список не обновился/);
  assert.equal(ui.events.filter(x=>x.action==="property_edit").length,1);
  ui.submit();await ui.until(()=>!ui.el("dialog")&&ui.btn("Опубликовать на сайте"));
  assert.equal(ui.events.filter(x=>x.action==="property_edit").length,1);
  assert.equal(ui.events.filter(x=>x.action==="properties").length,3);
});

test("late legacy read after logout cannot restore cards or disclose a backend message",async t=>{
  let finish;
  const ui=await setup(t,()=>new Promise(resolve=>{finish=resolve;}));
  await ui.until(()=>finish);
  ui.btn("Выйти").click();assert.equal(ui.el("#panel").hidden,true);
  finish(new Response("private database data",{status:503}));
  await tick();assert.equal(ui.el("dialog"),null);assert.equal(ui.el("#rows article"),null);
  assert.doesNotMatch(ui.el("#message").textContent,/private|Ошибка сервера/);
});
