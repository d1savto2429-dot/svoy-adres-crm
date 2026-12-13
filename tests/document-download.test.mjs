import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {JSDOM} from "jsdom";

test("CRM document downloads reject redirects and distinguish temporary failures", async t => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const file = {version_no: 1, file_name: "Договор.pdf", scan_state: "clean"};
  const url = "https://storage.example.test/file";
  let status = 403;
  const ui = new JSDOM(html, {url: "https://crm.example.test/", runScripts: "dangerously", beforeParse(window) {
    window.fetch = async (target, options) => {
      if (target === url) {
        assert.equal(options.redirect, "error");
        assert.equal(options.cache, "no-store");
        assert.equal(options.headers.Authorization, "Bearer fixture-token");
        if (status === 0) throw new TypeError("private network diagnostic");
        return new Response(null, {status});
      }
      const {action} = JSON.parse(options.body);
      if (action === "login") return Response.json({token: "fixture-token", role: "owner"});
      if (action === "document_list") return Response.json([{id: "document", title: "Договор", versions: [file]}]);
      if (action === "document_download") return Response.json({url, key: "fixture", name: file.file_name});
      return Response.json([]);
    };
  }});
  t.after(() => ui.window.close());
  const doc = ui.window.document;
  const button = () => [...doc.querySelectorAll("button")].find(node => node.textContent.startsWith("Скачать версию"));
  const until = async check => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(doc.getElementById("message").textContent);
  };
  doc.getElementById("form").dispatchEvent(new ui.window.Event("submit", {cancelable: true}));
  await until(() => !doc.getElementById("documents").hidden);
  doc.getElementById("documents").click();
  await until(button);
  for (const [result, message] of [
    [403, "Файл недоступен."],
    [503, "Не удалось скачать файл. Попробуйте позже."],
    [0, "Не удалось скачать файл. Попробуйте позже."],
  ]) {
    status = result;
    doc.getElementById("message").textContent = "";
    button().click();
    await until(() => !button().disabled && doc.getElementById("message").textContent);
    assert.equal(doc.getElementById("message").textContent, message);
  }
});
