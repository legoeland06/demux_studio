/**
 * Demucs Studio — service web (port 4050).
 *  - UI statique : public/
 *  - API JSON : /api/*
 *  - MCP Streamable HTTP : /mcp (mêmes 13 outils que le serveur stdio)
 *
 * Bind volontairement sur 127.0.0.1 uniquement.
 */
import http from "node:http";
import { promises as fs, createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { buildServer } from "./server.js";
import * as T from "./tools.js";

const execFileP = promisify(execFile);

const PORT = Number(process.env.DEMUCS_WEB_PORT ?? 4050);
const HOST = process.env.DEMUCS_WEB_HOST ?? "127.0.0.1";
const HOME = os.homedir();
const UPLOAD_DIR = path.join(HOME, "DemucsUploads");
const WAVE_DIR = path.join(os.tmpdir(), "demucs_waveforms");
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const CHORDZIC_URL = (process.env.CHORDZIC_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
};

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

async function readBody(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    total += b.length;
    if (total > maxBytes) throw new Error("Corps de requête trop volumineux");
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const b = await readBody(req);
  if (!b.length) return {};
  return JSON.parse(b.toString("utf8"));
}

async function chordzicJson(pathname: string, init?: RequestInit): Promise<any> {
  const r = await fetch(CHORDZIC_URL + pathname, init);
  const txt = await r.text();
  let data: any = null;
  try { data = txt ? JSON.parse(txt) : null; } catch {}
  if (!r.ok) throw new Error("chordZIC " + r.status + " : " + (data?.error || txt.slice(0, 200)));
  return data;
}

/** Injecte un stem Demucs dans une piste audio d'un projet chordZIC sauvegardé. */
async function injectIntoChordzic(body: any) {
  if (!body || !body.stemPath) throw new Error("Champ 'stemPath' requis");
  if (!body.project) throw new Error("Champ 'project' requis");
  const src = T.expandPath(String(body.stemPath));
  if (!isAllowedFile(src)) throw new Error("Chemin non autorisé");
  await fs.access(src);

  let wavPath = src;
  let tmpWav: string | null = null;
  if (path.extname(src).toLowerCase() !== ".wav") {
    tmpWav = path.join(os.tmpdir(), "demucs-inject-" + Date.now() + ".wav");
    await execFileP("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", tmpWav], { timeout: 300000 });
    wavPath = tmpWav;
  }
  try {
    const probe = await T.probeAudio(wavPath);
    const project = String(body.project);
    const doc = await chordzicJson("/grilles/" + encodeURIComponent(project));
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("Projet chordZIC illisible");

    const base = path.basename(src).replace(/\.[^.]+$/, "");
    const hint = base.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40) || "demucs";
    const bytes = await fs.readFile(wavPath);
    const up = await chordzicJson("/audio-upload", {
      method: "POST",
      headers: { "x-filename": hint, "content-type": "audio/wav" },
      body: bytes,
    });
    const audioName = up && up.name ? String(up.name) : null;
    if (!audioName) throw new Error("Réponse chordZIC inattendue (audio-upload)");

    const positionBeat = Number.isFinite(Number(body.positionBeat)) ? Math.max(0, Number(body.positionBeat)) : 0;
    if (!Array.isArray(doc.audioTracks)) doc.audioTracks = [];
    const tracks = doc.audioTracks as any[];
    const mkId = () => "aud-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const clip = { id: mkId(), file: audioName, startBeat: positionBeat, srcStartSec: 0, srcEndSec: Math.max(0.05, probe.durationSec) };
    let trackName = "";
    let createdTrack = false;
    let trackId = "";
    if (body.trackId) {
      const t = tracks.find((x: any) => x && x.id === body.trackId);
      if (!t) throw new Error("Piste chordZIC introuvable : " + body.trackId);
      if (!Array.isArray(t.clips)) t.clips = [];
      t.clips.push(clip);
      trackName = String(t.name ?? "");
      trackId = String(t.id);
    } else {
      trackId = mkId();
      trackName = String(body.newTrackName || "").trim() || ("Audio " + (tracks.length + 1));
      tracks.push({ id: trackId, name: trackName, volume: 100, mute: false, clips: [clip] });
      createdTrack = true;
    }
    const takes = new Set(Array.isArray(doc.audioTakes) ? doc.audioTakes.map(String) : []);
    takes.add(audioName);
    doc.audioTakes = [...takes];
    doc.name = project;
    doc.savedAt = new Date().toISOString();
    await chordzicJson("/save", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(doc),
    });
    // Si ce projet est la session courante de chordZIC, publier une révision (bandeau « Session disponible », pas d'écrasement silencieux).
    try {
      const sess = await chordzicJson("/session");
      if (sess && !sess.empty && sess.name === project) {
        await chordzicJson("/session/open", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: project }),
        });
      }
    } catch {}
    return { ok: true, project, trackId, trackName, createdTrack, file: audioName, durationSec: probe.durationSec, positionBeat };
  } finally {
    if (tmpWav) { try { await fs.unlink(tmpWav); } catch {} }
  }
}

