# Outils du serveur MCP `demucs`

Serveur : `/home/legoeland/Dev/demucs-mcp/dist/index.js` (Node, TypeScript).
Transport : **stdio** (aucun port réseau) — déclaré dans `~/.openclaw/openclaw.json`, section `mcp.servers.demucs`.
Version MCP : 0.1.0. Base : Demucs 4.1.0a2 (`~/Dev/demucs/.venv`, Python 3.11.16, torch 2.0.1+cu117, torchaudio 2.0.2, CPU 16 cœurs, **CUDA non disponible**).
Sorties par défaut : `/home/legoeland/demucs_out`.

## Les 13 outils exposés

| # | Outil MCP | Arguments | Rôle |
|---|---|---|---|
| 1 | `demucs_status` | — | Versions Demucs/torch, CUDA, CPU, modèles en cache, chemins |
| 2 | `demucs_list_models` | — | Liste les modèles disponibles (bags + modèles simples) avec description |
| 3 | `demucs_probe_audio` | `file` | Métadonnées ffprobe (durée, format, débit, codec, fréquence, canaux, taille) |
| 4 | `demucs_separate` | `input, outputDir?, model?, device?, twoStems?, shifts?, overlap?, segment?, jobs?, mp3?, mp3Bitrate?, flac?, int24?, float32?, clipMode?, filename?, async?, timeoutMs?` | Séparation complète (4/6 pistes) ou 2 pistes |
| 5 | `demucs_separate_two_stems` | `input, stem (vocals\|drums\|bass\|other\|guitar\|piano), outputDir?, model?, device?, shifts?, overlap?, mp3?, flac?, int24?, async?, timeoutMs?` | Isole un stem + le reste (`no_{stem}`) |
| 6 | `demucs_list_outputs` | `outputDir?` | Parcourt les sorties : modèles, morceaux, pistes |
| 7 | `demucs_analyze_audio` | `files[]` | Métadonnées ffprobe + volumes moyen/max en dB (volumedetect) |
| 8 | `demucs_convert` | `input, output, format?, bitrate?, sampleRate?, channels?` | Conversion ffmpeg (wav/flac/mp3) |
| 9 | `demucs_mix_stems` | `files[], output, gainDb?` | Mélange plusieurs fichiers (ffmpeg amix) |
| 10 | `demucs_jobs_list` | — | Liste les jobs (en cours, terminés, échoués) |
| 11 | `demucs_job_status` | `jobId` | État d'un job + fin du journal (progression) |
| 12 | `demucs_job_cancel` | `jobId` | SIGTERM au process du job |
| 13 | `demucs_clean_output` | `dir, confirm` | Supprime un dossier de sorties (limité à `~/demucs_out` et `/tmp/demucs_out`, `confirm: true` obligatoire) |

Défauts utiles : `model = htdemucs`, `device = cpu`, `outputDir = ~/demucs_out`, timeout de séparation 1 800 000 ms (30 min), `mp3Bitrate = 320`.

## Équivalence CLI → MCP

Le MCP appelle la CLI sous la forme :

```bash
/home/legoeland/Dev/demucs/.venv/bin/python -m demucs.separate \
  -n htdemucs -o /home/legoeland/demucs_out -d cpu \
  [--two-stems STEM] [--shifts N] [--overlap X] [--segment S] [-j N] \
  [--mp3 --mp3-bitrate K] [--flac] [--int24] [--float32] \
  [--clip-mode rescale|clamp|none] [--filename TEMPLATE] \
  FICHIER
```

## Options / fonctionnalités de Demucs NON exposées par le MCP

Options de la CLI `demucs.separate` (Demucs 4.1.0a2) absentes du schéma MCP :

