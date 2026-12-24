import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id=n=>"72000000-0000-0000-0000-"+String(n).padStart(12,"0");
const A=id(1),B=id(2);
const property={id:id(3),title:"Учебная квартира",address:"Искитим",published_at:"2026-12-13T00:00:00Z"};
const second={id:id(4),title:"Учебный дом",address:"Бердск",published_at:null};
const firstPhoto={id:id(5),visible:true,sort_index:1,is_cover:true};
const team=(agency_id,role="owner")=>({agency_id,role,agencies:{name:agency_id===A?"Агентство А":"Бюро Б"}});
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
const mode="data-tenant-intake data-tenant-photos";

async function crm(t,{flags=mode,origin="https://127.0.0.1:25438",role="owner",photo,action:customAction,other="owner"}={}){
  const events=[],blobs=[],released=[];
  const data={members:[team(A,role),team(B,other)],photos:[firstPhoto]};
  const dom=new JSDOM(html.replace("<main>","<main "+flags+">"),{
    url:origin,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.URL.createObjectURL=()=>{const url="blob:fixture-"+blobs.length;blobs.push(url);return url;};
      w.URL.revokeObjectURL=url=>released.push(url);
      w.fetch=async (path,options)=>{
        const headers=new Headers(options.headers);
        if(path.startsWith("/crm-photo")){
          const event={path,method:options.method||"GET",headers,options,agency:headers.get("X-Agency-Id")};
          events.push(event);
          const custom=await photo?.(event,data);
          if(custom)return custom;
          if(path==="/crm-photo")return Response.json(event.agency===A?[property]:[second]);
          if(event.method==="POST")return Response.json({ok:true});
          if(path.split("/").length===4)return new Response("synthetic",{headers:{"Content-Type":"image/jpeg"}});
          return Response.json(data.photos);
        }
        const body=JSON.parse(options.body),{action}=body;
        const custom=await customAction?.(body,data);
        if(custom)return custom;
        if(action==="tenant_login")return Response.json({memberships:data.members,user_id:id(6),token:"synthetic"});
        if(action==="tenant_memberships")return data.members instanceof Response?data.members:Response.json(data.members);
        if(action==="login")return Response.json({role,telegram_id:1,token:"synthetic"});
        if(action==="properties")return Response.json([property]);
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document,el=s=>doc.querySelector(s);
  const btn=(name,node=doc)=>[...node.querySelectorAll("button")].find(x=>x.textContent===name);
  const click=(name,node)=>{const b=btn(name,node);assert.ok(b,name);assert.ok(!b.disabled&&!b.hidden,name);b.click();};
  const status=()=>el("dialog [role=status]")?.textContent||el("#message").textContent;
  const until=async fn=>{for(let n=0;n<200;n++){if(fn())return;await tick();}throw Error(status()+" "+el("#rows").textContent);};
  const change=agency=>{
    el("#agency-chooser").value=agency;
    el("#agency-chooser").dispatchEvent(new w.Event("change"));
  };
  const open=async()=>{
    click("Недвижимость");await until(()=>btn("Фотографии"));
    click("Фотографии");await until(()=>btn("Посмотреть")&&!btn("Посмотреть").disabled);
  };
  const preview=async()=>{click("Посмотреть");await until(()=>el(".property-photo-preview")?.src);};
  el("#form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await until(()=>!el("#panel").hidden&&el("#rows").textContent);
  return {el,w,data,change,click,btn,open,preview,until,status,events,blobs,released};
}

test("owner chooses an agency, uploads hidden by retrying the same JPEG, edits visibility, cover and order",async t=>{
  const writes=[],uploads=[];
  const ui=await crm(t,{photo(event,data){
    if(event.method!=="POST")return;
    if(event.headers.has("Idempotency-Key")){
      const key=event.headers.get("Idempotency-Key");
      uploads.push(key);
      if(uploads.length===1)throw Error("uncertain response");
      data.photos.push({id:key,is_cover:false,visible:false,sort_index:2});
      return Response.json({ok:true,id:key,replayed:true});
    }
    const {action,expected_position}=JSON.parse(event.options.body);
    writes.push([action,expected_position]);
    const entry=data.photos[expected_position-1];
    if(action==="show"||action==="hide")entry.visible=action==="show";
    if(action==="cover")for(const row of data.photos)row.is_cover=row===entry;
    if(action==="up"||action==="down"){data.photos.reverse();data.photos.forEach((row,i)=>row.sort_index=i+1);}
    return Response.json({ok:true});
  }});
  await ui.open();
  assert.match(ui.el("dialog").textContent,/Агентство А · Учебная квартира/);
  const input=ui.el("dialog input[type=file]");
  const file=new ui.w.File(["synthetic"],"test.jpg",{type:"image/jpeg"});
  Object.defineProperty(input,"files",{value:[file]});
  input.dispatchEvent(new ui.w.Event("change"));
  const submit=()=>ui.el("dialog form").dispatchEvent(new ui.w.Event("submit",{cancelable:true}));
  submit();submit();
  await ui.until(()=>ui.status().includes("Нет ответа сервера"));
  assert.equal(uploads.length,1);
  submit();
  const li=n=>ui.el("dialog li:nth-child("+n+")");
  await ui.until(()=>li(2)&&!input.disabled);
  assert.match(li(2).textContent,/Скрыто/);
  assert.equal(ui.btn("Сделать обложкой",li(2)).disabled,true);
  assert.match(uploads[0],/^[a-f0-9-]{36}$/);
  assert.equal(uploads[1],uploads[0]);
  for(const [name,n] of [["Показать на сайте",2],["Сделать обложкой",2],["Поднять",2],["Опустить",1],["Скрыть с сайта",2]]){
    const row=li(n);ui.click(name,row);await ui.until(()=>!row.isConnected&&!input.disabled);
  }
  assert.deepEqual(writes,[["show",2],["cover",2],["up",2],["down",1],["hide",2]]);
  for(const e of ui.events){
    assert.equal(e.agency,A);
    assert.equal(e.headers.get("Authorization"),"Bearer synthetic");
    assert.equal(e.options.mode,"same-origin");
    assert.equal(e.options.redirect,"error");
    assert.equal(e.options.cache,"no-store");
    assert.ok(e.path==="/crm-photo"||e.path==="/crm-photo/"+property.id||e.path==="/crm-photo/"+property.id+"/"+uploads[0]);
  }
});

test("agency switch releases preview URLs, aborts the old scope and never restores a late photo",async t=>{
  let previews=0,resolve;
  const ui=await crm(t,{photo({path}){
    if(path.endsWith(firstPhoto.id)&&++previews===2)return new Promise(r=>resolve=r);
  }});
  await ui.open();await ui.preview();
  const stale=ui.btn("Фотографии");
  ui.click("Посмотреть");await ui.until(()=>resolve);
  const signal=ui.events.at(-1).options.signal;
  ui.change(B);
  assert.equal(signal.aborted,true);
  assert.equal(ui.el("dialog"),null);
  assert.deepEqual(ui.released,["blob:fixture-0"]);
  resolve(new Response("synthetic",{headers:{"Content-Type":"image/jpeg"}}));
  await ui.until(()=>ui.el("#heading").textContent==="Заявки агентства");
  stale.click();await tick();
  assert.equal(ui.el("dialog"),null);
  assert.equal(ui.blobs.length,1);
  await ui.open();
  assert.match(ui.el("dialog").textContent,/Бюро Б · Учебный дом/);
  assert.doesNotMatch(ui.el("#rows").textContent,/Учебная квартира/);
  assert.equal(ui.events.at(-1).agency,B);
  assert.equal(ui.events.at(-1).path,"/crm-photo/"+second.id);
});

test("denied, removed and expired responses clear the workspace and the private preview",async t=>{
  for(const status of [403,404,401]){
    const ui=await crm(t,{photo({method}){if(method==="POST")return Response.json({error:"private diagnostics"},{status});}});
    await ui.open();await ui.preview();ui.click("Скрыть с сайта");
    await ui.until(()=>!ui.el("dialog"));
    assert.deepEqual(ui.released,ui.blobs);
    assert.equal(ui.el("#rows").textContent,"");
    assert.equal(ui.el("#login").hidden,status!==401);
    assert.match(ui.status(),/Нет доступа|недоступны|Сессия истекла/);
    assert.doesNotMatch(ui.status(),/diagnostics|сохранены/);
  }
});

test("role downgrade or failed membership check clears an open preview on focus",async t=>{
  for(const denied of [true,false]){
    const ui=await crm(t);
    await ui.open();await ui.preview();
    ui.data.members=denied?[team(A,"realtor"),team(B)]:new Response(null,{status:503});
    ui.w.dispatchEvent(new ui.w.Event("focus"));
    await ui.until(()=>!ui.el("dialog")&&ui.status()&&!ui.status().includes("Загружаю"));
    assert.equal(ui.el("#tenant-properties").hidden,denied);
    assert.deepEqual(ui.released,ui.blobs);
    assert.match(ui.status(),denied?/Права доступа изменились/:/Не удалось проверить доступ/);
    assert.doesNotMatch(ui.el("#rows").textContent,/Учебная квартира/);
  }
});

test("tenant photos are opt-in, local and owner-only; the previous owner host still uses its own path",async t=>{
  for(const options of [{flags:"data-tenant-intake"},{origin:"https://crm.test.invalid/"},{role:"realtor"}]){
    const ui=await crm(t,options);
    const button=ui.el("#tenant-properties");
    assert.ok(!button||button.hidden);button?.click();await tick();
    assert.equal(ui.events.length,0);
  }
  const ordinary=await crm(t,{flags:"data-managed-photos data-session-watch"});
  await ordinary.open();await ordinary.preview();ordinary.click("Закрыть");
  assert.deepEqual(ordinary.blobs,ordinary.released);
  assert.equal(ordinary.events[0].path,"/crm-photo/"+property.id);
  assert.ok(ordinary.events.every(e=>!e.headers.has("X-Agency-Id")));
});

test("a missing edit receipt is not a confirmed change",async t=>{
  const ui=await crm(t,{photo({method}){if(method==="POST")return Response.json({});}});
  await ui.open();ui.click("Скрыть с сайта");
  await ui.until(()=>ui.status().includes("не подтверждены"));
  assert.doesNotMatch(ui.status(),/сохранены/);
});

test("catalog publication reviews exact public fields, retries a lost receipt unchanged and reads actual visibility",async t=>{
  const writes=[];
  const flags=mode+" data-tenant-catalog-publication";
  let rev="9007199254740993",published=null,first;
  const ui=await crm(t,{flags,action(body){
    if(body.action==="tenant_catalog_publication_state"){
      assert.equal(body.agency_id,A);assert.equal(body.id,property.id);
      return Response.json({agency_id:A,id:property.id,revision:rev,published_at:published,
        title:"Квартира <script>",address:null,kind:"apartment",operation:"rent",price_rub:"50000.12",area_m2:"42.15",
        rooms:0,description:"Публичное <описание>",rent_commission_percent:60,publishable:true});
    }
    if(body.action==="tenant_catalog_set_publication"){
      writes.push(body);
      if(!first){
        first={agency_id:A,id:property.id,revision:"9007199254740994",request_id:body.request_id,published_at:"2026-12-24T00:00:00Z"};
        throw Error("Receipt lost");
      }
      return Response.json(first);
    }
  }});
  ui.w.confirm=()=>true;
  ui.click("Недвижимость");await ui.until(()=>ui.btn("Публикация"));
  ui.click("Публикация");await ui.until(()=>ui.btn("Опубликовать на сайте"));
  assert.match(ui.el("dialog").textContent,/50000,12 ₽/);
  assert.match(ui.el("dialog").textContent,/Публичное <описание>/);
  assert.equal(ui.el("dialog script"),null);
  ui.click("Опубликовать на сайте");await ui.until(()=>ui.btn("Повторить запрос публикации"));
  ui.click("Закрыть",ui.el("dialog"));ui.change(B);await ui.until(()=>ui.el("#agency-chooser").value===B);
  assert.equal(ui.el("dialog"),null);assert.equal(writes.length,1);
  ui.change(A);await ui.until(()=>ui.el("#agency-chooser").value===A);
  ui.click("Недвижимость");await ui.until(()=>ui.btn("Публикация"));
  ui.click("Публикация");await ui.until(()=>ui.btn("Повторить запрос публикации"));
  assert.equal(ui.btn("Опубликовать на сайте"),undefined);
  ui.click("Повторить запрос публикации");
  await ui.until(()=>/Подтверждение получено/.test(ui.status()));
  assert.deepEqual(writes,[writes[0],writes[0]]);
  assert.equal(writes[0].expected_revision,rev);
  assert.equal(writes[0].publish,true);
});

test("catalog publication controls stay hidden without the paired marker and for non-owners",async t=>{
  const unpaired=await crm(t);
  unpaired.click("Недвижимость");await unpaired.until(()=>unpaired.btn("Фотографии"));
  assert.equal(unpaired.btn("Публикация"),undefined);
  const realtor=await crm(t,{role:"realtor",other:"realtor",flags:mode+" data-tenant-catalog-publication"});
  assert.equal(realtor.btn("Недвижимость").hidden,true);
  assert.equal(realtor.btn("Публикация"),undefined);
});
