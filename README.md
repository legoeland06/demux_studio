# Demucs Studio — MCP Demucs + service web + pont chordZIC

Serveur MCP (stdio) et service web local (port 4050) autour de **Demucs 4**
(séparation de sources audio), avec une interface web complète et un pont
bidirectionnel avec **chordZIC**.

## Composants

- **Serveur MCP stdio** (`src/index.ts`, `src/server.ts`) — 13 outils :
  `demucs_status`, `demucs_list_models`, `demucs_probe_audio`,
  `demucs_separate`, `demucs_separate_two_stems`, `demucs_list_outputs`,
  `demucs_analyze_audio`, `demucs_convert`, `demucs_mix_stems`,
  `demucs_jobs_list`, `demucs_job_status`, `demucs_job_cancel`,
  `demucs_clean_output`.
- **Service web** (`src/web.ts`, port 4050, bind `127.0.0.1`) :
  - UI « Demucs Studio » : `http://127.0.0.1:4050/`
  - API JSON : `/api/status`, `/api/models`, `/api/outputs`, `/api/separate`,
    `/api/upload`, `/api/jobs`, `/api/convert`, `/api/analyze`, `/api/mix`,
    `/api/clean`, `/api/file`, `/api/waveform`
  - **MCP Streamable HTTP** : `http://127.0.0.1:4050/mcp`
  - Pont chordZIC : `/api/chordzic/projects`, `/api/chordzic/project`,
    `/api/chordzic/inject`
  - Santé : `/health`
- **Interface** (`public/`) : séparation complète ou 2 pistes, upload par
  glisser-déposer, suivi des jobs avec pourcentage, bibliothèque avec
  waveforms + lecteur audio, analyse dB, conversion MP3, injection dans une
  piste chordZIC.
- **Intégration chordZIC** : côté Demucs Studio, bouton *« Injecter dans une
  piste »* sur chaque stem ; côté chordZIC, bouton *« 🪄 Isoler la piste
  sélectionnée »* qui appelle ce service (voir `OUTILS.md`).

Documentation détaillée des outils et du pont : [`OUTILS.md`](OUTILS.md).

## Prérequis

- Node.js ≥ 20
- Python Demucs installé avec torch/torchaudio (défaut :
  `/home/legoeland/Dev/demucs/.venv/bin/python`, surchargeable par
  `DEMUCS_PYTHON`)
- `ffmpeg` et `ffprobe` dans le `PATH`
- Fichiers de travail : `~/demucs_out` (sorties), `~/DemucsUploads` (uploads web)

## Installation & build

```bash
npm install
npm run build
```

## Lancement

- MCP stdio (pour OpenClaw) :
  ```bash
  npm start
  ```
- Service web (UI + API + MCP HTTP) :
  ```bash
  npm run web
  ```

### Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `DEMUCS_PYTHON` | `/home/legoeland/Dev/demucs/.venv/bin/python` | Interpréteur du venv Demucs |
| `DEMUCS_OUTPUT` | `~/demucs_out` | Racine des sorties |
| `DEMUCS_WEB_PORT` | `4050` | Port du service web |
| `DEMUCS_WEB_HOST` | `127.0.0.1` | Interface d'écoute |
| `CHORDZIC_URL` | `http://127.0.0.1:4000` | Backend chordZIC pour le pont |

## Déclaration MCP dans OpenClaw (`~/.openclaw/openclaw.json`)

```json
"demucs": {
  "command": "node",
  "args": ["/home/legoeland/Dev/demucs-mcp/dist/index.js"],
  "cwd": "/home/legoeland/Dev/demucs-mcp",
  "requestTimeoutMs": 1800000
}
```

## Unité systemd utilisateur (service web)

```ini
[Unit]
Description=Demucs Studio — service web + MCP HTTP (:4050)
After=network.target

[Service]
Type=simple
WorkingDirectory=/home/legoeland/Dev/demucs-mcp
Environment=HOME=/home/legoeland
ExecStart=/usr/bin/node /home/legoeland/Dev/demucs-mcp/dist/web.js
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

`systemctl --user enable --now demucs-web`

## Tests

- `node test/http-e2e.mjs` — MCP HTTP (liste des 13 outils, appel réel) + API/streaming/waveform
- `node test/ui-e2e.mjs` — UI dans Chrome headless via CDP (interactions, 0 erreur JS)
- `node test/cz-isolate-e2e.mjs` — pont chordZIC → Demucs (isolation réelle d'une piste audio)
- `node test/dm-inject-e2e.mjs` — UI Demucs → injection dans un projet chordZIC
