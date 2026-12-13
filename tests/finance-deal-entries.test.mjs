import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
const id="30000000-0000-0000-0000-000000000001";
const operation="40000000-0000-0000-0000-000000000001";
const correction="40000000-0000-0000-0000-000000000002";
const approved_at="2026-12-13T04:30:00Z";
const report={
  period_start:"2026-12-07",period_end:"2026-12-13",income_kopecks:"100001",
  expense_kopecks:"0",net_kopecks:"100001",transfer_kopecks:"0",pending_count:"0"
};
async function setup(t,{role,entries=()=>Response.json({rows:[],has_more:false})}){
  const calls=[];
  const ui=new JSDOM(html.replace("<main>","<main data-session-watch>"),{
    url:"https://crm.example.test/",runScripts:"dangerously",beforeParse(w){
      w.fetch=async (target,options)=>{
        assert.equal(target,"/crm-api");
        const body=JSON.parse(options.body);calls.push(body);
        if(body.action==="login")return Response.json({token:"fixture", role, user_id:id});
        if(body.action==="finance_report")return Response.json(report);
        if(body.action==="finance_deal_entries")return entries();
        if(body.action==="session_status")return Response.json({active:true});
        return Response.json([]);
      };
    }
  });
  t.after(()=>ui.window.close());
  const doc=ui.window.document;
  const wait=async selector=>{
    for(let i=0;i<80;i++){
      const value=typeof selector==="function"?selector():doc.querySelector(selector);
      if(value)return value;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail("CRM did not render expected state");
  };
  doc.getElementById("form").dispatchEvent(new ui.window.Event("submit",{cancelable:true}));
  await wait(()=>doc.getElementById("heading").textContent==="Заявки");
  doc.getElementById("finance").click();
  await wait(".finance-report");
  return {doc,calls,wait};
}

test("owner sees precise held ledger entries and corrections without changing total",async t=>{
  const {doc,calls,wait}=await setup(t,{role:"owner",entries:()=>Response.json({has_more:false,rows:[
    {deal_id:id,operation_id:operation,amount_kopecks:"900719925474099307",correction:false,approved_at},
    {deal_id:id,operation_id:correction,amount_kopecks:"-900719925474099307",correction:true,approved_at}
  ]})});
  await wait("#financeDealEntries li");
  const actual=[...doc.querySelectorAll("#financeDealEntries li")].map(li=>li.textContent.replace(/\s/g,""));
  assert.match(actual[0],/Поступление·9007199254740993,07₽/);
  assert.match(actual[1],/Сторно·−9007199254740993,07₽/);
  assert.match(doc.querySelector(".finance-report").textContent.replace(/\s/g,""),/1000,01₽/);
  assert.deepEqual(calls.filter(x=>x.action==="finance_deal_entries"),[{action:"finance_deal_entries",period:"week"}]);
});
test("auxiliary failure preserves totals; partner does not ask for breakdown",async t=>{
  const owner=await setup(t,{role:"owner",entries:()=>new Response(null,{status:503})});
  await owner.wait(()=>owner.doc.querySelector("#financeDealEntries")?.textContent.includes("Общие суммы отчёта не изменились."));
  assert.match(owner.doc.querySelector(".finance-report").textContent.replace(/\s/g,""),/1000,01₽/);
  const partner=await setup(t,{role:"partner"});
  assert.equal(partner.doc.querySelector("#financeDealEntries"),null);
  assert.equal(partner.calls.some(x=>x.action==="finance_deal_entries"),false);
});
