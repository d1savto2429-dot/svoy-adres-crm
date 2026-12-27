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
const CAP="first_agency_realtor_helper_capability",HELP="first_agency_realtor_helper";
const TOKEN="synthetic-owner-session";
const ID="b91c16fc-d963-4370-aab4-438ed3ef94e9";
const OTHER="2a6d96ef-5a3e-45d0-a9c0-4dd79a08f29b";
const CLOSED="f644ba95-40fa-4358-b42b-fa4abeba700c";
const BAD="beyond-ui-contract";
let browser;
before(async()=>{browser=await chromium.launch({executablePath:chrome,headless:true,args:[
  "--disable-background-networking","--disable-component-update","--no-default-browser-check"
]});});
after(async()=>{await browser?.close();});
const idRow=(id,service,assigned=null,status="Новая")=>({
  id,service,status,assigned_telegram_id:assigned,details:"Синтетический текст не для черновика",
  source:"website",clients:{full_name:"Синтетический клиент",phone:"+70000000000"}
});
const rows=[idRow(ID,"Купить недвижимость",22),idRow(OTHER,"Ипотека",33),
  idRow(CLOSED,"Закрытая заявка",22,"Отменена"),idRow(BAD,"Запись без UUID",22)];
const result=(id=ID)=>({id,engine:"rules_v1",service:"buy",stage:"new",
  evidence:["service_recorded","property_linked"],questions:["region","budget"],
  next_action:"confirm_criteria",draft_code:"confirm_criteria"});
