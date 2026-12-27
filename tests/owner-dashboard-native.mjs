import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {after,before,test} from "node:test";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const mod=process.env.SVOY_PLAYWRIGHT_MODULE,chrome=process.env.SVOY_CHROMIUM;
assert.ok(path.isAbsolute(mod??"")&&path.isAbsolute(chrome??""),"Set SVOY_PLAYWRIGHT_MODULE and SVOY_CHROMIUM to trusted local binaries.");
const {chromium}=await import(pathToFileURL(mod).href);
const CAP="first_agency_owner_dashboard_capability",DASH="first_agency_owner_dashboard";
const TOKEN="synthetic-owner-session";
const dates={
  today:["2026-12-28","2026-12-29"],
  week:["2026-12-28","2027-01-04"],
  month:["2026-12-01","2027-01-01"],
};
const sample=(period="today",empty=false)=>({
  schema:"owner_dashboard_v1",period,timezone:"Asia/Novosibirsk",start_date:dates[period][0],end_date_exclusive:dates[period][1],
  requests:empty?{total:0,new:0,active:0,closed:0,overdue_contact:0}:{total:8,new:2,active:5,closed:1,overdue_contact:3},
  tasks:empty?{due:0,meetings:0}:{due:6,meetings:2},
});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
let browser;
before(async()=>{browser=await chromium.launch({executablePath:chrome,headless:true,args:[
  "--disable-background-networking","--disable-component-update","--no-default-browser-check",
]});});
after(async()=>{await browser?.close();});
const row={id:"b91c16fc-d963-4370-aab4-438ed3ef94e9",service:"Покупка недвижимости",status:"Новая",details:"Учебная заявка"};
function reply(res,status,value){
  if(res.destroyed)return;
  res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
  res.end(JSON.stringify(value));
}
async function fixture(t,options={}){
  let role=options.role??"owner",cap=options.cap??(()=>[200,{enabled:true}]);
  let plan=options.plan??(req=>[200,sample(req.period)]);
  const received=[],unexpected=[],external=[],errors=[];
  const server=createServer(async(req,res)=>{
    if(req.url==="/"&&req.method==="GET"){
      const marker=options.marker===false?"":' data-first-agency-owner-dashboard="1"';
      const tenant=options.tenant?" data-tenant-intake":"";
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
      res.end(html.replace("<main>",'<main data-session-watch'+marker+tenant+'>'));return;
    }
    if(req.url!=="/crm-api"||req.method!=="POST"){res.writeHead(404);res.end();return;}
    let body="";
    for await (const chunk of req){body+=chunk;if(body.length>8192){res.writeHead(413);res.end();return;}}
    const request=JSON.parse(body);
    received.push({request,authorization:req.headers.authorization});
    if(request.action==="login")return reply(res,200,{role,telegram_id:42,token:TOKEN,user_id:row.id});
    if(req.headers.authorization!==("Bearer "+TOKEN))return reply(res,401,{error:"not authorized"});
    if(request.action==="apps")return reply(res,200,[row]);
    if(request.action==="session_status")return reply(res,200,{active:true});
    if(request.action===CAP){const [status,value]=await cap(request);return reply(res,status,value);}
    if(request.action===DASH){const [status,value]=await plan(request);return reply(res,status,value);}
    unexpected.push(request.action);
    reply(res,400,{error:"unexpected action"});
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const port=server.address().port,base="http://"+(options.hostname??"127.0.0.1")+":"+port;
  const context=await browser.newContext({
    viewport:options.mobile?{width:320,height:720}:{width:1280,height:850},
    deviceScaleFactor:1,isMobile:!!options.mobile,hasTouch:!!options.mobile,
  });
  await context.route("**/*",route=>{
    if(new URL(route.request().url()).origin!==base){external.push(route.request().url());return route.abort();}
    return route.continue();
  });
  let disposed=false;
  const dispose=async()=>{
    if(disposed)return;disposed=true;
    await context.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.deepEqual(external,[],"no external HTTP");
    assert.deepEqual(unexpected,[],"no write or unexpected API action");
    assert.deepEqual(errors,[],"no uncaught JS error");
  };
  t.after(dispose);
  const page=await context.newPage();
  page.on("pageerror",e=>errors.push(e.message));
  const responses=[];
  page.on("response",response=>{
    const r=response.request();
    if(r.method()==="POST"&&new URL(r.url()).pathname==="/crm-api")responses.push({action:r.postDataJSON()?.action,status:response.status()});
  });
  const respond=async(action,n=1)=>{
    const end=Date.now()+5000;
    while(Date.now()<end){
      const row=responses.filter(response=>response.action===action)[n-1];
      if(row)return row.status;
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    assert.fail("did not observe exact API action: "+action+" #"+n);
  };
  const matched=action=>received.filter(x=>x.request.action===action);
  const latch=async(action,n=1)=>{
    const end=Date.now()+5000;
    while(Date.now()<end){
      if(matched(action).length>=n)return;
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    assert.fail("fixture did not receive exact API action: "+action+" #"+n);
  };
  const login=async()=>{
    await page.locator("#email").fill("owner@example.invalid");
    await page.locator("#password").fill("fixture-only");
    await page.getByRole("button",{name:"Войти",exact:true}).click();
    await page.getByRole("heading",{name:"Покупка недвижимости",exact:true}).waitFor({timeout:5000});
  };
  await page.goto(base);
  const trigger=page.locator("#first-owner-dashboard");
  const dialog=page.getByRole("dialog",{name:"Сводка агентства"});
  const status=dialog.getByRole("status");
  await login();
  return {page,trigger,dialog,status,matched,respond,latch,login,dispose,setRole:r=>{role=r;},setPlan:p=>{plan=p;}};
}
async function assertNoProbe(w){
  assert.equal(await w.trigger.isVisible(),false);
  assert.equal(await w.page.evaluate(()=>firstOwnerDashboardAccess===null),true);
  assert.deepEqual(w.matched(CAP),[]);
  assert.deepEqual(w.matched(DASH),[]);
}
const request=(period)=>({request:{action:DASH,period},authorization:"Bearer "+TOKEN});
const metric=(w,term)=>w.dialog.locator("dl div").filter({has:w.page.locator("dt").filter({hasText:new RegExp("^"+term+"$","u")})}).locator("dd");
async function ready(w){await w.dialog.getByText("Сводка загружена.",{exact:true}).waitFor({timeout:5000});}

test("default off, non-loopback, tenant and partner do not send capability or analytics",async t=>{
  for(const options of [{marker:false},{hostname:"localhost"},{role:"partner"}]){
    const w=await fixture(t,options);
    await assertNoProbe(w);
    await w.dispose();
  }
  const tenant=await fixture(t,{marker:false});
  await tenant.page.evaluate(()=>{
    const main=document.querySelector("main");
    main.setAttribute("data-first-agency-owner-dashboard","1");
    main.setAttribute("data-tenant-intake","");
    loadFirstOwnerDashboardAccess();
  });
  await assertNoProbe(tenant);
});

test("exact owner capability is required; denial and malformed grant stay hidden",async t=>{
  for(const response of [[404,{error:"raw refusal"}],[200,{enabled:true,extra:"raw refusal"}],[200,{enabled:1}]]){
    const w=await fixture(t,{cap:()=>response});
    assert.equal(await w.respond(CAP),response[0]);
    await w.page.waitForFunction(()=>firstOwnerDashboardAccess?.settled===true,null,{timeout:5000});
    assert.equal(await w.trigger.isVisible(),false);
    assert.deepEqual(w.matched(CAP),[{request:{action:CAP},authorization:"Bearer "+TOKEN}]);
    assert.deepEqual(w.matched(DASH),[]);
    assert.doesNotMatch(await w.page.locator("body").innerText(),/raw refusal/);
    await w.dispose();
  }
});

test("owner opens explicit today summary via keyboard; metrics and local dates are validated",async t=>{
  const w=await fixture(t);
  await w.trigger.waitFor({timeout:5000});
  assert.deepEqual(w.matched(DASH),[]);
  await w.trigger.focus();await w.page.keyboard.press("Enter");await ready(w);
  assert.equal(await metric(w,"Всего").textContent(),"8");
  assert.equal(await metric(w,"Новые").textContent(),"2");
  assert.equal(await metric(w,"Первый контакт просрочен").textContent(),"3");
  assert.equal(await metric(w,"Открытые задачи и встречи").textContent(),"6");
  assert.equal(await metric(w,"Из них встречи").textContent(),"2");
  assert.match(await w.dialog.innerText(),/Новосибирск \(UTC\+7\)/u);
  assert.match(await w.dialog.innerText(),/28 декабря 2026/);
  assert.doesNotMatch(await w.dialog.innerText(),/29 декабря 2026|Учебная заявка/);
  assert.deepEqual(w.matched(DASH),[request("today")]);
});

test("mobile 320px fits and supports Escape focus restoration",async t=>{
  const w=await fixture(t,{mobile:true});await w.trigger.tap();await ready(w);
  const bounds=await w.dialog.boundingBox();
  assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=320);
  assert.equal(await w.dialog.evaluate(x=>x.scrollWidth<=x.clientWidth+1),true);
  assert.ok((await w.dialog.getByRole("button",{name:"Закрыть"}).boundingBox())?.height>=44);
  await w.page.keyboard.press("Escape");
  await w.dialog.waitFor({state:"detached",timeout:5000});
  assert.equal(await w.trigger.evaluate(x=>x===document.activeElement),true);
});

test("period change clears old values; late week reply cannot replace month",async t=>{
  const late=deferred(),requested=deferred();
  const w=await fixture(t,{plan:async req=>{
    if(req.period==="week"){requested.resolve();await late.promise;const r=sample("week");r.requests={total:99,new:99,active:0,closed:0,overdue_contact:0};return [200,r];}
    return [200,sample(req.period)];
  }});
  t.after(()=>late.resolve());
  await w.trigger.click();await ready(w);
  const week=w.dialog.getByRole("button",{name:"Текущая неделя"}),month=w.dialog.getByRole("button",{name:"Текущий месяц"});
  await week.click();await requested.promise;
  await w.dialog.getByText("Загрузка сводки…",{exact:true}).waitFor({timeout:5000});
  assert.equal(await w.dialog.locator("dd").count(),0);
  await month.click();await ready(w);
  late.resolve();assert.equal(await month.getAttribute("aria-pressed"),"true");
  assert.equal(await metric(w,"Всего").textContent(),"8");
  assert.match(await w.dialog.innerText(),/1 декабря 2026.*31 декабря 2026/s);
  assert.doesNotMatch(await w.dialog.innerText(),/99|4 января/);
  assert.deepEqual(w.matched(DASH),[request("today"),request("week"),request("month")]);
  await w.page.evaluate(()=>{++requestVersion;document.querySelector("main").setAttribute("data-test-view","departed");});
  await w.dialog.waitFor({state:"detached",timeout:5000});
});

test("failure and malformed records show no partly trusted counts, and retry is explicit",async t=>{
  const invalid=sample();invalid.requests.total=999;invalid.tasks.extra="PRIVATE-MARKER";
  const w=await fixture(t,{plan:()=>[503,{error:"PRIVATE-MARKER"}]});
  await w.trigger.click();
  await w.dialog.getByText("Не удалось загрузить сводку. Повторите запрос.",{exact:true}).waitFor({timeout:5000});
  assert.equal(await w.dialog.locator("dd").count(),0);
  assert.doesNotMatch(await w.dialog.innerText(),/PRIVATE-MARKER/);
  const retry=w.dialog.getByRole("button",{name:"Повторить"});
  w.setPlan(()=>[200,invalid]);await retry.click();
  await w.dialog.getByText("Не удалось загрузить сводку. Повторите запрос.",{exact:true}).waitFor({timeout:5000});
  assert.equal(await w.dialog.locator("dd").count(),0);
  assert.doesNotMatch(await w.dialog.innerText(),/PRIVATE-MARKER|999/);
  w.setPlan(()=>[200,sample("today",true)]);await retry.click();
  await w.dialog.getByText("За этот период нет заявок и незавершённых событий.",{exact:true}).waitFor({timeout:5000});
  assert.equal(await w.dialog.locator("dd").count(),0);
  assert.deepEqual(w.matched(DASH),[request("today"),request("today"),request("today")]);
});

test("404 revokes dashboard; 401 clears current summary and new partner login does not probe",async t=>{
  const w=await fixture(t,{plan:()=>[404,{error:"PRIVATE-MARKER"}]});
  await w.trigger.click();assert.equal(await w.respond(DASH),404);
  await w.dialog.waitFor({state:"detached",timeout:5000});
  assert.equal(await w.trigger.isVisible(),false);
  assert.equal(await w.page.evaluate(()=>firstOwnerDashboardAccess===null),true);
  await w.dispose();
  const s=await fixture(t);
  await s.trigger.click();await ready(s);
  s.setPlan(()=>[401,{error:"PRIVATE-MARKER"}]);
  await s.dialog.getByRole("button",{name:"Текущая неделя"}).click();
  assert.equal(await s.respond(DASH,2),401);
  await s.page.getByRole("heading",{name:"Вход в CRM"}).waitFor({timeout:5000});
  await s.dialog.waitFor({state:"detached",timeout:5000});
  assert.equal(await s.trigger.isVisible(),false);
  s.setRole("partner");await s.login();
  assert.equal(await s.page.evaluate(()=>firstOwnerDashboardAccess===null),true);
  assert.equal(s.matched(CAP).length,1);
});

test("closing while loading aborts period read, and late reply cannot recreate dashboard",async t=>{
  const late=deferred();
  const w=await fixture(t,{plan:async req=>{await late.promise;return [200,sample(req.period)];}});
  t.after(()=>late.resolve());
  await w.trigger.click();await w.latch(DASH);
  await w.dialog.getByRole("button",{name:"Закрыть"}).click();
  await w.dialog.waitFor({state:"detached",timeout:5000});
  late.resolve();assert.equal(await w.trigger.isVisible(),true);
  assert.equal(await w.page.locator(".first-owner-dashboard").count(),0);
  assert.deepEqual(w.matched(DASH),[request("today")]);
});