- `--other-method {none,add,minus}` — comment générer `no_{STEM}` en mode `two-stems`. Le MCP laisse toujours le défaut `add` (somme des autres stems). `minus` (original − stem) et `none` (ne pas sauver `no_{STEM}`) ne sont pas accessibles.
- `--mp3-preset {2..7}` — preset d'encodage MP3 (défaut 2). Non exposé ; toujours 2.
- `--no-split` — ne pas découper l'audio en segments (consomme beaucoup de mémoire). Non exposé ; `--segment` l'est, mais pas le mode « pas de découpage ».
- `--repo REPO` — dossier contenant des modèles pré-entraînés locaux. Non exposé.
- `-s, --sig SIG` — signature XP d'un modèle entraîné localement. Non exposé.
- `-v, --verbose` — verbosité. Non exposé.
- **Plusieurs morceaux par invocation** — la CLI accepte `tracks ...` (liste). Le MCP n'accepte qu'un seul `input` par appel (il faut lancer un job par fichier).

Capacités de Demucs hors du périmètre « séparation » du MCP :

- **API Python bas niveau** (`demucs.api.Separator`, `separate_tensor`, `apply.apply_model`) : séparation sur tenseurs PyTorch en mémoire, sans fichier.
- **Entraînement / évaluation** (`demucs.train`, `augment`, `solver`, `evaluate`, `repitch`) : rien de tout cela dans le MCP.
- **Modèles distants / dépôts personnalisés** (`demucs.remote`, `demucs.repo.Repository`) : pas d'outil dédié (seul `demucs_list_models` lit le dépôt par défaut).
- **Traitement audio avancé** (lecture/écriture via `demucs.audio`, rééchantillonnage, export multi-canaux) : non exposé ; le MCP passe par ffmpeg pour convertir/mixer.

## Exemple réel — séparation de la voix

Appel MCP :

```json
{ "input": "/home/legoeland/Téléchargements/Répète.wav", "stem": "vocals", "async": true, "timeoutMs": 1800000 }
```

Commande Demucs générée :

```bash
/home/legoeland/Dev/demucs/.venv/bin/python -m demucs.separate \
  -n htdemucs -o /home/legoeland/demucs_out -d cpu \
  --two-stems vocals \
  "/home/legoeland/Téléchargements/Répète.wav"
```

Sorties : `/home/legoeland/demucs_out/htdemucs/Répète/vocals.wav` et `no_vocals.wav`.

## Vérification d'exhaustivité (faite le 2026-12-17)

- 13 outils dans `src/server.ts`, 13 dans `dist/server.js` (build à jour) : la liste ci-dessus est exhaustive pour le serveur MCP.
- Comparaison avec `python -m demucs.separate --help` (Demucs 4.1.0a2) : les options manquantes sont listées ci-dessus.

## Service web « Demucs Studio » (port 4050)

- Code : `/home/legoeland/Dev/demucs-mcp/src/web.ts` → `dist/web.js` (`npm run web`).
- Interface : `http://127.0.0.1:4050/` (fichiers `public/index.html`, `public/style.css`, `public/app.js`).
- MCP Streamable HTTP : `http://127.0.0.1:4050/mcp` (mêmes 13 outils, sessions en mémoire, le stdio reste actif).
- Santé : `GET /health`.
- API JSON :
  - `GET /api/status`, `GET /api/models`, `GET /api/outputs`, `GET /api/jobs`, `GET /api/jobs/:id`
  - `POST /api/jobs/:id/cancel`, `POST /api/probe`, `POST /api/analyze`
  - `POST /api/separate` (asynchrone, retourne un jobId)
  - `POST /api/upload?name=...` (corps = fichier binaire, max 1 Go → `~/DemucsUploads/`)
  - `POST /api/convert`, `POST /api/mix`, `POST /api/clean`
  - `GET /api/file?path=...` (streaming audio + Range), `GET /api/waveform?path=...` (PNG caché)
