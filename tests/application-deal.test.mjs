import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="32000000-0000-0000-0000-000000000001";
const dealId="32000000-0000-0000-0000-000000000002";
const incomeId="32000000-0000-0000-0000-000000000003";
const at="2030-10-25T10:10:00Z";
const income={id:incomeId,amount_kopecks:"900719925474099307",description:"<img src=x> Тест",approved_at:at};
function deal(stage,revision=1,extra={}){
  return {id:dealId,application_id:id,stage,revision,income_operation_id:null,
    can_close:stage==="signed",history:[{stage,at}],...extra};
}
const error=status=>Response.json({error:"error"},{status});

async function crm(t,{role="owner",telegram_id=111,application={},marker=" data-session-watch",
  url="https://crm.test.invalid/",respond=()=>null}={}){
  const calls=[],confirmations=[];
  let allow=true;
  const item={id,assigned_telegram_id:111,status:"В работе",service:"Учебная заявка",...application};
  const ui=new JSDOM(html.replace("<main>","<main"+marker+">"),{url,runScripts:"dangerously",beforeParse(w){
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
    w.confirm=text=>{confirmations.push(text);return allow;};
    w.fetch=async (target,options)=>{
      const request=JSON.parse(options.body);
      if(request.action==="login")return Response.json({token:"synthetic",role,telegram_id});
      if(request.action==="apps")return Response.json([item]);
      assert.equal(target,"/crm-api");
      calls.push(request);
      const result=await respond(request);
      return result instanceof Response?result:Response.json(result);
    };
  }});
  t.after(()=>ui.window.close());
  const doc=ui.window.document;
  const button=text=>[...doc.querySelectorAll("button")].find(node=>node.textContent===text);
  const click=text=>{const b=button(text);assert.ok(b,text);b.click();};
  const dialog=()=>doc.querySelector("#dealDialog")?.textContent||"";
  async function until(check){
    for(let i=0;i<100;i++){
      if(check())return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    throw Error(dialog()+" "+doc.getElementById("message").textContent);
  }
  doc.getElementById("form").dispatchEvent(new ui.window.Event("submit",{cancelable:true}));
  await until(()=>doc.getElementById("rows").textContent.includes(item.service));
  const select=value=>{
    const node=doc.getElementById("dealIncome");
    node.value=value;node.dispatchEvent(new ui.window.Event("change"));
  };
  return {calls,doc,button,click,dialog,until,select,confirmations,confirm:value=>{allow=value;}};
}

test("owner opens, signs and links exactly one approved income without making a payment",async t=>{
  const ui=await crm(t,{respond:r=>{
    if(r.action==="application_deal")return null;
    if(r.action==="open_deal")return deal("preparation",0);
    if(r.transition==="sign")return deal("signed",2);
    if(r.action==="deal_income_candidates")return [income];
    if(r.transition==="close")return deal("closed",3,{income_operation_id:incomeId});
    throw Error("Unexpected action");
  }});
  ui.click("Сделка");await ui.until(()=>ui.button("Открыть сделку"));
  ui.click("Открыть сделку");await ui.until(()=>ui.button("Подписать"));
  ui.click("Подписать");await ui.until(()=>ui.button("Закрыть сделку"));
  assert.match(ui.dialog(),/не создаёт платёж/);
  assert.match(ui.dialog().replace(/\s/g,""),/9007199254740993,07₽/);
  assert.match(ui.dialog(),/17:10/);
  assert.match(ui.dialog(),/<img src=x>/);assert.equal(ui.doc.querySelector("dialog img"),null);
  assert.equal(ui.button("Закрыть сделку").disabled,true);
  ui.click("Закрыть сделку");assert.equal(ui.calls.length,4);
  ui.select(incomeId);
  ui.confirm(false);ui.click("Закрыть сделку");
  assert.equal(ui.calls.length,4);
  assert.match(ui.confirmations.at(-1),/07 ₽/);
  ui.confirm(true);
  const finish=ui.button("Закрыть сделку");finish.click();finish.click();
  await ui.until(()=>ui.dialog().includes("Этап: Закрыта"));
  assert.equal(ui.button("Отменить сделку"),undefined);
  assert.equal(ui.doc.querySelector("#dealIncome"),null);
  const requests=ui.calls.filter(c=>c.request_id);
  assert.equal(new Set(requests.map(c=>c.request_id)).size,3);
  assert.deepEqual(ui.calls.map(({request_id,...fields})=>fields),[
    {action:"application_deal",id},{action:"open_deal",id},
    {action:"change_deal",id,deal_id:dealId,revision:0,transition:"sign"},
    {action:"deal_income_candidates",id,deal_id:dealId},
    {action:"change_deal",id,deal_id:dealId,revision:2,transition:"close",income_operation_id:incomeId}
  ]);
});

test("retries unchanged writes; changing income after a refresh gets a new request ID",async t=>{
  let attempt=0;
  const ui=await crm(t,{respond:r=>{
    if(r.action==="application_deal")return deal("signed",2);
    if(r.action==="deal_income_candidates")return [income,{...income,id:dealId,amount_kopecks:"102"}];
    if(++attempt===1)throw Error("lost");
    if(attempt===2)return error(503);
    return deal("closed",3,{income_operation_id:dealId});
  }});
  ui.click("Сделка");await ui.until(()=>ui.button("Закрыть сделку"));
  ui.select(incomeId);ui.click("Закрыть сделку");await ui.until(()=>ui.button("Повторить запрос"));
  ui.click("Повторить запрос");await ui.until(()=>ui.button("Обновить сделку"));
  ui.click("Обновить сделку");await ui.until(()=>ui.button("Закрыть сделку"));
  ui.select(dealId);ui.click("Закрыть сделку");await ui.until(()=>ui.dialog().includes("Этап: Закрыта"));
  const writes=ui.calls.filter(c=>c.request_id);
  assert.deepEqual(writes[0],writes[1]);
  assert.notEqual(writes[1].request_id,writes[2].request_id);
  assert.equal(writes[2].income_operation_id,dealId);
});

test("assigned partner never sees income; conflict loads fresh history without repeating writes",async t=>{
  let reads=0;
  const ui=await crm(t,{role:"partner",respond:r=>r.action==="application_deal"?
    ++reads===1?deal("signed",2):deal("cancelled",3):error(409)});
  ui.click("Сделка");await ui.until(()=>ui.button("Отменить сделку"));
  assert.equal(ui.button("Закрыть сделку"),undefined);
  ui.confirm(false);ui.click("Отменить сделку");assert.equal(ui.calls.length,1);
  ui.confirm(true);ui.click("Отменить сделку");
  await ui.until(()=>ui.dialog().includes("Этап: Отменена"));
  assert.match(ui.dialog(),/Конфликт/);
  assert.equal(ui.button("Повторить запрос"),undefined);
  assert.deepEqual(ui.calls.map(r=>r.action),["application_deal","change_deal","application_deal"]);
  assert.equal(ui.calls[1].transition,"cancel");
  assert.ok(!("income_operation_id" in ui.calls[1]));
});

test("legacy CRM, GitHub Pages and unassigned partners have no deals control",async t=>{
  for(const options of [{marker:""},{url:"https://d1savto2429-dot.github.io/"},{role:"partner",telegram_id:222}]){
    const ui=await crm(t,options);
    assert.equal(ui.button("Сделка"),undefined);
    assert.equal(ui.calls.length,0);
  }
});

test("read-only state, missing approvals and access errors never offer closing",async t=>{
  for(const [application,state,candidates,expected] of [
    [{status:"Завершена"},deal("signed"),null,/только просмотр/],
    [{assigned_telegram_id:null},null,null,/назначьте/],
    [{},deal("signed",2,{can_close:false}),null,/только владелец/],
    [{},deal("signed"),[],/Нет подходящих/],
    [{},deal("signed"),error(503),/Не удалось проверить доходы/],
    [{},deal("signed"),error(403),/права изменились/],
    [{},deal("closed",3,{income_reversed:true}),null,/сторнирован/]
  ]){
    const ui=await crm(t,{application,respond:r=>r.action==="application_deal"?state:candidates});
    ui.click("Сделка");await ui.until(()=>expected.test(ui.dialog()));
    assert.equal(ui.button("Закрыть сделку"),undefined);
    assert.equal(ui.button("Открыть сделку"),undefined);
    assert.equal(ui.calls.length,candidates===null?1:2);
  }
});

test("a mismatched success response cannot confirm signing; a revoked session clears the dialog",async t=>{
  let writes=0;
  const ui=await crm(t,{respond:r=>r.action==="application_deal"?deal("preparation"):
    ++writes===1?deal("signed",2,{application_id:incomeId}):error(401)});
  ui.click("Сделка");await ui.until(()=>ui.button("Подписать"));
  ui.click("Подписать");await ui.until(()=>ui.button("Повторить запрос"));
  assert.doesNotMatch(ui.dialog(),/Этап: Подписана/);
  ui.click("Повторить запрос");
  await ui.until(()=>!ui.doc.getElementById("login").hidden);
  assert.equal(ui.dialog(),"");
  assert.equal(ui.doc.getElementById("rows").textContent,"");
});

const agencyA="72000000-0000-0000-0000-000000000001",agencyB="72000000-0000-0000-0000-000000000002",tenantUser="72000000-0000-0000-0000-000000000003";
const foreignId="72000000-0000-0000-0000-000000000004";
const tenantPrep={id:dealId,application_id:id,revision:1,stage:"preparation",history:[{stage:"preparation",at}]};
const tenantSigned={...tenantPrep,revision:2,stage:"signed",history:[...tenantPrep.history,{stage:"signed",at}]};
const tenantCancelled={...tenantSigned,revision:3,stage:"cancelled",history:[...tenantSigned.history,{stage:"cancelled",at}]};
const tenantFlags="data-tenant-intake data-tenant-deal-read data-tenant-deal-write";
const tenantTeam=(agency_id,role="owner")=>({agency_id,role,agencies:{name:agency_id===agencyA?"А":"Б"}});
async function tenantCrm(t,{flags=tenantFlags,url="https://127.0.0.1:25444",role="owner",application={},respond=()=>undefined}={}){
  const calls=[],confirmations=[],issues=[];
  let allow=true;
  const data={members:[tenantTeam(agencyA,role),tenantTeam(agencyB)],row:null,
    applications:[{id,status:"В работе",assignee_user_id:tenantUser,service:"Заявка А",details:"Учебная заявка А",client_id:"foo",...application}]};
  const dom=new JSDOM(html.replace("<main>","<main "+flags+">"),{url,runScripts:"dangerously",pretendToBeVisual:true,
    beforeParse(w){
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.confirm=text=>{confirmations.push(text);return allow;};
      w.addEventListener("error",e=>issues.push(e.message));
      w.fetch=async(path,opts)=>{
        assert.equal(path,"/crm-api");
        const req=JSON.parse(opts.body);calls.push(req);
        const custom=await respond(req,data,opts);
        if(custom!==undefined)return custom instanceof Response?custom:Response.json(custom);
        if(req.action==="tenant_login")return Response.json({token:"synthetic",user_id:tenantUser,memberships:data.members});
        if(req.action==="tenant_memberships")return Response.json(data.members);
        if(req.action==="tenant_applications")return Response.json(req.agency_id===agencyA?data.applications:
          [{id:foreignId,status:"В работе",assignee_user_id:tenantUser,service:"Заявка Б",details:"Учебная заявка Б",client_id:"bar"}]);
        if(req.action==="tenant_deal_read")return Response.json(req.agency_id===agencyA?data.row:null);
        if(req.action==="tenant_clients"||req.action==="tenant_assignees")return Response.json([]);
        throw Error("Unexpected action "+req.action);
      };
    }
  });
  t.after(()=>dom.window.close());const w=dom.window,doc=w.document;
  const btn=(text,scope=doc)=>[...scope.querySelectorAll("button")].find(x=>x.textContent===text);
  const click=text=>{const b=btn(text);assert.ok(b,text);assert.ok(!b.disabled);b.click();};
  const modal=()=>doc.querySelector("dialog"),status=()=>modal()?.querySelector("[role=status]")?.textContent||doc.querySelector("#message").textContent;
  async function until(check){for(let i=0;i<200;i++){if(check())return;await new Promise(resolve=>setTimeout(resolve,5));}throw Error(status()+" / "+modal()?.textContent);}
  doc.querySelector("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>doc.querySelector("#rows").textContent.includes("Заявка А"));
  return {w,doc,btn,click,modal,status,until,calls,data,issues,confirmations,confirm:v=>allow=v,
    writes:()=>calls.filter(r=>r.action==="tenant_deal_write"),change:agency=>{const node=doc.querySelector("#agency-chooser");node.value=agency;node.dispatchEvent(new w.Event("change"));},
    open:async()=>{click("Сделка");await until(()=>modal()&&(!status().includes("Загружаю")));}};
}

test("tenant deal commands open, record signing and cancel only after confirmation, no financial fields",async t=>{
  const ui=await tenantCrm(t,{respond:(r,d)=>{
    if(r.action==="tenant_deal_write"){d.row=({open:tenantPrep,sign:tenantSigned,cancel:tenantCancelled})[r.operation];return d.row;}
  }});
  await ui.open();await ui.until(()=>ui.btn("Открыть сделку"));
  ui.confirm(false);ui.click("Открыть сделку");assert.equal(ui.writes().length,0);
  ui.confirm(true);ui.click("Открыть сделку");await ui.until(()=>ui.btn("Отметить подписание"));
  assert.match(ui.modal().textContent,/Этап: Подготовка/);
  ui.click("Отметить подписание");await ui.until(()=>ui.modal().textContent.includes("Этап: Подписание отмечено"));
  assert.match(ui.confirmations.at(-1),/не электронная подпись/);
  ui.click("Отменить сделку");await ui.until(()=>ui.modal().textContent.includes("Этап: Отменена"));
  assert.equal(ui.btn("Отменить сделку"),undefined);assert.equal(ui.btn("Закрыть сделку"),undefined);
  const commands=ui.writes();
  assert.equal(new Set(commands.map(r=>r.request_id)).size,3);
  assert.deepEqual(commands.map(({request_id,...body})=>body),[
    {action:"tenant_deal_write",agency_id:agencyA,id,operation:"open"},
    {action:"tenant_deal_write",agency_id:agencyA,id,operation:"sign",deal_id:dealId,revision:1},
    {action:"tenant_deal_write",agency_id:agencyA,id,operation:"cancel",deal_id:dealId,revision:2}
  ]);assert.deepEqual(ui.issues,[]);
});

test("tenant deal write requires paired flag, loopback, active assigned application",async t=>{
  for(const opts of [{flags:"data-tenant-intake data-tenant-deal-read"},{application:{status:"Завершена"}},
    {application:{status:"Новая"}},{application:{assignee_user_id:null}},{role:"realtor",application:{assignee_user_id:foreignId}}]){
    const ui=await tenantCrm(t,opts);await ui.open();await ui.until(()=>ui.status().includes("ещё не открыта"));
    assert.equal(ui.btn("Открыть сделку"),undefined);assert.deepEqual(ui.writes(),[]);
  }
  const outside=await tenantCrm(t,{url:"https://crm.test.invalid/"});assert.equal(outside.btn("Сделка"),undefined);
});

test("uncertain mutation cannot change operation; retry same UUID after reopening, then permit next stage",async t=>{
  let attempts=0;
  const ui=await tenantCrm(t,{respond:(r,d)=>{
    if(r.action==="tenant_deal_write"){
      attempts++;d.row=tenantPrep;
      if(attempts===1)throw Error("response lost after commit");
      return tenantPrep;
    }
  }});
  await ui.open();ui.click("Открыть сделку");
  await ui.until(()=>ui.btn("Повторить: Открыть сделку"));
  assert.equal(ui.btn("Отметить подписание"),undefined);
  ui.click("Закрыть");await ui.open();await ui.until(()=>ui.btn("Повторить: Открыть сделку"));
  ui.click("Повторить: Открыть сделку");await ui.until(()=>ui.btn("Отметить подписание"));
  assert.equal(ui.writes().length,2);assert.deepEqual(ui.writes()[0],ui.writes()[1]);
  assert.match(ui.status(),/Изменение подтверждено/);
});

test("conflict refreshes authoritative stage; permission denial hides dialog and prevents further write",async t=>{
  let attempts=0;
  const ui=await tenantCrm(t,{respond:(r,d)=>{
    if(r.action==="tenant_deal_write"){
      attempts++;if(attempts===1){d.row=tenantPrep;return error(409);}
      return error(403);
    }
  }});
  await ui.open();ui.click("Открыть сделку");await ui.until(()=>ui.btn("Отметить подписание"));
  assert.match(ui.status(),/Команда не выполнена или сделка уже изменилась/);
  assert.equal(ui.btn("Повторить: Открыть сделку"),undefined);
  ui.click("Отметить подписание");await ui.until(()=>!ui.modal());
  assert.match(ui.status(),/Сделка недоступна/);
  assert.notEqual(ui.writes()[0].request_id,ui.writes()[1].request_id);
});

test("delayed write from previous agency never restores the dialog or leaks another team's state",async t=>{
  let release,entered;const ready=new Promise(resolve=>entered=resolve);
  const ui=await tenantCrm(t,{respond:(r,d)=>{
    if(r.action==="tenant_deal_write"){entered();return new Promise(resolve=>{release=()=>{d.row=tenantPrep;resolve(tenantPrep);};});}
  }});
  await ui.open();ui.click("Открыть сделку");await ready;
  ui.change(agencyB);await ui.until(()=>ui.doc.querySelector("#rows").textContent.includes("Заявка Б"));
  release();await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(ui.modal(),null);assert.ok(!ui.doc.body.textContent.includes("Этап: Подготовка"));
  await ui.open();await ui.until(()=>ui.btn("Открыть сделку"));
  assert.equal(ui.btn("Повторить: Открыть сделку"),undefined);
  assert.equal(ui.writes().length,1);
});
