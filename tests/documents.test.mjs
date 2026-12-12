import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const recordId="31000000-0000-0000-0000-000000000001";
const documentId="31000000-0000-0000-0000-000000000002";

test("upload retry reuses the same version, quarantine hides actions, and a clean file can be downloaded",async t=>{
  const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
  const versions=[];
  const reservations=[];
  let uploads=0,opens=0,scanState="pending",accepted=false,shared=false;
  const stored={name:"synthetic.pdf",url:"https://storage.test/download",key:"public-fixture"};
  const dom=new JSDOM(html,{url:"https://crm.test.invalid/",runScripts:"dangerously",beforeParse(window){
    window.confirm=()=>true;
    window.URL.createObjectURL=()=>{opens++;return "blob:synthetic";};
    window.URL.revokeObjectURL=()=>{};
    window.HTMLAnchorElement.prototype.click=()=>{};
    window.fetch=async (url,options)=>{
      if(url==="https://storage.test/upload"){
        assert.equal(options.headers.Authorization,"Bearer synthetic-token");
        assert.equal(options.headers["Content-Type"],"application/pdf");
        uploads++;
        accepted=true;
        throw new Error("Synthetic connection loss");
      }
      if(url===stored.url){
        assert.equal(options.headers.Authorization,"Bearer synthetic-token");
        assert.equal(scanState,"clean");
        return new Response("PDF fixture");
      }
      assert.equal(url,"/crm-api");
      const request=JSON.parse(options.body);
      switch(request.action){
        case "login":return Response.json({token:"synthetic-token",role:"owner"});
        case "apps":
        case "properties":
        case "document_trash_list":return Response.json([]);
        case "clients":return Response.json([{id:recordId,full_name:"Тестовый клиент"}]);
        case "document_list":
          return Response.json(versions.length?[{
            id:documentId,title:"Тестовый документ",client_id:recordId,versions:versions.map(version=>({
              ...version,scan_state:scanState,client_shared_at:shared?"2026-12-13T00:00:00Z":null,
            })),
          }]:[]);
        case "document_reserve":
          assert.equal(request.parent.id,recordId);
          reservations.push(request.request_id);
          return Response.json({id:documentId,version:1,url:"https://storage.test/upload",key:"public-fixture"});
        case "document_confirm":
          assert.equal(request.id,documentId);
          if(!accepted)return new Response(null,{status:409});
          if(!versions.length)versions.push({version_no:1,file_name:stored.name});
          return Response.json({ok:true});
        case "document_download":
          assert.equal(scanState,"clean");
          return Response.json(stored);
        case "document_share":
          assert.equal(scanState,"clean");
          shared=request.share;
          return Response.json({ok:true});
        default:throw new Error("Unexpected action "+request.action);
      }
    };
  }});
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  function button(text){return [...doc.querySelectorAll("button")].find(node=>node.textContent===text);}
  async function until(check,description){
    for(let i=0;i<100;i++){
      if(check())return;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw new Error(description+": "+doc.getElementById("message").textContent);
  }
  function submit(form){form.dispatchEvent(new dom.window.Event("submit",{cancelable:true}));}

  submit(doc.getElementById("form"));
  await until(()=>!doc.getElementById("documents").hidden,"owner login");
  doc.getElementById("documents").click();
  await until(()=>button("Загрузить документ"),"document form");
  const form=button("Загрузить документ").closest("form");
  form.elements.namedItem("title").value="Тестовый документ";
  const file=new dom.window.File(["%PDF-1.7\nSynthetic"],stored.name,{type:"application/pdf"});
  Object.defineProperty(form.querySelector('input[type="file"]'),"files",{value:[file]});
  submit(form);
  await until(()=>doc.getElementById("message").textContent.includes("Synthetic connection loss"),"interrupted upload");
  submit(form);
  await until(()=>doc.getElementById("rows").textContent.includes("в карантине"),"quarantined version");
  assert.equal(uploads,1);
  assert.equal(reservations.length,2);
  assert.equal(reservations[0],reservations[1]);
  assert.equal(button("Скачать версию 1 · synthetic.pdf"),undefined);
  assert.equal(button("Открыть клиенту версию 1"),undefined);

  scanState="clean";
  button("Обновить результаты проверки").click();
  await until(()=>button("Скачать версию 1 · synthetic.pdf"),"clean version");
  button("Скачать версию 1 · synthetic.pdf").click();
  await until(()=>opens===1,"downloaded file");
  button("Открыть клиенту версию 1").click();
  await until(()=>button("Закрыть доступ к версии 1"),"shared file");
});