- Bind : `127.0.0.1` uniquement. Surcharges : `DEMUCS_WEB_PORT`, `DEMUCS_WEB_HOST`.
- Service : unité utilisateur `~/.config/systemd/user/demucs-web.service` (`systemctl --user enable --now demucs-web`), `Restart=always`.
- Interface : séparation complète ou 2 pistes, upload par glisser-déposer, choix du modèle, options avancées, suivi des jobs avec pourcentage, bibliothèque avec waveforms + lecteur audio, analyse dB, conversion MP3, suppression, liste des 13 outils MCP.
- Tests : `test/http-e2e.mjs` (MCP HTTP + API) et `test/ui-e2e.mjs` (Chrome headless via CDP : interactions UI, 0 erreur JS).

## Intégration chordZIC (pont bidirectionnel)

### Demucs Studio → chordZIC : « Injecter dans une piste »
- UI : bouton **« Injecter dans une piste »** sur chaque piste de la bibliothèque (après Télécharger / MP3) → modale de choix du projet chordZIC, de la piste cible (ou « Nouvelle piste audio »), du nom et de la position (beats).
- Endpoints :
  - `GET /api/chordzic/projects` → liste des grilles chordZIC (proxy `GET :4000/grilles`).
  - `GET /api/chordzic/project?name=…` → résumé d'un projet (tempo, pistes audio, blocs, durées).
  - `POST /api/chordzic/inject` `{ stemPath, project, trackId?, newTrackName?, positionBeat? }` :
    1. convertit en WAV si besoin (ffmpeg) ;
    2. `POST :4000/audio-upload` (header `x-filename`) → `audio_<ts>_<nom>.wav` dans `~/ChordZIC/audio/` ;
    3. ajoute un clip `{ file, startBeat, srcStartSec: 0, srcEndSec: durée }` à la piste cible (ou crée une piste audio), ajoute le fichier à `audioTakes` ;
    4. `POST :4000/save` (écrase le JSON du projet) ;
    5. si le projet est la session courante de chordZIC, `POST :4000/session/open` → bandeau « Session disponible » côté chordZIC (pas d'écrasement silencieux).
- URL chordZIC configurable : `CHORDZIC_URL` (défaut `http://127.0.0.1:4000`).

### chordZIC → Demucs Studio : « 🪄 Isoler les éléments audio »
- Côté chordZIC (`~/Dev/chord-frontend`) :
  - clic sur le nom/lane d'une piste audio = **sélection** (anneau fuchsia) ;
  - bouton **« 🪄 Isoler la piste sélectionnée »** dans la barre 🎙️ Entrée (désactivé si aucune piste sélectionnée / sans bloc audio / REC en cours) ;
  - modale `IsolateAudioModal` : 6 choix (Voix+accompagnement, Batterie+reste, Basse+reste, Autres+reste, 4 pistes, 6 pistes htdemucs_6s), option « sourdine de la piste d'origine », progression (% Demucs), annulation du job ;
  - `src/lib/demucsClient.ts` : upload vers `http://127.0.0.1:4050`, `POST /api/separate`, suivi `/api/jobs/:id`, récupération des stems `/api/file`, ré-upload `/audio-upload` chordZIC, création des pistes audio alignées (`importedAudioTrack`, undo, `audioTakes`).
- CORS : le service web Demucs accepte les origines locales `http://127.0.0.1:<port>` / `http://localhost:<port>` (OPTIONS + en-têtes CORS sur toutes les réponses).
- Limite connue : le service Demucs est bindé sur `127.0.0.1` ; l'isolation fonctionne depuis un navigateur local (pas depuis un poste distant).

### Tests associés
- `test/cz-isolate-e2e.mjs` : projet chordZIC de test + Chrome headless → sélection de piste → modale → isolation réelle → 2 pistes créées, source muette, 0 erreur JS.
- `test/dm-inject-e2e.mjs` : UI Demucs Studio → modale d'injection → piste créée dans un projet chordZIC de test.
- `src/lib/demucsClient.test.ts` (chord-frontend) : 4 tests unitaires (progression, libellés, tri des stems, modes).


