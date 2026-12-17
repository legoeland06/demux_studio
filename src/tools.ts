/**
 * Outils du serveur MCP Demucs — wrapper autour de la CLI Demucs + ffmpeg/ffprobe.
 */
import { spawn, execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";

export const PYTHON = process.env.DEMUCS_PYTHON ?? "/home/legoeland/Dev/demucs/.venv/bin/python";
export const HOME = os.homedir();
export const OUT_ROOT = path.resolve((process.env.DEMUCS_OUTPUT ?? path.join(HOME, "demucs_out")));

export interface Job {
  id: string; kind: string; status: "running" | "done" | "failed" | "cancelled";
  startedAt: number; endedAt?: number; pid?: number; args?: string[];
  input?: string; outputDir?: string; model?: string; error?: string; log: string[];
}
const jobs = new Map<string, Job>();
let seq = 0;

function newJob(kind: string, meta: Partial<Job> = {}): Job {
  const id = `job-${Date.now()}-${++seq}`;
  const job: Job = { id, kind, status: "running", startedAt: Date.now(), log: [], ...meta };
  jobs.set(id, job);
  return job;
}

function appendLog(job: Job, chunk: Buffer | string) {
  const s = chunk.toString();
  for (const line of s.split(/\r?\n/)) if (line.trim()) job.log.push(line);
  if (job.log.length > 300) job.log.splice(0, job.log.length - 300);
}

export function jobSummary(job: Job) {
  return {
    id: job.id, kind: job.kind, status: job.status, pid: job.pid,
    input: job.input, outputDir: job.outputDir, model: job.model,
    startedAt: new Date(job.startedAt).toISOString(),
    endedAt: job.endedAt ? new Date(job.endedAt).toISOString() : null,
    elapsedMs: (job.endedAt ?? Date.now()) - job.startedAt,
    error: job.error ?? null,
    logTail: job.log.slice(-15),
  };
}

export function listJobs() { return [...jobs.values()].map(jobSummary); }
export function jobStatus(id: string): Job | undefined { return jobs.get(id); }
export function cancelJob(id: string): boolean {
  const j = jobs.get(id);
  if (!j || j.status !== "running" || !j.pid) return false;
  try { process.kill(j.pid, "SIGTERM"); j.status = "cancelled"; j.endedAt = Date.now(); return true; }
  catch { return false; }
}

export function runProcess(cmd: string, args: string[], opts: { job?: Job; timeoutMs?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    if (opts.job) opts.job.pid = p.pid;
    let out = "", err = "";
    const timer = opts.timeoutMs ? setTimeout(() => { try { p.kill("SIGTERM"); } catch {} }, opts.timeoutMs) : null;
    p.stdout.on("data", (d) => { out += d.toString(); if (opts.job) appendLog(opts.job, d); });
    p.stderr.on("data", (d) => { err += d.toString(); if (opts.job) appendLog(opts.job, d); });
    p.on("error", (e) => { if (timer) clearTimeout(timer); reject(e); });
    p.on("close", (code) => { if (timer) clearTimeout(timer); resolve({ code: code ?? 1, stdout: out, stderr: err }); });
  });
}

export async function envStatus() {
  const r = await runProcess(PYTHON, ["-c",
    "import json,torch,torchaudio,demucs,platform;print(json.dumps({'python':platform.python_version(),'torch':torch.__version__,'torchaudio':torchaudio.__version__,'cuda':torch.cuda.is_available(),'cpu_count':os.cpu_count() if False else __import__('os').cpu_count(),'demucs_file':demucs.__file__}))"],
    { timeoutMs: 30000 });
  let info: any = { raw: (r.stdout || r.stderr).trim() };
  try { info = JSON.parse(r.stdout.trim()); } catch {}
  let cacheFiles: { name: string; sizeMb: number }[] = [];
  const cacheDir = path.join(HOME, ".cache", "torch", "hub", "checkpoints");
  try {
    const names = await fs.readdir(cacheDir);
    for (const n of names.slice(0, 60)) {
      try { const st = await fs.stat(path.join(cacheDir, n)); cacheFiles.push({ name: n, sizeMb: Math.round(st.size / 1048576 * 10) / 10 }); } catch {}
    }
  } catch {}
  return { ...info, demucsPython: PYTHON, outputRoot: OUT_ROOT, cachedModels: cacheFiles, cliLauncher: path.join(HOME, ".local", "bin", "demucs") };
}

const MODEL_DOCS: Record<string, string> = {
  htdemucs: "Hybrid Transformer Demucs v4 (défaut, 4 pistes : vocals/drums/bass/other)",
  htdemucs_ft: "htdemucs fine-tuné (meilleure qualité, ~4x plus lent)",
  htdemucs_6s: "htdemucs 6 pistes (+ guitar, piano)",
  hdemucs_mmi: "Hybrid Demucs v3 (baseline retrainée)",
  mdx: "MDX-Net (bag)",
  mdx_q: "MDX-Net quantifié (rapide)",
  mdx_extra: "MDX-Net extra",
  mdx_extra_q: "MDX-Net extra quantifié",
  repro_mdx_a: "MDX repro",
  repro_mdx_a_time_only: "MDX repro time only",
  repro_mdx_a_hybrid_only: "MDX repro hybrid only",
};

