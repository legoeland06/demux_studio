/**
 * Serveur MCP demucs — déclaration des outils (stdio).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  envStatus, listModels, probeAudio, separate, listOutputs, analyzeAudio,
  convert, mixStems, listJobs, jobStatus, cancelJob, cleanOutput, jobSummary,
} from "./tools.js";

function textResult(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}
function errorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text", text: `Erreur demucs : ${message}` }], isError: true };
}
async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try { return textResult(await fn()); } catch (e) { return errorResult(e); }
}

export function buildServer(): McpServer {
  const server = new McpServer({ name: "demucs", version: "0.1.0" });

  server.registerTool("demucs_status",
    { title: "Statut de Demucs", description: "Version de Demucs, torch, CUDA, CPU, modèles en cache, chemins.", inputSchema: {} },
    async () => run(envStatus));

  server.registerTool("demucs_list_models",
    { title: "Lister les modèles Demucs", description: "Liste les modèles disponibles (bags et modèles simples) avec description.", inputSchema: {} },
    async () => run(listModels));

  server.registerTool("demucs_probe_audio",
    { title: "Sonder un fichier audio", description: "Métadonnées ffprobe : durée, format, débit, codec, fréquence, canaux, taille.",
      inputSchema: { file: z.string().min(1).describe("Chemin du fichier audio") } },
    async ({ file }) => run(() => probeAudio(file)));

  const sepSchema = {
    input: z.string().min(1).describe("Fichier audio source (wav/mp3/flac…)"),
    outputDir: z.string().optional().describe("Dossier de sortie (défaut ~/demucs_out)"),
    model: z.string().optional().describe("Modèle Demucs (défaut htdemucs ; htdemucs_ft, htdemucs_6s, mdx_extra_q…)"),
    device: z.string().optional().describe("cpu (défaut), cuda, mps"),
    twoStems: z.string().optional().describe("Séparer en 2 pistes : vocals, drums, bass, other, guitar, piano"),
    shifts: z.number().int().min(0).max(10).optional().describe("Nombre de décalages (qualité vs temps)"),
    overlap: z.number().min(0).max(0.99).optional().describe("Chevauchement des segments (défaut 0.25)"),
    segment: z.number().int().optional().describe("Taille de segment en secondes"),
    jobs: z.number().int().min(1).optional().describe("Parallélisme interne"),
    mp3: z.boolean().optional().describe("Sortie MP3"),
    mp3Bitrate: z.number().int().optional().describe("Débit MP3 (kbps)"),
    flac: z.boolean().optional().describe("Sortie FLAC"),
    int24: z.boolean().optional().describe("WAV 24 bits"),
    float32: z.boolean().optional().describe("WAV 32 bits flottant"),
    clipMode: z.enum(["rescale", "clamp", "none"]).optional().describe("Mode d'écrêtage"),
    filename: z.string().optional().describe("Gabarit de nommage des sorties"),
    async: z.boolean().optional().describe("Lancer en arrière-plan (retourne un jobId)"),
    timeoutMs: z.number().int().optional().describe("Délai max (ms)"),
  };

  server.registerTool("demucs_separate",
    { title: "Séparer un morceau en pistes", description: "Lance Demucs sur un fichier audio et retourne les pistes produites (vocals, drums, bass, other…).", inputSchema: sepSchema },
    async (args) => run(() => separate(args)));

  server.registerTool("demucs_separate_two_stems",
    { title: "Séparer en deux pistes", description: "Sépare un morceau en un stem choisi (vocals, drums, bass, other…) et le reste.",
      inputSchema: { input: z.string().min(1), stem: z.enum(["vocals", "drums", "bass", "other", "guitar", "piano"]).describe("Piste à isoler"),
        outputDir: z.string().optional(), model: z.string().optional(), device: z.string().optional(),
        shifts: z.number().int().min(0).max(10).optional(), overlap: z.number().min(0).max(0.99).optional(),
        mp3: z.boolean().optional(), flac: z.boolean().optional(), int24: z.boolean().optional(), async: z.boolean().optional(), timeoutMs: z.number().int().optional() } },
    async ({ input, stem, ...rest }) => run(() => separate({ input, twoStems: stem, ...rest })));

  server.registerTool("demucs_list_outputs",
    { title: "Lister les séparations", description: "Liste les dossiers de sortie Demucs : modèles, morceaux et pistes.",
      inputSchema: { outputDir: z.string().optional().describe("Dossier à parcourir (défaut ~/demucs_out)") } },
    async ({ outputDir }) => run(() => listOutputs(outputDir)));

  server.registerTool("demucs_analyze_audio",
    { title: "Analyser des pistes audio", description: "Pour chaque fichier : métadonnées ffprobe + niveaux (moyen/max en dB via volumedetect).",
      inputSchema: { files: z.array(z.string().min(1)).min(1).describe("Liste de fichiers audio à analyser") } },
    async ({ files }) => run(() => analyzeAudio(files)));

  server.registerTool("demucs_convert",
    { title: "Convertir un fichier audio", description: "Convertit via ffmpeg (wav, flac, mp3), avec fréquence/canaux/débit optionnels.",
      inputSchema: { input: z.string().min(1), output: z.string().min(1), format: z.string().optional(),
        bitrate: z.string().optional(), sampleRate: z.number().int().optional(), channels: z.number().int().min(1).max(8).optional() } },
    async (args) => run(() => convert(args.input, args.output, args)));

  server.registerTool("demucs_mix_stems",
    { title: "Mélanger des pistes", description: "Mélange plusieurs fichiers audio avec ffmpeg amix (gain optionnel en dB).",
      inputSchema: { files: z.array(z.string().min(1)).min(1), output: z.string().min(1), gainDb: z.number().optional() } },
    async ({ files, output, gainDb }) => run(() => mixStems(files, output, gainDb)));

  server.registerTool("demucs_jobs_list",
    { title: "Lister les jobs Demucs", description: "Liste les séparations lancées (en cours, terminées, échouées).", inputSchema: {} },
    async () => run(async () => listJobs()));

  server.registerTool("demucs_job_status",
    { title: "Statut d'un job Demucs", description: "État d'un job (en cours/terminé/échoué) et fin du journal.",
      inputSchema: { jobId: z.string().min(1).describe("Identifiant du job") } },
    async ({ jobId }) => {
      const j = jobStatus(jobId);
      if (!j) return { content: [{ type: "text", text: `Job inconnu : ${jobId}` }], isError: true };
      return textResult(jobSummary(j));
    });

  server.registerTool("demucs_job_cancel",
    { title: "Annuler un job Demucs", description: "Envoie SIGTERM au processus d'un job en cours.",
      inputSchema: { jobId: z.string().min(1).describe("Identifiant du job") } },
    async ({ jobId }) => run(async () => ({ ok: cancelJob(jobId), jobId })));

  server.registerTool("demucs_clean_output",
    { title: "Nettoyer des sorties Demucs", description: "Supprime un dossier de sorties Demucs (confirm obligatoire ; limité à ~/demucs_out et /tmp/demucs_out).",
      inputSchema: { dir: z.string().min(1), confirm: z.boolean().describe("true pour supprimer réellement") } },
    async ({ dir, confirm }) => run(() => cleanOutput(dir, confirm)));

  return server;
}
