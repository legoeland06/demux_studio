import { spawn } from "node:child_process";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=9333", "--user-data-dir=/tmp/chrome-demucs-test", "about:blank"], { stdio: "ignore" });
try {
  await sleep(1600);
  const targets = await fetch("http://127.0.0.1:9333/json").then((r) => r.json());
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text + " " + (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || ""));
  };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: "http://127.0.0.1:4050/" });
  await sleep(2500);
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : r;
  };
  console.log("title:", await ev("document.title"));
  console.log("engine:", await ev("document.querySelector('#engineBadge').textContent.trim()"));
  console.log("library tracks:", await ev("document.querySelectorAll('.track').length"));
  console.log("stems:", await ev("document.querySelectorAll('.stem').length"));
  console.log("waves loaded:", await ev("Array.from(document.querySelectorAll('.wave')).filter(i => i.complete && i.naturalWidth > 0).length"));
  console.log("stemField hidden initially:", await ev("document.querySelector('#stemField').hidden"));
  await ev("document.querySelector('#modeSeg button[data-mode=two]').click()");
  await sleep(200);
  console.log("stemField after 2-pistes:", await ev("document.querySelector('#stemField').hidden"), "visible:", await ev("document.querySelector('#stemField').offsetParent !== null"));
  await ev("document.querySelector('#formatChips button[data-fmt=mp3]').click()");
  console.log("fmt active:", await ev("document.querySelector('#formatChips .active').dataset.fmt"));
  console.log("model options:", await ev("document.querySelector('#model').options.length"));
  console.log("tools listed:", await ev("document.querySelectorAll('.tool').length"));
  console.log("js errors:", errors.length, errors.join(" | "));
  await ev("document.querySelector('#modeSeg button[data-mode=full]').click()");
  await sleep(200);
  ws.close();
} finally {
  chrome.kill("SIGTERM");
}
