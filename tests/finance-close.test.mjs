import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

test("owner prepares and separately confirms the selected month in CRM", async t => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const calls = [];
  const operations = [];
  let download;
  let printedReport;
  const archive = {
    period_start: "2026-11-01", period_end: "2026-11-30",
    confirmed_at: "2026-12-13T00:00:00Z",
    income_kopecks: "1000000000000001", expense_kopecks: "2000",
    net_kopecks: "999999999998001", transfer_kopecks: "0",
  };
  const ui = new JSDOM(html, {url: "https://crm.example.test/", runScripts: "dangerously", beforeParse(window) {
    window.Blob = Blob;
    window.URL.createObjectURL = blob => { download = {blob}; return "blob:finance"; };
    window.URL.revokeObjectURL = () => {};
    window.HTMLAnchorElement.prototype.click = function () { download.fileName = this.download; };
    window.print = () => {
      printedReport = window.document.querySelector(".finance-report-print-target")?.textContent;
      window.dispatchEvent(new window.Event("afterprint"));
    };
    window.fetch = async (target, options) => {
      assert.equal(target, "/crm-api");
      const payload = JSON.parse(options.body);
      if (payload.action === "login") return Response.json({token: "fixture-token", role: "owner"});
      if (payload.action === "finance_report") return Response.json({
        period_start: "2026-12-07", period_end: "2026-12-13",
        income_kopecks: "10001", expense_kopecks: "2000", net_kopecks: "8001",
        transfer_kopecks: "0", pending_count: "0",
      });
      if (payload.action === "finance_submit") {
        operations.push(payload);
        if (operations.length === 1) throw new window.TypeError("fixture connection interrupted");
        return Response.json({id: "saved"});
      }
      if (payload.action === "finance_list" && operations.length === 2) return new Response(null, {status: 503});
      if (payload.action === "finance_list") return Response.json([
        {id: "original", kind: "income", amount_kopecks: 999999999999, decision: "approved"},
        {id: "reversal", kind: "income", amount_kopecks: 999999999999, decision: "approved", reversal_of: "original"},
      ]);
      if (payload.action === "finance_closed_months") return Response.json([archive]);
      if (payload.action === "finance_month_close") {
        calls.push([payload.month, payload.confirm]);
        return Response.json({confirmed_at: payload.confirm ? "2026-12-13T00:00:00Z" : null});
      }
      return Response.json([]);
    };
  }});
  t.after(() => ui.window.close());
  const doc = ui.window.document;
  const until = async check => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(doc.getElementById("message").textContent);
  };
  doc.getElementById("form").dispatchEvent(new ui.window.Event("submit", {cancelable: true}));
  await until(() => doc.getElementById("heading").textContent === "Заявки");
  doc.getElementById("finance").click();
  const section = () => [...doc.querySelectorAll("section")].find(node => node.querySelector("h2")?.textContent === "Закрытие месяца");
  await until(section);
  const rows = [...doc.querySelectorAll("#rows > article")];
  const amounts = rows.map(row => row.querySelector("p").textContent.replace(/\s/g, ""));
  assert.match(amounts[0], /9999999999,99₽/);
  assert.match(amounts[1], /−9999999999,99₽/);
  const input = section().querySelector("input");
  const [prepare, confirm] = section().querySelectorAll("button");
  const notice = section().querySelector("[role=status]");
  const select = value => {
    input.value = value;
    input.dispatchEvent(new ui.window.Event("input"));
  };
  select("2026-10");
  assert.equal(confirm.disabled, true);
  prepare.click();
  await until(() => !confirm.disabled);
  select("2026-11");
  assert.equal(confirm.disabled, true);
  confirm.click();
  prepare.click();
  await until(() => !confirm.disabled);
  confirm.click();
  await until(() => notice.textContent === "Месяц закрыт. Итоги сохранены.");
  assert.equal(confirm.disabled, true);
  assert.deepEqual(calls, [["2026-10-01", false], ["2026-11-01", false], ["2026-11-01", true]]);

  const button = name => [...doc.querySelectorAll("button")].find(node => node.textContent === name);
  button("Загрузить историю").click();
  const report = () => [...doc.querySelectorAll(".finance-report")].find(
    node => node.querySelector("h2")?.textContent === "Итоги закрытого месяца");
  await until(report);
  const reportButton = name => [...report().querySelectorAll("button")].find(node => node.textContent === name);
  reportButton("Скачать для Excel").click();
  assert.equal(download.fileName, "finance-2026-11-01_2026-11-30.xml");
  const xml = new ui.window.DOMParser().parseFromString(await download.blob.text(), "application/xml");
  assert.equal(xml.querySelector("parsererror"), null);
  const cells = [...xml.getElementsByTagNameNS("*", "Data")];
  const exported = label => cells[cells.findIndex(cell => cell.textContent === label) + 1];
  assert.equal(exported("Доходы").textContent, "10000000000000.01");
  assert.equal(exported("Доходы").getAttribute("ss:Type"), "String");
  assert.equal(exported("Расходы").textContent, "20.00");
  assert.equal(exported("Доходы минус расходы").textContent, "9999999999980.01");
  assert.equal(exported("Переводы").textContent, "0.00");
  reportButton("Печать / PDF").click();
  assert.match(printedReport, /01\.11\.2026 — 30\.11\.2026/);
  assert.equal(doc.body.classList.contains("printing-finance"), false);

  const operationForm = doc.querySelector("#rows > form");
  const amount = operationForm.elements.amount;
  const submitOperation = () => operationForm.dispatchEvent(new ui.window.Event("submit", {cancelable: true}));
  operationForm.elements.description.value = "Проверка повтора";
  amount.value = "123,456";
  submitOperation();
  assert.equal(operations.length, 0);
  assert.match(doc.getElementById("message").textContent, /Укажите сумму/);
  amount.value = "123,45";
  submitOperation();
  assert.ok([...operationForm.elements].every(field => field.disabled));
  await until(() => operations.length === 1 && !operationForm.querySelector("button").disabled);
  assert.ok([...operationForm.elements].every(field => !field.disabled));
  assert.match(doc.getElementById("message").textContent, /повторите отправку без изменения данных/);
  amount.value = "123.45";
  submitOperation();
  await until(() => operations.length === 2 && !operationForm.querySelector("button").disabled);
  assert.match(doc.getElementById("message").textContent, /Операция записана. Не удалось обновить журнал/);
  assert.equal(amount.value, "");
  assert.equal(operationForm.elements.description.value, "");
  assert.equal(operations[0].amount_kopecks, 12345);
  assert.match(operations[0].request_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(operations, [operations[0], operations[0]]);
});