const ready=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function reply(res,status,data){
  if(res.destroyed)return;
  res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
  res.end(JSON.stringify(data));
}
async function website(t,options={}){
  let role=options.role??"owner",telegram_id=options.telegramId===undefined?22:options.telegramId;
  let capability=options.capability??(()=>[200,{enabled:true}]);
  let plan=options.plan??(request=>[200,result(request.id)]);
  const seen=[],unexpected=[];
  const server=createServer(async(req,res)=>{
    if(req.url==="/"&&req.method==="GET"){
      const enabled=options.marker===false?"":' data-first-agency-realtor-helper="1"';
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
      res.end(html.replace("<main>",'<main data-session-watch'+enabled+'>'));return;
    }
    if(req.url!=="/crm-api"||req.method!=="POST"){res.writeHead(404);res.end();return;}
    let body="";
    for await(const chunk of req){body+=chunk;if(body.length>8192){res.writeHead(413);res.end();return;}}
    const request=JSON.parse(body);
    seen.push({request,auth:req.headers.authorization});
    if(request.action==="login")return reply(res,200,{role,telegram_id,token:TOKEN,user_id:ID});
    if(req.headers.authorization!==("Bearer "+TOKEN))return reply(res,401,{error:"verify session"});
    if(request.action==="apps")return reply(res,200,rows);
    if(request.action==="session_status")return reply(res,200,{active:true});
    if(request.action==="clients")return reply(res,200,[]);
    if(request.action===CAP){const [code,data]=await capability(request);return reply(res,code,data);}
    if(request.action===HELP){const [code,data]=await plan(request);return reply(res,code,data);}
    unexpected.push(request.action);
    reply(res,400,{error:"Unexpected operation"});
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const port=server.address().port,base="http://"+(options.hostname??"127.0.0.1")+":"+port;
  const context=await browser.newContext({viewport:{width:options.width??1440,height:options.height??900}});
  let overflow=[];
  await context.route("**/*",route=>{
    if(new URL(route.request().url()).origin!==base){overflow.push(route.request().url());return route.abort();}
    return route.continue();
  });
  let cleaned=false;
  const dispose=async()=>{
    if(cleaned)return;
    cleaned=true;
    await context.close();server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    assert.deepEqual(unexpected,[],"preview must not use any write or unexpected API action");
    assert.deepEqual(overflow,[],"preview must not contact anything outside the fixture");
  };
  t.after(dispose);
  const page=await context.newPage();
  const responses=new Map(),actionOf=response=>{
    const req=response.request();
    if(req.method()!=="POST"||new URL(req.url()).pathname!=="/crm-api")return;
    return req.postDataJSON()?.action;
  };
  page.on("response",response=>{
    const action=actionOf(response);
    if(!action)return;
    const list=responses.get(action)??[];
    list.push(response);responses.set(action,list);
  });
  const responded=async(action,n=1)=>{
    while((responses.get(action)?.length??0)<n)
      await page.waitForResponse(res=>actionOf(res)===action);
    // 404 bodies are deliberately not consumed by api(). Chromium can keep
    // their transport open even after the app has handled the refusal.
    // Assert the exact response headers, then wait for the relevant UI state.
    return responses.get(action)[n-1];
  };
  const capabilityDisabled=async(status,number=1)=>{
    const response=await responded(CAP,number);
    assert.equal(response.status(),status);
    // A response event is earlier than response.json() and its finally handler.
    // Observe the existing UI state change before asserting absence of a button.
    await page.waitForFunction(()=>firstAgencyHelperSession?.state==="disabled",undefined,{polling:100});
  };
  const rendered=()=>page.waitForFunction(n=>document.querySelectorAll(".application-card").length===n,rows.length);
  const noCapability=async()=>{
    await rendered();
    assert.equal(await page.evaluate(()=>firstAgencyHelperSession===null),true);
  };
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.goto(base);
  const login=async()=>{
    await page.locator("#email").fill("operator@example.invalid");
    await page.locator("#password").fill("fixture-only");
    await page.getByRole("button",{name:"Войти",exact:true}).click();
    await page.getByRole("heading",{name:"Купить недвижимость",exact:true}).waitFor();
    await rendered();
  };
  const button=card=>page.locator(".application-card").filter({has:page.getByRole("heading",{name:card,exact:true})})
    .getByRole("button",{name:"Помощник риелтора",exact:true});
  const dialog=page.getByRole("dialog",{name:"Помощник риелтора"});
  const matched=action=>seen.filter(e=>e.request.action===action);
  await login();
  return {page,button,dialog,matched,login,responded,capabilityDisabled,noCapability,rendered,dispose,setCapability:value=>{capability=value;},setPlan:value=>{plan=value;}};
}

test("preview is off by default; missing flag, unexpected host and tenant build cannot probe or show it",async t=>{
  for(const options of [{marker:false},{hostname:"localhost"}]){
    const w=await website(t,options);
    await w.noCapability();
    assert.equal(await w.page.locator(".realtor-helper-trigger").count(),0);
    assert.equal(w.matched(CAP).length,0);
    assert.equal(w.matched(HELP).length,0);
    await w.dispose();
  }
  const tenant=await website(t,{marker:false});
  await tenant.page.locator("main").evaluate(main=>{
    main.setAttribute("data-first-agency-realtor-helper","1");
    main.setAttribute("data-tenant-intake","1");
  });
  const oldRow=await tenant.page.locator(".application-card").first().elementHandle();
  await tenant.page.locator("#apps").click();
  await tenant.responded("apps",2);
  await tenant.page.waitForFunction(node=>!node.isConnected,oldRow);
  await tenant.noCapability();
  assert.equal(tenant.matched(CAP).length,0);
  assert.equal(await tenant.page.locator(".realtor-helper-trigger").count(),0);
});

test("capability refusal or malformed response never exposes the trigger",async t=>{
  for(const response of [[404,{error:"raw-server-marker"}],[200,{enabled:true,other:"bad"}],[200,{enabled:1}]]){
    const w=await website(t,{capability:()=>response});
    await w.capabilityDisabled(response[0]);
    assert.deepEqual(w.matched(CAP),[{request:{action:CAP},auth:"Bearer "+TOKEN}]);
    assert.equal(await w.page.locator(".realtor-helper-trigger").count(),0);
    assert.equal(w.matched(HELP).length,0);
    assert.doesNotMatch(await w.page.locator("body").innerText(),/raw-server-marker/);
    await w.dispose();
  }
});

test("owner sees only active valid cards, opens via keyboard, sees fixed-text draft and no automatic operation",async t=>{
  const w=await website(t);
  const button=w.button("Купить недвижимость");
  await button.waitFor();
  assert.equal(await w.page.locator(".realtor-helper-trigger").count(),2);
  assert.equal(await w.button("Закрытая заявка").count(),0);
  assert.equal(await w.button("Запись без UUID").count(),0);
  assert.equal(w.matched(HELP).length,0);
  await button.press("Enter");
  await w.dialog.getByText("Подсказка подготовлена.").waitFor();
  assert.deepEqual(w.matched(HELP),[{request:{action:HELP,id:ID},auth:"Bearer "+TOKEN}]);
  const output=await w.dialog.innerText();
  for(const label of ["Локальная подсказка по правилам, не ИИ","Покупка · Новая","Есть связанный объект","Какой бюджет","Сверим".toLowerCase()]){
    assert.ok(output.toLowerCase().includes(label.toLowerCase()),label);
  }
  assert.doesNotMatch(output,/\+70000000000|Синтетический клиент|Синтетический текст|b91c16fc/);
  assert.equal(await w.dialog.locator("form,input,textarea,a").count(),0);
  assert.equal(await w.dialog.getByRole("button").count(),1);
  await w.page.keyboard.press("Escape");
  await w.dialog.waitFor({state:"detached"});
  assert.equal(await button.evaluate(el=>el===document.activeElement),true);
});

test("assigned partner only; unlinked partner and other roles cannot probe or open",async t=>{
  const w=await website(t,{role:"partner"});
  await w.button("Купить недвижимость").waitFor();
  assert.equal(await w.button("Ипотека").count(),0);
  assert.equal(await w.page.locator(".realtor-helper-trigger").count(),1);
  await w.button("Купить недвижимость").click();
  await w.dialog.getByText("Подсказка подготовлена.").waitFor();
  assert.equal(w.matched(HELP)[0].request.id,ID);
  for(const options of [{role:"partner",telegramId:null},{role:"viewer"}]){
    const v=await website(t,options);
    await v.noCapability();
    assert.equal(v.matched(CAP).length,0);
    assert.equal(await v.page.locator(".realtor-helper-trigger").count(),0);
    await v.dispose();
  }
});

test("320px mobile layout fits, with touch-sized close and no sideways scroll",async t=>{
  const w=await website(t,{width:320,height:650});
  await w.button("Купить недвижимость").click();
  await w.dialog.getByText("Подсказка подготовлена.").waitFor();
  const bounds=await w.dialog.evaluate(node=>({
    width:node.getBoundingClientRect().width,scroll:node.scrollWidth,client:node.clientWidth,
    documentWidth:document.documentElement.scrollWidth,
    close:node.querySelector("button").getBoundingClientRect().height
  }));
  assert.ok(bounds.width<=288&&bounds.scroll<=bounds.client&&bounds.documentWidth===320,JSON.stringify(bounds));
  assert.ok(bounds.close>=44);
  await w.dialog.getByRole("button",{name:"Закрыть"}).click();
  await w.dialog.waitFor({state:"detached"});
});

test("foreign and malformed response fails closed without leaked text and allows explicit retry",async t=>{
  const w=await website(t,{plan:()=>[200,{...result(OTHER),draft_code:'<img src=x onerror="alert(100)">' }]});
  await w.button("Купить недвижимость").click();
  await w.dialog.getByRole("button",{name:"Повторить"}).waitFor();
  assert.equal(await w.dialog.getByRole("heading",{name:"Что уточнить"}).count(),0);
  assert.equal(await w.dialog.locator("img").count(),0);
  assert.doesNotMatch(await w.dialog.innerText(),/onerror/);
  w.setPlan(request=>[200,result(request.id)]);
  await w.dialog.getByRole("button",{name:"Повторить"}).click();
  await w.dialog.getByText("Подсказка подготовлена.").waitFor();
  assert.deepEqual(w.matched(HELP).map(e=>e.request.id),[ID,ID]);
});

test("row and tab changes close pending preview, late replies never repopulate it",async t=>{
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  t.after(release);
  const w=await website(t,{plan:async request=>{await wait;return [200,result(request.id)];}});
  const pending=w.page.waitForRequest(req=>req.method()==="POST"&&req.postDataJSON().action===HELP);
  await w.button("Купить недвижимость").click();
  await pending;
  await w.dialog.getByText("Готовим подсказку…").waitFor();
  await w.page.locator("#clients").evaluate(node=>node.click());
  await w.dialog.waitFor({state:"detached"});
  await w.page.getByRole("heading",{name:"Клиенты",exact:true}).waitFor();
  release();
  await ready(100);
  assert.equal(await w.page.locator("#realtor-helper-title").count(),0);
  assert.doesNotMatch(await w.page.locator("body").innerText(),/Черновик фразы/);
});

test("404 conceals data and a 401 clears all preview state across login",async t=>{
  const w=await website(t,{plan:()=>[404,{message:"not for browser display"}]});
  await w.button("Купить недвижимость").click();
  await w.dialog.getByText("Подсказка для этой заявки недоступна.").waitFor();
  assert.doesNotMatch(await w.dialog.innerText(),/not for browser display/);
  assert.equal(await w.dialog.getByRole("button",{name:"Повторить"}).count(),0);
  await w.dialog.getByRole("button",{name:"Закрыть"}).click();
  w.setPlan(()=>[401,{error:"session expired"}]);
  await w.button("Купить недвижимость").click();
  await w.page.getByRole("heading",{name:"Вход в CRM"}).waitFor();
  await w.dialog.waitFor({state:"detached"});
  w.setCapability(()=>[404,{error:"disabled"}]);
  await w.login();
  await w.capabilityDisabled(404,2);
  assert.equal(w.matched(CAP).length,2);
  assert.equal(await w.page.locator(".realtor-helper-trigger").count(),0);
});