export async function listModels() {
  const r = await runProcess(PYTHON, ["-m", "demucs.separate", "--list-models"], { timeoutMs: 60000 });
  const lines = (r.stdout || "").split(/\r?\n/);
  const bags: string[] = [], singles: string[] = [];
  let section = "";
  for (const l of lines) {
    if (/^Bag of models/.test(l)) { section = "bag"; continue; }
    if (/^Single models/.test(l)) { section = "single"; continue; }
    const m = l.match(/^\s+(\S+)\s*$/);
    if (m) (section === "bag" ? bags : singles).push(m[1]);
  }
  return {
    bags: bags.map((n) => ({ name: n, description: MODEL_DOCS[n] ?? "" })),
    singles,
    count: bags.length + singles.length,
  };
}

export async function probeAudio(file: string) {
  const r = await runProcess("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { timeoutMs: 30000 });
  if (r.code !== 0) throw new Error(`ffprobe: ${r.stderr.trim() || "échec"}`);
  const d = JSON.parse(r.stdout || "{}");
  const a = (d.streams ?? []).find((s: any) => s.codec_type === "audio");
  let sizeBytes = 0; try { sizeBytes = fsSync.statSync(file).size; } catch {}
  return {
    file, sizeBytes, durationSec: Number(d.format?.duration ?? a?.duration ?? 0),
    format: d.format?.format_name, bitrate: Number(d.format?.bit_rate ?? 0),
    codec: a?.codec_name, sampleRate: Number(a?.sample_rate ?? 0), channels: a?.channels ?? 0,
  };
}

export function expandPath(p: string): string {
  if (p.startsWith("~/")) return path.join(HOME, p.slice(2));
  return path.isAbsolute(p) ? p : path.resolve(p);
}

function trackNameFor(file: string): string {
  return path.basename(file).replace(/\.[^.]+$/, "");
}

export interface SeparateOpts {
  input: string; outputDir?: string; model?: string; device?: string;
  twoStems?: string; shifts?: number; overlap?: number; segment?: number;
  jobs?: number; mp3?: boolean; mp3Bitrate?: number; flac?: boolean; int24?: boolean;
  float32?: boolean; clipMode?: string; async?: boolean; timeoutMs?: number; filename?: string;
}

export async function separate(o: SeparateOpts) {
  const input = expandPath(o.input);
  await fs.access(input);
  const outputDir = path.resolve(expandPath(o.outputDir ?? OUT_ROOT));
  const model = o.model ?? "htdemucs";
  const device = o.device ?? "cpu";
  const args = ["-m", "demucs.separate", "-n", model, "-o", outputDir, "-d", device];
  if (o.twoStems) args.push("--two-stems", o.twoStems);
  if (o.shifts !== undefined) args.push("--shifts", String(o.shifts));
  if (o.overlap !== undefined) args.push("--overlap", String(o.overlap));
  if (o.segment !== undefined) args.push("--segment", String(o.segment));
  if (o.jobs !== undefined) args.push("-j", String(o.jobs));
  if (o.mp3) args.push("--mp3");
  if (o.mp3Bitrate !== undefined) args.push("--mp3-bitrate", String(o.mp3Bitrate));
  if (o.flac) args.push("--flac");
  if (o.int24) args.push("--int24");
  if (o.float32) args.push("--float32");
  if (o.clipMode) args.push("--clip-mode", o.clipMode);
  if (o.filename) args.push("--filename", o.filename);
  args.push(input);

  const job = newJob("separate", { input, outputDir, model, args });
  const started = Date.now();
  if (o.async) {
    void (async () => {
      try {
        const r = await runProcess(PYTHON, args, { job, timeoutMs: o.timeoutMs ?? 1800000 });
        job.status = r.code === 0 ? "done" : "failed";
        if (r.code !== 0) job.error = r.stderr.trim().slice(-500) || `code ${r.code}`;
      } catch (e) { job.status = "failed"; job.error = String(e); }
      job.endedAt = Date.now();
    })();
    return { async: true, jobId: job.id, outputDir, model, track: trackNameFor(input), message: "Séparation lancée en arrière-plan ; utilisez demucs_job_status." };
  }
  const r = await runProcess(PYTHON, args, { job, timeoutMs: o.timeoutMs ?? 1800000 });
  job.endedAt = Date.now();
  if (r.code !== 0) { job.status = "failed"; job.error = r.stderr.trim().slice(-500) || `code ${r.code}`; throw new Error(job.error); }
  job.status = "done";
  const trackDir = path.join(outputDir, model, trackNameFor(input));
  const outputs = await listFilesRecursive(trackDir, /\.(wav|mp3|flac|m4a|ogg)$/i);
  return { ok: true, jobId: job.id, outputDir, trackDir, model, elapsedMs: Date.now() - started, outputs };
}

async function listFilesRecursive(dir: string, rx?: RegExp): Promise<{ file: string; sizeBytes: number }[]> {
  const out: { file: string; sizeBytes: number }[] = [];
  async function walk(d: string) {
    let entries: any[] = [];
    try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (!rx || rx.test(e.name)) { try { const st = await fs.stat(p); out.push({ file: p, sizeBytes: st.size }); } catch {} }
    }
  }
  await walk(dir);
  return out;
}

