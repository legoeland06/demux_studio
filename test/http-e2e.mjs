import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = "http://127.0.0.1:4050";

async function main() {
  // 1. MCP Streamable HTTP
  const transport = new StreamableHTTPClientTransport(new URL(BASE + "/mcp"));
  const client = new Client({ name: "demucs-e2e", version: "0.1.0" });
  await client.connect(transport);
  const list = await client.listTools();
  console.log("MCP tools:", list.tools.length, list.tools.map((t) => t.name).join(", "));
  const st = await client.callTool({ name: "demucs_status", arguments: {} });
  const stText = st.content[0].text;
  console.log("MCP demucs_status ok:", stText.includes('"python"'));
  const lo = await client.callTool({ name: "demucs_list_outputs", arguments: {} });
  const loObj = JSON.parse(lo.content[0].text);
  console.log("MCP list_outputs count:", loObj.count);
  const file = loObj.models[0].tracks[0].stems[0].file;

  // 2. API HTTP
  const q = encodeURIComponent(file);
  const wf = await fetch(BASE + "/api/waveform?path=" + q);
  console.log("waveform:", wf.status, wf.headers.get("content-type"), (await wf.arrayBuffer()).byteLength, "bytes");

  const rng = await fetch(BASE + "/api/file?path=" + q, { headers: { Range: "bytes=0-1023" } });
  console.log("audio range:", rng.status, rng.headers.get("content-range"), (await rng.arrayBuffer()).byteLength, "bytes");

  const probe = await fetch(BASE + "/api/probe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file }) });
  const pj = await probe.json();
  console.log("probe:", pj.durationSec, pj.format, pj.sampleRate, pj.channels);

  const ana = await fetch(BASE + "/api/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: [file] }) });
  const aj = await ana.json();
  console.log("analyze:", aj.results[0].meanVolumeDb, aj.results[0].maxVolumeDb);

  await transport.close();
}
main().catch((e) => { console.error("ECHEC:", e); process.exit(1); });
