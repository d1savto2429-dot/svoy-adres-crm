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

test("isolated finance shows exact large total and discards a delayed report after agency switch",async t=>{
  const other="30000000-0000-0000-0000-000000000002";
  const member=(agency_id,role="owner")=>({agency_id,role,agencies:{name:agency_id===id?"Агентство А":"Бюро Б"}});
  const calls=[];let release,held=false,members=[member(id),member(other)];
  const gate=new Promise(r=>release=r);
  const dom=new JSDOM(html.replace("<main>","<main data-tenant-intake data-tenant-deal-read data-tenant-finance-read>"),{
    url:"http://127.0.0.1:25453",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.fetch=async(_target,options)=>{
        const body=JSON.parse(options.body);calls.push(body);
        if(body.action==="tenant_login")return Response.json({token:"fixture",user_id:operation,memberships:members});
        if(body.action==="tenant_memberships")return Response.json(members);
        if(body.action==="tenant_finance_read"){
          if(held&&body.agency_id===id)await gate;
          const total=body.agency_id===id?"900719925474099307":"77";
          return Response.json({agency_id:body.agency_id,from:body.from,to_exclusive:body.to_exclusive,
            income_kopecks:total,expense_kopecks:"0",net_kopecks:total,transfer_kopecks:"0",pending_count:"0",
            rows:[{id:operation,kind:"income",signed_kopecks:"1",description:body.agency_id===id?"Agency A fixture":"Agency B fixture",decision:"approved",event_at:approved_at}],has_more:false,next_cursor:null});
        }
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document;
  const button=caption=>[...doc.querySelectorAll("button")].find(b=>b.textContent===caption&&!b.hidden);
  const wait=async fn=>{for(let n=0;n<100;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail("Missing finance state");};
  doc.getElementById("form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await wait(()=>button("Финансы"));
  button("Финансы").click();
  await wait(()=>doc.querySelector("#tenant-finance-results")?.textContent.includes("9 007 199 254 740 993,07 ₽"));
  assert.equal(calls.filter(x=>x.action==="tenant_finance_read").every(x=>x.agency_id===id),true);
  held=true;button("Показать период").click();
  await wait(()=>calls.filter(x=>x.action==="tenant_finance_read").length>=2);
  const chooser=doc.getElementById("agency-chooser");chooser.value=other;chooser.dispatchEvent(new w.Event("change"));
  release();await wait(()=>doc.getElementById("heading").textContent==="Заявки агентства");
  button("Финансы").click();
  await wait(()=>doc.querySelector("#tenant-finance-results")?.textContent.includes("0,77 ₽"));
  assert.equal(doc.querySelector("#tenant-finance-results").textContent.includes("Agency A fixture"),false);
  assert.equal(doc.querySelector("#tenant-finance-results").textContent.includes("Agency B fixture"),true);
  members=[member(id)];
  w.dispatchEvent(new w.Event("focus"));
  await wait(()=>doc.getElementById("heading").textContent==="Заявки агентства");
  assert.equal(doc.querySelector("#tenant-finance-results"),null);
  assert.equal(doc.getElementById("agency-chooser").value,id);
});

test("scoped accounting form retries exact cents and UUID, hides controls in read-only mode",async t=>{
  for(const write of [false,true]){
    const calls=[];let attempt=0;
    const membership={agency_id:id,role:"owner",agencies:{name:"Агентство А"}};
    const dom=new JSDOM(html.replace("<main>","<main data-tenant-intake data-tenant-deal-read data-tenant-finance-read"+(write?" data-tenant-finance-write":"")+">"),{
      url:"http://127.0.0.1:25454",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
        w.confirm=()=>true;
        w.fetch=async(_target,options)=>{
          const body=JSON.parse(options.body);calls.push(body);
          if(body.action==="tenant_login")return Response.json({token:"fixture",user_id:operation,memberships:[membership]});
          if(body.action==="tenant_memberships")return Response.json([membership]);
          if(body.action==="tenant_finance_read")return Response.json({agency_id:id,from:body.from,to_exclusive:body.to_exclusive,
            income_kopecks:"0",expense_kopecks:"0",net_kopecks:"0",transfer_kopecks:"0",pending_count:"0",rows:[],has_more:false,next_cursor:null});
          if(body.action==="tenant_finance_submit"){
            if(++attempt===1)throw Error("lost response");
            return Response.json({agency_id:id,id:operation});
          }
          return Response.json([]);
        };
      }
    });
    t.after(()=>dom.window.close());
    const w=dom.window,doc=w.document;
    const button=caption=>[...doc.querySelectorAll("button")].find(b=>b.textContent===caption&&!b.hidden);
    const wait=async fn=>{for(let i=0;i<160;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail("Missing accounting form state");};
    doc.getElementById("form").dispatchEvent(new w.Event("submit",{cancelable:true}));
    await wait(()=>button("Финансы"));button("Финансы").click();
    await wait(()=>doc.querySelector("#tenant-finance-results")?.textContent.includes("Итого"));
    if(!write){assert.equal(button("Записать операцию"),undefined);continue;}
    const amount=doc.querySelector('[aria-label="Сумма, ₽"]'),description=doc.querySelector('[aria-label="Описание операции"]');
    assert.ok(amount&&description);amount.value="9999999999,99";description.value=" synthetic expense ";
    const form=doc.querySelector("#tenant-finance-commands form");form.dispatchEvent(new w.Event("submit",{cancelable:true}));form.dispatchEvent(new w.Event("submit",{cancelable:true}));
    await wait(()=>button("Повторить операцию")&&!button("Повторить операцию").disabled);
    assert.equal(button("Записать операцию"),undefined);assert.equal(attempt,1);
    button("Повторить операцию").click();await wait(()=>button("Записать операцию")&&attempt===2);
    const sent=calls.filter(x=>x.action==="tenant_finance_submit");assert.deepEqual(sent[0],sent[1]);
    assert.equal(sent[0].amount_kopecks,"999999999999");assert.equal(sent[0].description,"synthetic expense");
    assert.match(sent[0].request_id,/^[a-f0-9-]{36}$/);
  }
});

test("partner workspace uses only own finance endpoints, without owner totals or actions",async t=>{
  const membership={agency_id:id,role:"partner",agencies:{name:"Агентство А"}};
  const calls=[];let sent=false;
  const dom=new JSDOM(html.replace("<main>","<main data-tenant-intake data-tenant-deal-read data-tenant-finance-read data-tenant-finance-write data-tenant-partner-finance>"),{
    url:"http://127.0.0.1:25455",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.confirm=()=>true;
      w.fetch=async(_target,options)=>{
        const body=JSON.parse(options.body);calls.push(body);
        if(body.action==="tenant_partner_login")return Response.json({token:"fixture",user_id:operation,memberships:[membership]});
        if(body.action==="tenant_partner_memberships")return Response.json([membership]);
        if(body.action==="tenant_partner_finance_read")return Response.json({agency_id:id,from:body.from,to_exclusive:body.to_exclusive,
          rows:sent?[{id:operation,kind:"expense",signed_kopecks:"789",amount_kopecks:"789",description:"my fixture",decision:null,event_at:approved_at,reversal_of:null}]:[],has_more:false,next_cursor:null});
        if(body.action==="tenant_partner_finance_submit"){sent=true;return Response.json({agency_id:id,id:operation});}
        assert.fail("Unexpected partner action "+body.action);
      };
    }
  });
  t.after(()=>dom.window.close());const w=dom.window,doc=w.document;
  const button=caption=>[...doc.querySelectorAll("button")].find(b=>b.textContent===caption&&!b.hidden);
  const wait=async fn=>{for(let i=0;i<160;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail("Missing partner state");};
  doc.getElementById("form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await wait(()=>button("Отправить на подтверждение"));
  assert.equal(doc.getElementById("heading").textContent,"Мои финансовые операции");
  assert.equal(doc.querySelector('[aria-label="Итоги периода"]'),null);
  assert.equal(button("Заявки"),undefined);assert.equal(button("Клиенты"),undefined);
  doc.querySelector('[aria-label="Вид операции"]').value="expense";
  doc.querySelector('[aria-label="Сумма, ₽"]').value="7,89";
  doc.querySelector('[aria-label="Описание операции"]').value="my fixture";
  doc.querySelector("#tenant-finance-commands form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await wait(()=>doc.querySelector("#tenant-finance-results")?.textContent.includes("my fixture"));
  assert.equal(button("Подтвердить"),undefined);assert.equal(button("Сторно"),undefined);
  assert.equal(calls.find(x=>x.action==="tenant_partner_finance_submit").amount_kopecks,"789");
});

test("owner month archive has two independent actions and retries unchanged confirmation",async t=>{
  const membership={agency_id:id,role:"owner",agencies:{name:"Агентство А"}},month="2026-02-01";
  const prepared={agency_id:id,month_start:month,requested_at:approved_at,confirmed_at:null,income_kopecks:null,expense_kopecks:null,net_kopecks:null,transfer_kopecks:null};
  const closed={...prepared,confirmed_at:approved_at,income_kopecks:"10000000000000001",expense_kopecks:"1",net_kopecks:"10000000000000000",transfer_kopecks:"0"};
  const calls=[];let row=null,lose=true;
  const dom=new JSDOM(html.replace("<main>","<main data-tenant-intake data-tenant-deal-read data-tenant-finance-read data-tenant-finance-write data-tenant-finance-month-close>"),{
    url:"http://127.0.0.1:25456",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.confirm=()=>true;
      w.fetch=async(_url,options)=>{
        const b=JSON.parse(options.body);calls.push(b);
        if(b.action==="tenant_login")return Response.json({token:"fixture",user_id:operation,memberships:[membership]});
        if(b.action==="tenant_memberships")return Response.json([membership]);
        if(b.action==="tenant_finance_read")return Response.json({agency_id:id,from:b.from,to_exclusive:b.to_exclusive,income_kopecks:"0",expense_kopecks:"0",net_kopecks:"0",transfer_kopecks:"0",pending_count:"0",rows:[],has_more:false,next_cursor:null});
        if(b.action==="tenant_finance_month_archive")return Response.json({agency_id:id,rows:row?[row]:[],has_more:false,next_cursor:null});
        if(b.action==="tenant_finance_month_close"){
          assert.equal(b.month,month);row=b.confirm?closed:prepared;
          if(b.confirm&&lose){lose=false;throw Error("lost response");}
          return Response.json(row);
        }
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());const w=dom.window,doc=w.document;
  const button=caption=>[...doc.querySelectorAll("button")].find(b=>b.textContent===caption&&!b.hidden);
  const wait=async fn=>{for(let i=0;i<160;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail("Missing archive state");};
  doc.getElementById("form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await wait(()=>button("Финансы"));button("Финансы").click();await wait(()=>button("Подготовить месяц"));
  assert.equal(button("Подтвердить закрытие"),undefined);
  doc.querySelector("#tenant-finance-archive input").value=month.slice(0,7);
  doc.querySelector("#tenant-finance-archive form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await wait(()=>button("Подтвердить закрытие"));
  assert.equal(calls.filter(b=>b.action==="tenant_finance_month_close").length,1);
  button("Подтвердить закрытие").click();
  await wait(()=>button("Повторить операцию")&&!button("Повторить операцию").disabled);
  button("Повторить операцию").click();
  await wait(()=>doc.querySelector("#tenant-finance-archive")?.textContent.includes("100 000 000 000 000,01 ₽")&&!button("Повторить операцию"));
  const sent=calls.filter(b=>b.action==="tenant_finance_month_close");
  assert.deepEqual(sent[1],sent[2]);assert.equal(sent[0].confirm,false);assert.equal(sent[1].confirm,true);
});

test("owner expense plan form keeps exact plan/actual and retries only payment command",async t=>{
  const membership={agency_id:id,role:"owner",agencies:{name:"Агентство А"}};
  const calls=[];let row=null,lose=true;
  const dom=new JSDOM(html.replace("<main>","<main data-tenant-intake data-tenant-tasks data-tenant-deal-read data-tenant-finance-read data-tenant-finance-write data-tenant-finance-month-close data-tenant-finance-plans>"),{
    url:"http://127.0.0.1:25457",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
      w.confirm=()=>true;
      w.fetch=async(_url,options)=>{
        const b=JSON.parse(options.body);calls.push(b);
        if(b.action==="tenant_login")return Response.json({token:"fixture",user_id:operation,memberships:[membership]});
        if(b.action==="tenant_memberships")return Response.json([membership]);
        if(b.action==="tenant_finance_read")return Response.json({agency_id:id,from:b.from,to_exclusive:b.to_exclusive,income_kopecks:"0",expense_kopecks:"0",net_kopecks:"0",transfer_kopecks:"0",pending_count:"0",rows:[],has_more:false,next_cursor:null});
        if(b.action==="tenant_finance_month_archive")return Response.json({agency_id:id,rows:[],has_more:false,next_cursor:null});
        if(b.action==="tenant_finance_plans")return Response.json({agency_id:id,rows:row?[row]:[],has_more:false,next_cursor:null});
        if(b.action==="tenant_finance_plan_expense"){
          row={agency_id:id,id:operation,title:b.title,amount_kopecks:b.amount_kopecks,due_at:b.due_at,reminder_minutes:b.reminder_minutes,created_at:approved_at,task_id:operation,paid_operation_id:null,paid_amount_kopecks:null,paid_at:null};
          return Response.json(row);
        }
        if(b.action==="tenant_finance_pay_plan"){
          row={...row,paid_operation_id:operation,paid_amount_kopecks:b.amount_kopecks,paid_at:approved_at};
          if(lose){lose=false;throw Error("lost receipt");}return Response.json(row);
        }
        return Response.json([]);
      };
    }
  });
  t.after(()=>dom.window.close());const w=dom.window,doc=w.document;
  const button=caption=>[...doc.querySelectorAll("button")].find(b=>b.textContent===caption&&!b.hidden);
  const wait=async fn=>{for(let n=0;n<200;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail("Missing expense plan state");};
  doc.getElementById("form").dispatchEvent(new w.Event("submit",{cancelable:true}));await wait(()=>button("Финансы"));button("Финансы").click();
  await wait(()=>button("Создать план расхода"));
  doc.querySelector('[aria-label="Название расхода"]').value="office rent";
  doc.querySelector('[aria-label="Плановая сумма, ₽"]').value="9999999999,99";
  doc.querySelector('[aria-label="Срок расхода по Новосибирску"]').value="2099-01-01T12:30";
  doc.querySelector('[aria-label="Напоминание о расходе"]').value="60";
  doc.querySelector("#tenant-finance-plans form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await wait(()=>button("Подтвердить расход"));
  assert.equal(calls.find(b=>b.action==="tenant_finance_plan_expense").amount_kopecks,"999999999999");
  assert.equal(calls.find(b=>b.action==="tenant_finance_plan_expense").due_at,"2099-01-01T12:30:00+07:00");
  doc.querySelector('[aria-label="Фактическая сумма, ₽"]').value="123,45";
  doc.querySelector("#tenant-finance-plans article form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await wait(()=>button("Повторить операцию")&&!button("Повторить операцию").disabled);
  button("Повторить операцию").click();
  await wait(()=>doc.querySelector("#tenant-finance-plans")?.textContent.includes("Учтено: 123,45 ₽")&&!button("Повторить операцию"));
  const pay=calls.filter(b=>b.action==="tenant_finance_pay_plan");assert.equal(pay.length,2);assert.deepEqual(pay[0],pay[1]);assert.equal(pay[0].amount_kopecks,"12345");
});

test("owner profit form keeps exact rounding and retries the same immutable command; partner sees only own shares",async t=>{
  const partner="30000000-0000-0000-0000-000000000003",month="2026-04-01",net="9007199254740993";
  const personal={month_start:month,basis_points:5000,amount_kopecks:"4503599627370496"};
  const posted={agency_id:id,month_start:month,owner_id:operation,created_at:approved_at,allocations:{[partner]:5000},
    net_kopecks:net,shares:[{staff_id:operation,basis_points:5000,amount_kopecks:"4503599627370497"},
      {staff_id:partner,basis_points:5000,amount_kopecks:personal.amount_kopecks}]};
  const page=(rows=[])=>({agency_id:id,rows,has_more:false,next_cursor:null});
  const run=async(role)=>{
    const calls=[];let allocated=false;
    const owner=role==="owner";
    const attrs=owner?" data-tenant-tasks data-tenant-finance-month-close data-tenant-finance-plans data-tenant-finance-shares":
      " data-tenant-partner-finance data-tenant-partner-finance-shares";
    const dom=new JSDOM(html.replace("<main>","<main data-tenant-intake data-tenant-deal-read data-tenant-finance-read data-tenant-finance-write"+attrs+">"),{
      url:"http://127.0.0.1:25458",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
        w.confirm=()=>true;
        w.fetch=async(_,options)=>{
          const b=JSON.parse(options.body);calls.push(b);
          if(["tenant_login","tenant_partner_login","tenant_memberships","tenant_partner_memberships"].includes(b.action))
            return Response.json({token:"fixture",user_id:owner?operation:partner,memberships:[{agency_id:id,role,agencies:{name:"Синтетическое агентство"}}]});
          if(["tenant_finance_read","tenant_partner_finance_read"].includes(b.action))
            return Response.json({...page(),from:b.from,to_exclusive:b.to_exclusive,pending_count:"0",income_kopecks:"0",
              expense_kopecks:"0",net_kopecks:"0",transfer_kopecks:"0"});
          if(b.action==="tenant_finance_month_archive")
            return Response.json(page([{agency_id:id,month_start:month,requested_at:approved_at,confirmed_at:approved_at,
              income_kopecks:net,expense_kopecks:"0",net_kopecks:net,transfer_kopecks:"0"}]));
          if(b.action==="tenant_finance_plans")return Response.json(page());
          if(b.action==="tenant_finance_share_partners")return Response.json(page([{staff_id:partner,label:"Партнёр А"}]));
          if(b.action==="tenant_finance_share_history")return Response.json(page(allocated?[posted]:[]));
          if(b.action==="tenant_partner_finance_own_share_history")return Response.json(page([personal]));
          if(b.action==="tenant_finance_allocate_profit"){
            if(!allocated){allocated=true;throw Error("Lost response");}
            return Response.json(posted);
          }
          return Response.json([]);
        };
      }
    });
    t.after(()=>dom.window.close());const w=dom.window,d=w.document;
    const button=caption=>[...d.querySelectorAll("button")].find(b=>b.textContent===caption&&!b.hidden);
    const wait=async fn=>{for(let n=0;n<200;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail("Missing profit UI state");};
    d.getElementById("form").dispatchEvent(new w.Event("submit",{cancelable:true}));
    if(owner){await wait(()=>button("Финансы"));button("Финансы").click();}
    const panel=()=>d.getElementById("tenant-finance-shares");
    await wait(()=>panel()?.textContent.includes(owner?"Распределение прибыли":"Мои доли прибыли"));
    return {d,w,button,wait,panel,calls};
  };
  const a=await run("owner");
  await a.wait(()=>a.panel().querySelector('[aria-label="Партнёр А · доля, %"]'));
  const monthInput=a.panel().querySelector('[aria-label="Закрытый месяц"]'),quota=a.panel().querySelector('[aria-label="Партнёр А · доля, %"]');
  monthInput.value=month;monthInput.dispatchEvent(new a.w.Event("change"));quota.value="100,01";quota.dispatchEvent(new a.w.Event("input"));
  assert.equal(a.button("Подтвердить распределение").disabled,true);
  quota.value="50";quota.dispatchEvent(new a.w.Event("input"));
  assert.ok(a.panel().textContent.includes("Владельцу: 50,00 % · 45 035 996 273 704,97 ₽"));
  a.panel().querySelector("form").dispatchEvent(new a.w.Event("submit",{cancelable:true}));
  await a.wait(()=>a.button("Повторить операцию")&&!a.button("Повторить операцию").disabled);
  a.button("Повторить операцию").click();
  await a.wait(()=>a.panel()?.textContent.includes("Партнёр А: 50,00 % · 45 035 996 273 704,96 ₽")&&!a.button("Повторить операцию"));
  const writes=a.calls.filter(x=>x.action==="tenant_finance_allocate_profit");
  assert.equal(writes.length,2);assert.deepEqual(writes[0],writes[1]);assert.deepEqual(writes[0].shares,{[partner]:5000});
  assert.equal([...a.panel().querySelectorAll('[aria-label="Закрытый месяц"] option')].some(o=>o.value===month),false);
  const b=await run("partner");
  assert.ok(b.panel().textContent.includes("50,00 % · 45 035 996 273 704,96 ₽"));
  for(const x of ["Чистая прибыль","45 035 996 273 704,97","Подтвердить распределение"])assert.ok(!b.panel().textContent.includes(x));
  assert.equal(b.panel().querySelector("form"),null);
  assert.ok(!b.calls.some(x=>["tenant_finance_share_history","tenant_finance_share_partners","tenant_finance_allocate_profit"].includes(x.action)));
});

test("owner payout UI confirms exact decimal strings, retries unchanged and rejects a mismatched receipt; partner can only read own balance",async t=>{
  const partner="30000000-0000-0000-0000-000000000033",entry="30000000-0000-0000-0000-000000000044",
    wrong="30000000-0000-0000-0000-000000000055",accrued="9007199254740993",payout="12345";
  const historic={operation_id:"30000000-0000-0000-0000-000000000066",kind:"advance",amount_kopecks:"77",
    created_at:"2026-12-24T11:00:00Z",reversed_at:"2025-12-20T10:00:00Z",reversal_operation_id:"30000000-0000-0000-0000-000000000077"};

  const history={operation_id:entry,kind:"advance",amount_kopecks:payout,created_at:approved_at,reversed_at:null,reversal_operation_id:null};
  const page=(rows=[])=>({agency_id:id,rows,has_more:false,next_cursor:null});
  const run=async(role)=>{
    const calls=[],confirmations=[];let posted=role==="partner",attempts=0;
    const owner=role==="owner";
    const attrs=owner?" data-tenant-tasks data-tenant-finance-month-close data-tenant-finance-plans data-tenant-finance-shares data-tenant-finance-payouts":
      " data-tenant-partner-finance data-tenant-partner-finance-shares data-tenant-partner-finance-payouts";
    const dom=new JSDOM(html.replace("<main>","<main data-tenant-intake data-tenant-deal-read data-tenant-finance-read data-tenant-finance-write"+attrs+">"),{
      url:"http://127.0.0.1:25460",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
        w.confirm=msg=>{confirmations.push(msg);return true;};
        w.fetch=async(_,options)=>{
          const b=JSON.parse(options.body);calls.push(b);
          if(["tenant_login","tenant_partner_login","tenant_memberships","tenant_partner_memberships"].includes(b.action))
            return Response.json({token:"fixture",user_id:owner?operation:partner,memberships:[{agency_id:id,role,agencies:{name:"Синтетическое агентство"}}]});
          if(["tenant_finance_read","tenant_partner_finance_read"].includes(b.action))
            return Response.json({...page(),from:b.from,to_exclusive:b.to_exclusive,pending_count:"0",income_kopecks:"0",
              expense_kopecks:"0",net_kopecks:"0",transfer_kopecks:"0"});
          if(["tenant_finance_month_archive","tenant_finance_plans","tenant_finance_share_history","tenant_partner_finance_own_share_history"].includes(b.action))return Response.json(page());
          if(b.action==="tenant_finance_share_partners")return Response.json(page([{staff_id:partner,label:"Партнёр А"}]));
          if(["tenant_finance_payout_history","tenant_partner_finance_own_payout_history"].includes(b.action)){
            const staff=owner?b.staff_id:partner,has=staff===partner&&posted;
            return Response.json({...page(staff===partner?[historic,...(has?[history]:[])]:[]),staff_id:staff,
              balance:{accrued_kopecks:accrued,paid_kopecks:"0",advance_kopecks:has?payout:"0",
                available_kopecks:(BigInt(accrued)-(has?BigInt(payout):0n)).toString()}});
          }
          if(b.action==="tenant_finance_post_payout"){
            attempts++;posted=true;
            return Response.json({agency_id:id,id:entry,request_id:attempts===1?wrong:b.request_id});
          }
          return Response.json([]);
        };
      }
    });
    t.after(()=>dom.window.close());const w=dom.window,d=w.document;
    const button=caption=>[...d.querySelectorAll("button")].find(b=>b.textContent===caption&&!b.hidden);
    const wait=async fn=>{for(let n=0;n<200;n++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail("Missing payout UI state");};
    d.getElementById("form").dispatchEvent(new w.Event("submit",{cancelable:true}));
    if(owner){await wait(()=>button("Финансы"));button("Финансы").click();}
    const panel=()=>d.getElementById("tenant-finance-payouts");
    await wait(()=>panel()?.textContent.includes("Баланс начислений"));
    return {d,w,button,wait,panel,calls,confirmations};
  };
  const a=await run("owner");
  await a.wait(()=>a.panel().querySelector('[aria-label="Получатель выплаты"]').options.length===2);
  const choice=a.panel().querySelector('[aria-label="Получатель выплаты"]');
  choice.value=partner;choice.dispatchEvent(new a.w.Event("change"));
  await a.wait(()=>a.panel().querySelector('[aria-label="Сумма выплаты, ₽"]'));
  const amount=a.panel().querySelector('[aria-label="Сумма выплаты, ₽"]');
  const kind=a.panel().querySelector('[aria-label="Тип записи выплаты"]');
  amount.value="123,45";kind.value="advance";
  a.panel().querySelector("form").dispatchEvent(new a.w.Event("submit",{cancelable:true}));
  await a.wait(()=>a.button("Повторить операцию")&&!a.button("Повторить операцию").disabled);
  assert.doesNotMatch(a.d.getElementById("panel").textContent,/Запись выплаты сохранена/);
  a.button("Повторить операцию").click();
  await a.wait(()=>a.d.getElementById("panel").textContent.includes("Запись выплаты сохранена"));
  const writes=a.calls.filter(b=>b.action==="tenant_finance_post_payout");
  assert.equal(writes.length,2);assert.deepEqual(writes[0],writes[1]);
  assert.equal(writes[0].staff_id,partner);assert.equal(writes[0].amount_kopecks,payout);assert.equal(writes[0].kind,"advance");
  assert.equal(a.confirmations.length,1);assert.match(a.confirmations[0],/не банковский платёж/);
  const b=await run("partner");
  assert.ok(b.panel().textContent.includes("Учтено авансов: 123,45 ₽"));
  assert.ok(b.panel().textContent.includes("Аванс · Сторнировано0,77 ₽"));
  assert.equal(b.panel().querySelector("select,form"),null);
  assert.equal(b.button("Сторнировать запись о выплате"),undefined);
  assert.ok(b.calls.filter(x=>x.action==="tenant_partner_finance_own_payout_history").every(x=>!Object.hasOwn(x,"staff_id")));
  assert.ok(!b.calls.some(x=>["tenant_finance_payout_history","tenant_finance_post_payout","tenant_finance_reverse_payout"].includes(x.action)));
});
