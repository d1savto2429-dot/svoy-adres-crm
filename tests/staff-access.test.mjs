import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const owner="32000000-0000-0000-0000-000000000001";
const partner="32000000-0000-0000-0000-000000000002";

test("owner enrolls a confirmed partner and can disable or restore access",async t=>{
  const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
  const directory=[{staff_id:owner,email:"owner@example.test",role:"owner",active:true,telegram_linked:true}];
  const history=[];
  const ui=new JSDOM(html,{url:"https://crm.test.invalid/",runScripts:"dangerously",beforeParse(window){
    window.confirm=()=>true;
    window.fetch=async (url,options)=>{
      assert.equal(url,"/crm-api");
      const request=JSON.parse(options.body);
      if(request.action==="login")return Response.json({token:"synthetic-token",role:"owner"});
      if(request.action==="apps")return Response.json([]);
      if(request.action==="staff_directory")return Response.json(directory);
      if(request.action==="staff_history")return Response.json(history);
      const record=(action)=>history.unshift({staff_id:partner,action,created_at:"2026-12-13T00:00:00Z"});
      if(request.action==="staff_enroll"){
        assert.equal(request.email,"partner@example.test");
        directory.push({staff_id:partner,email:request.email,role:"partner",active:true,telegram_linked:false});
        record("enrolled");
        return Response.json({ok:true});
      }
      if(request.action==="staff_active"){
        assert.equal(request.id,partner);
        directory[1].active=request.active;
        record(request.active?"enabled":"disabled");
        return Response.json({ok:true});
      }
      throw Error("Unexpected action "+request.action);
    };
  }});
  t.after(()=>ui.window.close());
  const doc=ui.window.document;
  function button(text){return [...doc.querySelectorAll("button")].find(node=>node.textContent===text);}
  function submit(form){form.dispatchEvent(new ui.window.Event("submit",{cancelable:true}));}
  async function until(check,description){
    for(let i=0;i<100;i++){
      if(check())return;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw Error(description+": "+doc.getElementById("message").textContent);
  }

  submit(doc.getElementById("form"));
  await until(()=>!doc.getElementById("staff").hidden,"owner sign-in");
  doc.getElementById("staff").click();
  await until(()=>button("Подключить партнёра"),"staff directory");
  assert.equal(button("Отключить доступ"),undefined);
  const form=button("Подключить партнёра").closest("form");
  form.querySelector("input").value="partner@example.test";
  submit(form);
  await until(()=>button("Отключить доступ"),"enrolled partner");
  button("Отключить доступ").click();
  await until(()=>button("Включить доступ"),"disabled partner");
  button("Включить доступ").click();
  await until(()=>history.length===3&&button("Отключить доступ"),"enabled partner");
  assert.deepEqual(history.map(item=>item.action),["enabled","disabled","enrolled"]);
});
