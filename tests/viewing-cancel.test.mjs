import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="32000000-0000-0000-0000-000000000001";
const task="32000000-0000-0000-0000-000000000002";

async function open(t,{role="owner",telegram_id=111,cancel,after}){
  let confirmed=false,reads=0;
  const calls=[];
  const item={id,assigned_telegram_id:111,status:"В работе",service:"Покупка",details:"Учебная заявка",
    clients:{full_name:"Учебный клиент",phone:""},property:{title:"Учебный объект"},
    upcoming_viewing:{id:task,due_at:"2030-10-25T10:10:00Z",location:"Учебная встреча",client_visible:true}};
  const ui=new JSDOM(html,{url:"https://crm.test.invalid/",runScripts:"dangerously",beforeParse(window){
    window.confirm=message=>{assert.match(message,/17:10/);return confirmed;};
    window.fetch=async (url,options)=>{
      assert.equal(url,"/crm-api");
      const request=JSON.parse(options.body);
      if(request.action==="login")return Response.json({token:"synthetic",role,telegram_id});
      if(request.action==="apps")return ++reads===1?Response.json([item]):after(item);
      if(request.action==="cancel_property_viewing"){
        calls.push(request);
        return cancel(calls.length);
      }
      throw Error("Unexpected action "+request.action);
    };
  }});
  t.after(()=>ui.window.close());
  const doc=ui.window.document;
  const button=text=>[...doc.querySelectorAll("button")].find(node=>node.textContent===text);
  const rows=()=>doc.getElementById("rows").textContent;
  async function until(check){
    for(let i=0;i<100;i++){
      if(check())return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    throw Error(rows()+" "+doc.getElementById("message").textContent);
  }
  doc.getElementById("form").dispatchEvent(new ui.window.Event("submit",{cancelable:true}));
  await until(()=>rows().includes("Учебный объект"));
  return {calls,allow:()=>{confirmed=true;},button,rows,until};
}

test("viewing cancellation requires confirmation; a lost response retries the same task only",async t=>{
  const ui=await open(t,{role:"partner",cancel:attempt=>{
    if(attempt===1)throw Error("lost response");
    return Response.json({ok:true,id:task});
  },after:item=>Response.json([{...item,upcoming_viewing:null}])});
  const button=ui.button("Отменить показ");
  assert.match(ui.rows(),/Учебная встреча/);
  assert.equal(ui.button("Назначить показ"),undefined);
  button.click();
  assert.equal(ui.calls.length,0);
  ui.allow();
  button.click();button.click();
  await ui.until(()=>ui.rows().includes("Отмена не подтверждена"));
  assert.equal(ui.calls.length,1);
  assert.equal(ui.button("Назначить показ"),undefined);
  button.click();
  await ui.until(()=>ui.button("Назначить показ"));
  assert.deepEqual(ui.calls,Array(2).fill({action:"cancel_property_viewing",id,task_id:task}));
});

test("non-assignee sees neither cancel nor schedule controls",async t=>{
  const ui=await open(t,{role:"partner",telegram_id:222});
  assert.equal(ui.button("Отменить показ"),undefined);
  assert.equal(ui.button("Назначить показ"),undefined);
  assert.doesNotMatch(ui.rows(),/Учебная встреча/);
});

test("a confirmed cancellation survives a failed refresh without enabling another submission",async t=>{
  const ui=await open(t,{cancel:()=>Response.json({ok:true,id:task}),after:()=>{throw Error("offline");}});
  ui.allow();
  const button=ui.button("Отменить показ");
  button.click();
  await ui.until(()=>ui.rows().includes("Показ отменён. Обновите список"));
  assert.equal(button.disabled,true);
  assert.equal(ui.button("Назначить показ"),undefined);
});
