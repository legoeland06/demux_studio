import { spawn } from "node:child_process";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=9336", "--user-data-dir=/tmp/chrome-dm-e2e", "--window-size=1400,1600", "about:blank"], { stdio: "ignore" });
try {
  await sleep(1600);
  const targets = await fetch("http://127.0.0.1:9336/json").then((r) => r.json());
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") errors.push((m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description) || m.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Runtime.enable"); await send("Page.enable");
  await send("Page.navigate", { url: "http://127.0.0.1:4050/" });
  await sleep(2800);
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error("eval: " + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  // Trouver la carte _inject_ui_test et cliquer son bouton Injecter
  console.log("click inject:", await ev("(() => { const cards = Array.from(document.querySelectorAll('.track')); const c = cards.find(x => x.innerText.includes('_inject_ui_test')); if (!c) return 'no card'; const b = c.querySelector('[data-inject]'); if (!b) return 'no btn'; b.click(); return true; })()"));
  await sleep(900);
  console.log("modal open:", await ev("!document.querySelector('#injectModal').hidden"));
  console.log("projects:", await ev("Array.from(document.querySelectorAll('#injectProject option')).map(o=>o.value).slice(0,6).join(', ')"));
  // Choisir le projet test
  await ev("(() => { const s = document.querySelector('#injectProject'); s.value = '_demucs_inject_ui_'; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()");
  await sleep(900);
  console.log("tracks options:", await ev("Array.from(document.querySelectorAll('#injectTrack option')).map(o=>o.textContent).join(' | ')"));
  console.log("newTrackName:", await ev("document.querySelector('#injectNewName').value"));
  await ev("document.querySelector('#injectGo').click()");
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const hidden = await ev("document.querySelector('#injectModal').hidden");
    if (hidden) { console.log("modal closed after", (i + 1) * 0.5, "s"); break; }
    const st = await ev("document.querySelector('#injectStatus').textContent");
    if (i % 4 === 0) console.log("status:", st);
  }
  console.log("toasts:", await ev("Array.from(document.querySelectorAll('.toast')).map(t=>t.textContent).join(' | ')"));
  console.log("errors:", errors.length, errors.slice(0,3).join(' | '));
  ws.close();
} finally { chrome.kill("SIGTERM"); }
