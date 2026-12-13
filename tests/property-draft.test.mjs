import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="52000000-0000-0000-0000-000000000001";
const property="52000000-0000-0000-0000-000000000002";
const create="Создать черновик объекта",save="Сохранить черновик",retry="Повторить запрос";
const draft={id:property,replayed:false};
const error=status=>Response.json({error:"Sensitive server diagnostics"},{status});
const request={id,status:"Новая",service:"Продажа недвижимости",source:"website",
  clients:{full_name:"Закрытое имя",phone:"+79000000000"},details:"Закрытые детали",property:null};
const scenario={kind:"house",title:"Учебный дом",address:"Учебный район"};
async function crm(t,{role="owner",app={},response=()=>draft,refresh,marker=" data-session-watch",
  url="https://crm.test.invalid/"}={}){
  const calls=[];
  let reads=0;
  const item={...request,...app};
  const ui=new JSDOM(html.replace("<main>","<main"+marker+">"),{url,runScripts:"dangerously",beforeParse(w){
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
    w.fetch=async (target,options)=>{
      const body=JSON.parse(options.body);
      if(body.action==="login")return Response.json({token:"example",role,telegram_id:111});
      if(body.action==="apps"){
        if(++reads===1)return Response.json([item]);
        return refresh?refresh():Response.json([{...item,property:{title:scenario.title},property_linked:true}]);
      }
      if(body.action==="session_status")return Response.json({active:true});
      calls.push(body);
      const result=await response(body);
      return result instanceof Response?result:Response.json(result);
    };
  }});
  t.after(()=>ui.window.close());
  const doc=ui.window.document;
  const button=text=>[...doc.querySelectorAll("button")].find(node=>node.textContent===text);
  const click=text=>{const b=button(text);assert.ok(b,text);b.click();};
  const form=()=>doc.querySelector("#propertyDraftForm");
  const status=()=>doc.querySelector("dialog [role=status]")?.textContent||doc.getElementById("message").textContent;
  const fill=(fields=scenario)=>{for(const [key,val] of Object.entries(fields))form().elements.namedItem(key).value=val;};
  async function until(fn){
    for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}
    throw Error(status()+" "+doc.querySelector("#rows").textContent);
  }
  doc.getElementById("form").dispatchEvent(new ui.window.Event("submit",{cancelable:true}));
  await until(()=>doc.querySelector("#rows").textContent.includes(item.service));
  return {doc,calls,click,button,form,status,fill,until,reads:()=>reads};
}

test("seller draft uses explicit public fields only and refreshes the linked application",async t=>{
  const ui=await crm(t);
  ui.click(create);
  assert.match(ui.form().textContent,/не появится на сайте/);
  assert.doesNotMatch(ui.form().textContent,/Закрытое имя|Закрытые детали|79000000000/);
  for(const key of ["title","address","kind"])assert.equal(ui.form().elements.namedItem(key).value,"");
  ui.fill({...scenario,title:"  "+scenario.title+" "});
  const submit=ui.button(save);
  submit.click();submit.click();
  await ui.until(()=>ui.status().includes("Публикации нет"));
  assert.equal(ui.calls.length,1);
  const [{request_id,...fields}]=ui.calls;
  assert.match(request_id,/^[0-9a-f-]{36}$/);
  assert.deepEqual(fields,{action:"application_property_draft",id,...scenario});
  assert.equal(ui.reads(),2);
  assert.match(ui.doc.getElementById("rows").textContent,/Объект: Учебный дом/);
  assert.equal(ui.button(create),undefined);
});

test("landlord can retry an uncertain write after closing the dialog without changing the request",async t=>{
  let attempt=0;
  const ui=await crm(t,{app:{service:"Сдать недвижимость",status:"В работе"},
    response:()=>{if(!attempt++)throw Error("lost");return {...draft,replayed:true};}});
  ui.click(create);ui.fill({...scenario,address:""});ui.click(save);
  await ui.until(()=>ui.button(retry));
  ui.click("Закрыть");ui.click(create);
  assert.equal(ui.form().elements.namedItem("kind").disabled,true);
  ui.click(retry);
  await ui.until(()=>ui.status().includes("Публикации нет"));
  assert.equal(ui.calls.length,2);
  assert.equal(ui.calls[0].address,"");
  assert.deepEqual(ui.calls[0],ui.calls[1]);
  assert.equal(ui.button(create),undefined);
});

test("no control for another service, existing or hidden listing, closed request, partner or legacy host",async t=>{
  for(const entry of [{app:{service:"Снять недвижимость"}},{app:{service:"Покупка недвижимости"}},
    {app:{property:{title:"Скрытый объект"}}},{app:{property_linked:true}},{app:{property_id:property}},
    {app:{status:"Завершена"}},{app:{status:"Отменена"}},{role:"partner"},{marker:""},
    {url:"https://d1savto2429-dot.github.io/svoy-adres-crm/"}]){
    const ui=await crm(t,entry);
    assert.equal(ui.button(create),undefined);
    assert.deepEqual(ui.calls,[]);
  }
});

test("conflict or withdrawn permission never offers to publish or repeat; validation permits corrections",async t=>{
  for(const code of [403,409]){
    const ui=await crm(t,{response:()=>error(code)});
    ui.click(create);ui.fill();ui.click(save);
    await ui.until(()=>ui.button(save)?.hidden);
    assert.doesNotMatch(ui.status(),/Sensitive|сохранён/);
    assert.equal(ui.button(retry),undefined);
    assert.equal(ui.button("Опубликовать на сайте"),undefined);
    assert.equal(ui.calls.length,1);
  }
  let n=0;
  const ui=await crm(t,{response:()=>n++?draft:error(422)});
  ui.click(create);ui.fill();ui.click(save);
  await ui.until(()=>ui.status().includes("Проверьте название"));
  ui.fill({address:"Другой район"});ui.click(save);
  await ui.until(()=>ui.status().includes("Публикации нет"));
  assert.notEqual(ui.calls[0].request_id,ui.calls[1].request_id);
});

test("no success on an invalid receipt and no repeated write after a confirmed save with failed refresh",async t=>{
  let n=0;
  const ui=await crm(t,{response:()=>n++?draft:{id:"invalid"},refresh:()=>error(503)});
  ui.click(create);ui.fill();ui.click(save);
  await ui.until(()=>ui.button(retry));
  assert.doesNotMatch(ui.status(),/сохранён/);
  ui.click(retry);
  await ui.until(()=>ui.status().includes("обновить заявки не удалось"));
  assert.deepEqual(ui.calls[0],ui.calls[1]);
  assert.equal(ui.button(create).disabled,true);
  assert.equal(ui.form(),null);
});

test("late draft response does not restore a signed-out session or a private form",async t=>{
  let release;
  const ui=await crm(t,{response:()=>new Promise(resolve=>{release=resolve;})});
  ui.click(create);ui.fill();ui.click(save);
  await ui.until(()=>release);
  ui.click("Выйти");release(draft);
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(ui.doc.querySelector("#panel").hidden,true);
  assert.equal(ui.form(),null);
  assert.equal(ui.reads(),1);
  assert.equal(ui.doc.querySelector("#rows").textContent,"");
  assert.doesNotMatch(ui.status(),/сохранён/);
});
