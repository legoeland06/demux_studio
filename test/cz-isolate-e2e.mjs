import { spawn } from "node:child_process";
import fs from "node:fs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=9335", "--user-data-dir=/tmp/chrome-cz-e2e", "--window-size=1500,1300", "about:blank"], { stdio: "ignore" });
try {
  await sleep(1600);
  const targets = await fetch("http://127.0.0.1:9335/json").then((r) => r.json());
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") errors.push((m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description) || m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push("console: " + m.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 200));
  };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Runtime.enable"); await send("Page.enable");
  await send("Page.navigate", { url: "http://127.0.0.1:4000/" });
  await sleep(3500);
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error("eval: " + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  // 1. Ouvre la modale Load
  console.log("load button:", await ev("(() => { const b = Array.from(document.querySelectorAll('button')).find(b => (b.title||'').startsWith('Charger une grille')); if (b) b.click(); return !!b; })()"));
  await sleep(900);
  console.log("click project:", await ev("(() => { const els = Array.from(document.querySelectorAll('div')).filter(d => d.textContent.trim() === '_demucs_e2e_'); if (!els.length) return false; els[els.length-1].click(); return true; })()"));
  await sleep(2200);
  console.log("lane found:", await ev("!!document.querySelector('[data-testid=\"lane-name-a-aud-e2e-1\"]')"));
  // 2. Sélectionne la piste audio (clic sur son en-tête)
  await ev("document.querySelector('[data-testid=\"lane-name-a-aud-e2e-1\"]').click()");
  await sleep(400);
  console.log("isolate btn disabled:", await ev("document.querySelector('[data-testid=\"isolate-audio-btn\"]').disabled"));
  await ev("document.querySelector('[data-testid=\"isolate-audio-btn\"]').click()");
  await sleep(900);
  console.log("modal open:", await ev("!!document.querySelector('[data-testid=\"isolate-audio-modal\"]')"));
  console.log("modal head:", await ev("(document.querySelector('[data-testid=\"isolate-audio-modal\"]')||{}).innerText?.split('\\n').slice(0,4).join(' | ')"));
  await ev("document.querySelector('[data-testid=\"isolate-launch\"]').click()");
  let done = false; let lastText = "";
  for (let i = 0; i < 150; i++) {
    await sleep(1000);
    const st = await ev("(() => { const m = document.querySelector('[data-testid=\"isolate-audio-modal\"]'); if (!m) return { gone: true }; const e = m.querySelector('[data-testid=\"isolate-error\"]'); const p = m.querySelector('[data-testid=\"isolate-progress\"]'); return { gone: false, error: e ? e.textContent : null, progress: p ? p.textContent : null }; })()");
    if (st.gone) { done = true; console.log("modal closed after", i + 1, "s"); break; }
    if (st.error) { console.log("ERROR:", st.error); break; }
    if (st.progress && st.progress !== lastText) { lastText = st.progress; if (i % 3 === 0 || st.progress.includes("%")) console.log("progress:", st.progress); }
  }
  console.log("done:", done);
  await sleep(500);
  console.log("audio lanes:", await ev("JSON.stringify(Array.from(document.querySelectorAll('[data-testid^=\"lane-name-a-\"]')).map(e => e.innerText.replace(/\\s+/g,' ').slice(0,110)))"));
  console.log("audio status:", await ev("JSON.stringify(Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && /piste\\(s\\) isolée|Isoler|isolée/.test(e.textContent||'')).map(e=>e.textContent.trim()).slice(0,3))"));
  console.log("js errors:", errors.length, errors.slice(0, 5).join(" || "));
  const shot = await send("Page.captureScreenshot", { format: "png" });
  if (shot.result && shot.result.data) { fs.writeFileSync("/tmp/cz-e2e-final.png", Buffer.from(shot.result.data, "base64")); console.log("screenshot ok"); }
  ws.close();
} finally { chrome.kill("SIGTERM"); }