function allowedRoots(): string[] {
  return [path.resolve(T.OUT_ROOT), path.resolve(UPLOAD_DIR), path.resolve(HOME, "demucs_out"), "/tmp/demucs_out"];
}

function isAllowedFile(p: string): boolean {
  const r = path.resolve(p);
  return allowedRoots().some((root) => r === root || r.startsWith(root + path.sep));
}

function safeFileName(name: string): string {
  return path.basename(name).replace(/[^\w.\-() \u00C0-\u024F]+/g, "_").slice(0, 180) || "audio.wav";
}

const activeJobs = new Set<string>();

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, urlPath: string) {
  const clean = urlPath === "/" ? "/index.html" : urlPath;
  const file = path.resolve(PUBLIC_DIR, "." + clean);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) return sendJson(res, 403, { error: "Interdit" });
  try {
    const st = await fs.stat(file);
    if (!st.isFile()) throw new Error("not file");
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "content-length": st.size,
      "cache-control": ext === ".html" ? "no-cache" : "public, max-age=300",
    });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Introuvable");
  }
}

async function serveAudio(req: http.IncomingMessage, res: http.ServerResponse, filePath: string) {
  if (!isAllowedFile(filePath)) return sendJson(res, 403, { error: "Chemin non autorisé" });
  let st;
  try { st = await fs.stat(filePath); } catch { return sendJson(res, 404, { error: "Fichier introuvable" }); }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext] ?? "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) return sendJson(res, 416, { error: "Range invalide" });
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) {
      res.writeHead(416, { "content-range": `bytes */${st.size}` });
      return res.end();
    }
    res.writeHead(206, {
      "content-type": mime,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${st.size}`,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "content-type": mime,
    "content-length": st.size,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  });
  createReadStream(filePath).pipe(res);
}

async function serveWaveform(res: http.ServerResponse, filePath: string) {
  if (!isAllowedFile(filePath)) return sendJson(res, 403, { error: "Chemin non autorisé" });
  let st;
  try { st = await fs.stat(filePath); } catch { return sendJson(res, 404, { error: "Fichier introuvable" }); }
  const key = crypto.createHash("sha1").update(filePath + ":" + st.mtimeMs + ":" + st.size).digest("hex");
  const png = path.join(WAVE_DIR, key + ".png");
  try {
    await fs.access(png);
  } catch {
    await fs.mkdir(WAVE_DIR, { recursive: true });
    const tmp = png + "." + process.pid + ".tmp.png";
    await execFileP("ffmpeg", [
      "-y", "-loglevel", "error", "-i", filePath,
      "-filter_complex", "aformat=channel_layouts=mono,showwavespic=s=1000x96:colors=#22d3ee",
      "-frames:v", "1", tmp,
    ], { timeout: 60000 });
    await fs.rename(tmp, png);
  }
  const b = await fs.readFile(png);
  res.writeHead(200, { "content-type": "image/png", "content-length": b.length, "cache-control": "public, max-age=86400" });
  res.end(b);
}

// ---------- MCP Streamable HTTP ----------
const mcpTransports = new Map<string, StreamableHTTPServerTransport>();

async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse) {
  if (req.method === "POST") {
    let body: unknown;
    try {
      body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString("utf8") || "{}");
    } catch {
      return sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null });
    }
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    let transport = sessionId ? mcpTransports.get(sessionId) : undefined;
    if (!transport) {
      if (!sessionId && isInitializeRequest(body)) {
        const t = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (id) => { mcpTransports.set(id, t); },
        });
        t.onclose = () => { if (t.sessionId) mcpTransports.delete(t.sessionId); };
        const server = buildServer();
        await server.connect(t);
        transport = t;
      } else {
        return sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32000, message: "Session MCP absente ou invalide" }, id: null });
      }
    }
    await transport.handleRequest(req, res, body);
    return;
  }
  if (req.method === "GET" || req.method === "DELETE") {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const transport = sessionId ? mcpTransports.get(sessionId) : undefined;
    if (!transport) return sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32000, message: "Session MCP absente ou invalide" }, id: null });
    await transport.handleRequest(req, res);
    return;
  }
  res.writeHead(405, { allow: "GET, POST, DELETE" });
  res.end();
}

// ---------- Router ----------
async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const p = url.pathname;

  // CORS local (chordZIC sur :4000 appelle l'API Demucs directement depuis le navigateur).
  const origin = req.headers.origin;
  if (origin && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, range");
    res.setHeader("Access-Control-Expose-Headers", "content-range, content-length, accept-ranges");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (p === "/mcp") return handleMcp(req, res);

  if (req.method === "GET" && p === "/health") {
    return sendJson(res, 200, {
      status: "ok", service: "demucs-web", port: PORT, uptimeSec: Math.round(process.uptime()),
      mcp: `http://${HOST}:${PORT}/mcp`, outputRoot: T.OUT_ROOT, uploadDir: UPLOAD_DIR,
    });
  }

  if (p.startsWith("/api/")) {
    try {
      if (req.method === "GET" && p === "/api/status") return sendJson(res, 200, await T.envStatus());
      if (req.method === "GET" && p === "/api/models") return sendJson(res, 200, await T.listModels());
      if (req.method === "GET" && p === "/api/jobs") return sendJson(res, 200, { jobs: T.listJobs() });
      if (req.method === "GET" && p.startsWith("/api/jobs/")) {
        const id = decodeURIComponent(p.slice("/api/jobs/".length));
        const j = T.jobStatus(id);
        return j ? sendJson(res, 200, T.jobSummary(j)) : sendJson(res, 404, { error: "Job inconnu" });
      }
      if (req.method === "POST" && /^\/api\/jobs\/[^/]+\/cancel$/.test(p)) {
        const id = decodeURIComponent(p.split("/")[3]);
        return sendJson(res, 200, { ok: T.cancelJob(id), jobId: id });
      }
      if (req.method === "GET" && p === "/api/outputs") return sendJson(res, 200, await T.listOutputs());
      if (req.method === "GET" && p === "/api/file") {
        const f = url.searchParams.get("path") ?? "";
        return serveAudio(req, res, T.expandPath(f));
      }
      if (req.method === "GET" && p === "/api/waveform") {
        const f = url.searchParams.get("path") ?? "";
        return serveWaveform(res, T.expandPath(f));
      }
      if (req.method === "POST" && p === "/api/probe") {
        const body = await readJson(req);
        if (!body.file) return sendJson(res, 400, { error: "Champ 'file' requis" });
        const info = await T.probeAudio(T.expandPath(String(body.file)));
        return sendJson(res, 200, info);
      }
      if (req.method === "POST" && p === "/api/analyze") {
        const body = await readJson(req);
        const files = Array.isArray(body.files) ? body.files.map(String) : [];
        if (!files.length) return sendJson(res, 400, { error: "Champ 'files' requis" });
        return sendJson(res, 200, await T.analyzeAudio(files));
      }
      if (req.method === "POST" && p === "/api/separate") {
        const b = await readJson(req);
        if (!b.input) return sendJson(res, 400, { error: "Champ 'input' requis" });
        const opts: T.SeparateOpts = {
          input: String(b.input),
          model: b.model ? String(b.model) : undefined,
          device: b.device ? String(b.device) : undefined,
          twoStems: b.twoStems ? String(b.twoStems) : undefined,
          shifts: b.shifts !== undefined && b.shifts !== "" ? Number(b.shifts) : undefined,
          overlap: b.overlap !== undefined && b.overlap !== "" ? Number(b.overlap) : undefined,
          segment: b.segment !== undefined && b.segment !== "" ? Number(b.segment) : undefined,
          jobs: b.jobs !== undefined && b.jobs !== "" ? Number(b.jobs) : undefined,
          mp3: Boolean(b.mp3), mp3Bitrate: b.mp3Bitrate ? Number(b.mp3Bitrate) : undefined,
          flac: Boolean(b.flac), int24: Boolean(b.int24), float32: Boolean(b.float32),
          clipMode: b.clipMode ? String(b.clipMode) : undefined,
          filename: b.filename ? String(b.filename) : undefined,
          async: true,
        };
        const r = await T.separate(opts);
        const jobId = (r as any).jobId as string | undefined;
        if (jobId) activeJobs.add(jobId);
        return sendJson(res, 200, r);
      }
      if (req.method === "POST" && p === "/api/upload") {
        const rawName = url.searchParams.get("name") ?? "audio.wav";
        const name = safeFileName(rawName);
        await fs.mkdir(UPLOAD_DIR, { recursive: true });
        const dest = path.join(UPLOAD_DIR, `${Date.now()}-${name}`);
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const c of req) {
          const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
          total += b.length;
          if (total > 1024 * 1024 * 1024) return sendJson(res, 413, { error: "Fichier trop volumineux (max 1 Go)" });
          chunks.push(b);
        }
        if (!total) return sendJson(res, 400, { error: "Corps vide" });
        await fs.writeFile(dest, Buffer.concat(chunks));
        let probe = null;
        try { probe = await T.probeAudio(dest); } catch {}
        return sendJson(res, 200, { file: dest, name, sizeBytes: total, probe });
      }
      if (req.method === "POST" && p === "/api/convert") {
        const b = await readJson(req);
        if (!b.input) return sendJson(res, 400, { error: "Champ 'input' requis" });
        const format = String(b.format ?? "mp3").toLowerCase();
        if (!["mp3", "flac", "wav"].includes(format)) return sendJson(res, 400, { error: "Format non supporté (mp3, flac, wav)" });
        const inP = T.expandPath(String(b.input));
        if (!isAllowedFile(inP)) return sendJson(res, 403, { error: "Chemin non autorisé" });
        const outP = inP.replace(/\.[^.]+$/, "") + "." + format;
        const r = await T.convert(inP, outP, { format, bitrate: b.bitrate ? String(b.bitrate) : undefined });
        return sendJson(res, 200, r);
      }
      if (req.method === "POST" && p === "/api/mix") {
        const b = await readJson(req);
        if (!Array.isArray(b.files) || !b.output) return sendJson(res, 400, { error: "'files' et 'output' requis" });
        const ins = b.files.map((f: string) => T.expandPath(String(f)));
        if (!ins.every(isAllowedFile)) return sendJson(res, 403, { error: "Chemin non autorisé" });
        const outP = T.expandPath(String(b.output));
        if (!isAllowedFile(outP)) return sendJson(res, 403, { error: "Chemin non autorisé" });
        return sendJson(res, 200, await T.mixStems(b.files, b.output, b.gainDb !== undefined ? Number(b.gainDb) : undefined));
      }
      if (req.method === "GET" && p === "/api/chordzic/projects") {
        const list = await chordzicJson("/grilles");
        return sendJson(res, 200, { projects: list });
      }
      if (req.method === "GET" && p === "/api/chordzic/project") {
        const name = url.searchParams.get("name") ?? "";
        if (!name) return sendJson(res, 400, { error: "Paramètre 'name' requis" });
        const doc = await chordzicJson("/grilles/" + encodeURIComponent(name));
        const audioTracks = (Array.isArray(doc.audioTracks) ? doc.audioTracks : []).map((t: any) => {
          const clips = Array.isArray(t.clips) ? t.clips : [];
          const dur = clips.reduce((s: number, c: any) => s + Math.max(0, (Number(c.srcEndSec) || 0) - (Number(c.srcStartSec) || 0)), 0);
          const first = clips.find((c: any) => c && c.file);
          return { id: String(t.id ?? ""), name: String(t.name ?? ""), mute: !!t.mute, clips: clips.length, durationSec: dur, firstFile: first ? String(first.file) : null };
        });
        return sendJson(res, 200, {
          name, tempo: Number(doc.tempo) || 120, sig: doc.sig ?? "4/4",
          savedAt: doc.savedAt ?? null, audioTracks,
        });
      }
      if (req.method === "POST" && p === "/api/chordzic/inject") {
        const b = await readJson(req);
        return sendJson(res, 200, await injectIntoChordzic(b));
      }
      if (req.method === "POST" && p === "/api/clean") {
        const b = await readJson(req);
        if (!b.dir) return sendJson(res, 400, { error: "Champ 'dir' requis" });
        const dir = path.resolve(T.expandPath(String(b.dir)));
        if (!dir.startsWith(path.resolve(T.OUT_ROOT) + path.sep)) return sendJson(res, 403, { error: "Suppression limitée à ~/demucs_out" });
        return sendJson(res, 200, await T.cleanOutput(dir, true));
      }
      return sendJson(res, 404, { error: "Route inconnue" });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return sendJson(res, 500, { error: msg });
    }
  }

  if (req.method === "GET") return serveStatic(req, res, p);
  res.writeHead(405, { allow: "GET" });
  res.end();
}

async function main() {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.mkdir(WAVE_DIR, { recursive: true });
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error("[web] erreur non gérée:", e);
      if (!res.headersSent) sendJson(res, 500, { error: "Erreur interne" });
      else res.end();
    });
  });
  server.listen(PORT, HOST, () => {
    console.log(`[demucs-web] http://${HOST}:${PORT}/  —  MCP: http://${HOST}:${PORT}/mcp`);
  });
  const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
main().catch((e) => { console.error("[demucs-web] fatal:", e); process.exit(1); });