export async function listOutputs(outputDir?: string) {
  const root = path.resolve(expandPath(outputDir ?? OUT_ROOT));
  const models: { model: string; tracks: { track: string; stems: { name: string; file: string; sizeBytes: number }[] }[] }[] = [];
  let modelDirs: string[] = [];
  try { modelDirs = (await fs.readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return { root, models, count: 0 }; }
  for (const m of modelDirs) {
    const tracks: { track: string; stems: { name: string; file: string; sizeBytes: number }[] }[] = [];
    let tds: string[] = [];
    try { tds = (await fs.readdir(path.join(root, m), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch {}
    for (const t of tds) {
      const stems = (await listFilesRecursive(path.join(root, m, t))).map((f) => ({ name: path.basename(f.file), file: f.file, sizeBytes: f.sizeBytes }));
      tracks.push({ track: t, stems });
    }
    models.push({ model: m, tracks });
  }
  return { root, models, count: models.reduce((s, m) => s + m.tracks.length, 0) };
}

export async function analyzeAudio(files: string[]) {
  const results: any[] = [];
  for (const raw of files) {
    const file = expandPath(raw);
    try {
      const info = await probeAudio(file);
      const r = await runProcess("ffmpeg", ["-hide_banner", "-i", file, "-af", "volumedetect", "-f", "null", "-"], { timeoutMs: 120000 });
      const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(r.stderr)?.[1];
      const max = /max_volume:\s*(-?[\d.]+) dB/.exec(r.stderr)?.[1];
      results.push({ ...info, meanVolumeDb: mean ? Number(mean) : null, maxVolumeDb: max ? Number(max) : null });
    } catch (e) { results.push({ file, error: String(e) }); }
  }
  return { count: results.length, results };
}

export async function convert(input: string, output: string, opts: { format?: string; bitrate?: string; sampleRate?: number; channels?: number } = {}) {
  const inP = expandPath(input); const outP = expandPath(output);
  const args = ["-y", "-loglevel", "error", "-i", inP];
  if (opts.sampleRate) args.push("-ar", String(opts.sampleRate));
  if (opts.channels) args.push("-ac", String(opts.channels));
  const fmt = opts.format ?? path.extname(outP).replace(".", "").toLowerCase();
  if (fmt === "mp3") args.push("-codec:a", "libmp3lame", "-b:a", opts.bitrate ?? "320k");
  else if (fmt === "flac") args.push("-codec:a", "flac");
  else if (fmt === "wav") args.push("-codec:a", "pcm_s16le");
  args.push(outP);
  const r = await runProcess("ffmpeg", args, { timeoutMs: 300000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "ffmpeg a échoué");
  const st = await fs.stat(outP);
  return { ok: true, input: inP, output: outP, format: fmt, sizeBytes: st.size };
}

export async function mixStems(files: string[], output: string, gainDb?: number) {
  const ins = files.map(expandPath);
  for (const f of ins) await fs.access(f);
  const outP = expandPath(output);
  const args: string[] = ["-y", "-loglevel", "error"];
  for (const f of ins) args.push("-i", f);
  const n = ins.length;
  const filter = `${ins.map((_, i) => `[${i}:a]`).join("")}amix=inputs=${n}:duration=longest:normalize=0${gainDb !== undefined ? `,volume=${gainDb}dB` : ""}[out]`;
  args.push("-filter_complex", filter, "-map", "[out]", "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", outP);
  const r = await runProcess("ffmpeg", args, { timeoutMs: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "ffmpeg amix a échoué");
  const st = await fs.stat(outP);
  return { ok: true, output: outP, inputs: ins, sizeBytes: st.size, gainDb: gainDb ?? null };
}

export async function cleanOutput(dir: string, confirm: boolean) {
  const root = path.resolve(expandPath(dir));
  if (!confirm) return { ok: false, dryRun: true, dir: root, message: "Confirmez avec confirm=true pour supprimer." };
  const allowed = [OUT_ROOT, path.join(HOME, "demucs_out"), "/tmp/demucs_out"];
  if (!allowed.some((a) => root === path.resolve(a) || root.startsWith(path.resolve(a) + path.sep))) {
    return { ok: false, error: `Refus : ${root} n'est pas dans ${allowed.join(", ")}` };
  }
  await fs.rm(root, { recursive: true, force: true });
  return { ok: true, deleted: root };
}
