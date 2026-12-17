/* Demucs Studio — logique client (vanilla JS) */
(function () {
  "use strict";

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

  const state = {
    input: "",
    mode: "full",
    stem: "vocals",
    fmt: "wav",
    lastJobStatus: {},
    modelDescs: {},
  };

  const TOOLS = [
    ["demucs_status", "État du moteur (torch, CUDA, cache)"],
    ["demucs_list_models", "Liste des modèles disponibles"],
    ["demucs_probe_audio", "Métadonnées ffprobe d'un fichier"],
    ["demucs_separate", "Séparation complète (4/6 pistes)"],
    ["demucs_separate_two_stems", "Isole un stem + le reste"],
    ["demucs_list_outputs", "Liste les sorties Demucs"],
    ["demucs_analyze_audio", "Volumes moyen/max en dB"],
    ["demucs_convert", "Conversion ffmpeg (wav/flac/mp3)"],
    ["demucs_mix_stems", "Mélange plusieurs pistes (amix)"],
    ["demucs_jobs_list", "Liste les jobs"],
    ["demucs_job_status", "Statut détaillé d'un job"],
    ["demucs_job_cancel", "Annule un job (SIGTERM)"],
    ["demucs_clean_output", "Supprime un dossier de sorties"],
  ];

  const STEM_LABELS = {
    vocals: "Voix",
    no_vocals: "Accompagnement (sans voix)",
    drums: "Batterie",
    no_drums: "Sans batterie",
    bass: "Basse",
    no_bass: "Sans basse",
    other: "Autres",
    no_other: "Sans autres",
    guitar: "Guitare",
    no_guitar: "Sans guitare",
    piano: "Piano",
    no_piano: "Sans piano",
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function api(url, opts) {
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (t) {
        let data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) {}
        if (!r.ok) throw new Error((data && data.error) || ("HTTP " + r.status));
        return data;
      });
    });
  }

  function postJson(url, body) {
    return api(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {}),
    });
  }

  function toast(msg, kind) {
    const el = document.createElement("div");
    el.className = "toast " + (kind || "");
    el.textContent = msg;
    $("#toasts").appendChild(el);
    setTimeout(function () {
      el.style.opacity = "0";
      el.style.transition = "opacity .3s";
      setTimeout(function () { el.remove(); }, 350);
    }, 4200);
  }

  function fmtSize(bytes) {
    if (!bytes) return "0 o";
    if (bytes < 1024) return bytes + " o";
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " Ko";
    return (bytes / 1048576).toFixed(1) + " Mo";
  }

  function fmtDuration(sec) {
    if (!sec && sec !== 0) return "";
    const s = Math.round(sec);
    const m = Math.floor(s / 60);
    return m + ":" + String(s % 60).padStart(2, "0");
  }

  function fmtElapsed(ms) {
    const s = Math.floor(ms / 1000);
    if (s < 60) return s + " s";
    return Math.floor(s / 60) + " min " + (s % 60) + " s";
  }

  function parseProgress(logTail) {
    if (!Array.isArray(logTail)) return null;
    let best = null;
    logTail.forEach(function (line) {
      const m = /(\d{1,3}(?:\.\d+)?)%/.exec(String(line));
      if (m) best = Math.min(100, Math.max(0, parseFloat(m[1])));
    });
    return best;
  }

  // ---------- Statut & modèles ----------
  function loadStatus() {
    return api("/api/status").then(function (st) {
      const badge = $("#engineBadge");
      badge.className = "pill ok";
      badge.innerHTML = '<i class="dot"></i> Moteur prêt · ' + (st.cuda ? "CUDA" : "CPU") + " ×" + st.cpu_count;
      $("#deviceChip").textContent = (st.cuda ? "CUDA" : "CPU") + " · " + st.cpu_count + " cœurs · torch " + st.torch;
    }).catch(function (e) {
      const badge = $("#engineBadge");
      badge.className = "pill bad";
      badge.innerHTML = '<i class="dot"></i> Moteur indisponible';
      $("#deviceChip").textContent = "—";
    });
  }

  function loadModels() {
    return api("/api/models").then(function (m) {
      const sel = $("#model");
      sel.innerHTML = "";
      const g1 = document.createElement("optgroup");
      g1.label = "Bags (meilleure qualité)";
      (m.bags || []).forEach(function (b) {
        const o = document.createElement("option");
        o.value = b.name;
        o.textContent = b.name;
        g1.appendChild(o);
        state.modelDescs[b.name] = b.description || "";
      });
      sel.appendChild(g1);
      if (m.singles && m.singles.length) {
        const g2 = document.createElement("optgroup");
        g2.label = "Modèles simples";
        m.singles.forEach(function (name) {
          const o = document.createElement("option");
          o.value = name;
          o.textContent = name;
          g2.appendChild(o);
        });
        sel.appendChild(g2);
      }
      if (state.modelDescs["htdemucs"]) sel.value = "htdemucs";
      updateModelDesc();
    }).catch(function (e) {
      toast("Modèles indisponibles : " + e.message, "bad");
    });
  }

  function updateModelDesc() {
    const v = $("#model").value;
    $("#modelDesc").textContent = state.modelDescs[v] || "Modèle Demucs " + v;
  }

  // ---------- Upload / probe ----------
  function uploadFile(file) {
    return new Promise(function (resolve, reject) {
      const xhr = new XMLHttpRequest();
      const box = $("#uploadProgress");
      const bar = $("i", box);
      const label = $("#uploadLabel");
      box.hidden = false;
      bar.style.width = "0%";
      label.textContent = "Transfert…";
      xhr.open("POST", "/api/upload?name=" + encodeURIComponent(file.name));
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable) {
          const pct = Math.round((e.loaded / e.total) * 100);
          bar.style.width = pct + "%";
          label.textContent = "Transfert " + pct + "% — " + fmtSize(e.loaded) + " / " + fmtSize(e.total);
        }
      };
      xhr.onload = function () {
        box.hidden = true;
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText)); }
          catch (e) { reject(new Error("Réponse invalide du serveur")); }
        } else {
          let msg = "HTTP " + xhr.status;
          try { msg = (JSON.parse(xhr.responseText) || {}).error || msg; } catch (e) {}
          reject(new Error(msg));
        }
      };
      xhr.onerror = function () { box.hidden = true; reject(new Error("Échec du transfert")); };
      xhr.send(file);
    });
  }

  function setInput(filePath, probe) {
    state.input = filePath;
    $("#localPath").value = filePath;
    if (probe) showProbe(probe); else $("#probeInfo").textContent = "";
    const dz = $("#dropzone");
    dz.classList.add("has-file");
    const name = filePath.split("/").pop();
    const txt = $(".dz-text", dz);
    txt.innerHTML = "<strong>" + esc(name) + "</strong><span>Fichier prêt — déposez-en un autre pour remplacer</span>";
  }

  function showProbe(p) {
    const el = $("#probeInfo");
    el.className = "probe ok";
    el.textContent = fmtDuration(p.durationSec) + " · " + p.format + " · " + p.sampleRate + " Hz · " + p.channels + " ch · " + fmtSize(p.sizeBytes);
  }

  function handleFile(file) {
    if (!file) return;
    toast("Transfert de " + file.name + "…");
    uploadFile(file).then(function (res) {
      setInput(res.file, res.probe);
      toast("Fichier prêt : " + file.name, "ok");
    }).catch(function (e) {
      toast("Upload : " + e.message, "bad");
    });
  }

  function probeLocal() {
    const f = $("#localPath").value.trim();
    if (!f) return;
    const el = $("#probeInfo");
    el.className = "probe muted";
    el.textContent = "Sonde…";
    return postJson("/api/probe", { file: f }).then(function (p) {
      showProbe(p);
      state.input = f;
      return p;
    }).catch(function (e) {
      el.className = "probe bad";
      el.textContent = e.message;
      throw e;
    });
  }

  // ---------- Lancement ----------
  function launch() {
    const input = ($("#localPath").value.trim() || state.input);
    if (!input) { toast("Choisissez d'abord un fichier audio.", "bad"); return; }
    const body = {
      input: input,
      model: $("#model").value,
      device: $("#device").value,
      mp3: state.fmt === "mp3",
      flac: state.fmt === "flac",
    };
    if (state.mode === "two") body.twoStems = state.stem;
    ["shifts", "overlap", "segment", "jobs", "mp3Bitrate"].forEach(function (id) {
      const v = $("#" + id).value;
      if (v !== "") body[id] = Number(v);
    });
    const btn = $("#launchBtn");
    btn.disabled = true;
    const old = btn.innerHTML;
    btn.innerHTML = '<span class="spark">✦</span> Lancement…';
    $("#launchHint").textContent = "Démarrage du job…";
    postJson("/api/separate", body).then(function (r) {
      toast("Séparation lancée (" + (r.track || "morceau") + ")", "ok");
      $("#launchHint").textContent = "Job " + r.jobId + " — suivi ci-dessous";
      loadJobs();
      const jobs = $("#jobs");
      if (jobs && jobs.scrollIntoView) jobs.scrollIntoView({ behavior: "smooth", block: "start" });
    }).catch(function (e) {
      toast("Lancement : " + e.message, "bad");
      $("#launchHint").textContent = "";
    }).finally(function () {
      btn.disabled = false;
      btn.innerHTML = old;
    });
  }

  // ---------- Jobs ----------
  function statusPill(status) {
    if (status === "running") return '<span class="pill warn"><i class="dot"></i> en cours</span>';
    if (status === "done") return '<span class="pill ok"><i class="dot"></i> terminé</span>';
    if (status === "cancelled") return '<span class="pill muted"><i class="dot"></i> annulé</span>';
    return '<span class="pill bad"><i class="dot"></i> échec</span>';
  }

  function renderJobs(jobs) {
    const root = $("#jobsList");
    const running = (jobs || []).filter(function (j) { return j.status === "running"; });
    const others = (jobs || []).filter(function (j) { return j.status !== "running"; });
    const list = running.concat(others.slice().reverse());
    $("#jobsCount").textContent = jobs && jobs.length ? (running.length ? running.length + " en cours · " + (jobs.length - running.length) + " terminé(s)" : jobs.length + " job(s)") : "";

    if (!list.length) {
      root.innerHTML = '<div class="empty">Aucun job pour l\'instant.</div>';
      return;
    }

    root.innerHTML = list.map(function (j) {
      const track = (j.input || "").split("/").pop();
      const pct = parseProgress(j.logTail);
      const isRun = j.status === "running";
      const prog = isRun
        ? '<div class="progress' + (pct == null ? " indeterminate" : "") + '"><i style="width:' + (pct == null ? 35 : pct) + '%"></i></div>'
        : "";
      const label = isRun && pct != null ? pct + "% · " + fmtElapsed(j.elapsedMs) : fmtElapsed(j.elapsedMs);
      return '<div class="job" data-id="' + esc(j.id) + '">' +
        '<div class="job-info">' +
          '<div class="job-title"><span class="track">' + esc(track) + "</span>" + statusPill(j.status) +
            '<span class="muted small">' + esc(j.model || "") + ((j.kind === "separate") ? " · " + label : "") + "</span></div>" +
          '<div class="job-meta">' + esc(j.id) + (j.error ? " · " + esc(j.error.slice(0, 160)) : "") + "</div>" +
        "</div>" +
        '<div class="job-actions">' + (isRun ? '<button class="btn ghost small danger" data-cancel="' + esc(j.id) + '">Annuler</button>' : "") + "</div>" +
        prog +
      "</div>";
    }).join("");

    $$("[data-cancel]", root).forEach(function (b) {
      b.addEventListener("click", function () {
        const id = b.getAttribute("data-cancel");
        b.disabled = true;
        postJson("/api/jobs/" + encodeURIComponent(id) + "/cancel", {}).then(function () {
          toast("Annulation demandée", "ok");
          loadJobs();
        }).catch(function (e) { toast("Annuler : " + e.message, "bad"); b.disabled = false; });
      });
    });

    // Transition running -> done/failed : notifier et rafraîchir la bibliothèque
    var refreshNeeded = false;
    list.forEach(function (j) {
      var prev = state.lastJobStatus[j.id];
      if (prev && prev !== j.status) {
        if (j.status === "done") { toast("Séparation terminée : " + (j.input || "").split("/").pop(), "ok"); refreshNeeded = true; }
        else if (j.status === "failed") { toast("Job échoué : " + (j.error || j.id).slice(0, 120), "bad"); refreshNeeded = true; }
        else if (j.status === "cancelled") { toast("Job annulé", ""); }
      }
      state.lastJobStatus[j.id] = j.status;
    });
    if (refreshNeeded) loadOutputs();
  }

  function loadJobs() {
    return api("/api/jobs").then(function (d) { renderJobs(d.jobs || []); }).catch(function () {});
  }

  // ---------- Bibliothèque ----------
  function stemLabel(name) {
    var base = name.replace(/\.[^.]+$/, "");
    return STEM_LABELS[base] || base;
  }

  function loadOutputs() {
    return api("/api/outputs").then(function (data) {
      const root = $("#library");
      const models = data.models || [];
      var cards = [];
      models.forEach(function (m) {
        (m.tracks || []).forEach(function (t) {
          if (!t.stems || !t.stems.length) return;
          cards.push({ model: m.model, track: t.track, stems: t.stems });
        });
      });
      if (!cards.length) {
        root.innerHTML = '<div class="empty">Aucune sortie dans ' + esc(data.root || "~/demucs_out") + ".</div>";
        return;
      }
      cards.reverse();
      root.innerHTML = cards.map(function (c) {
        const dir = c.stems[0].file.replace(/\/[^/]+$/, "");
        const stems = c.stems.map(function (s) {
          const q = encodeURIComponent(s.file);
          const isMp3 = /\.mp3$/i.test(s.name);
          return '<div class="stem" data-file="' + esc(s.file) + '">' +
            '<div class="stem-head"><span class="stem-label">' + esc(stemLabel(s.name)) + '</span><span class="stem-file" title="' + esc(s.file) + '">' + esc(s.name) + "</span></div>" +
            '<img class="wave" loading="lazy" alt="" src="/api/waveform?path=' + q + '">' +
            '<audio controls preload="none" src="/api/file?path=' + q + '"></audio>' +
            '<div class="stem-foot">' +
              '<span class="badge-db" hidden></span>' +
              '<span class="grow">' + fmtSize(s.sizeBytes) + "</span>" +
              '<a class="btn ghost small" download="' + esc(s.name) + '" href="/api/file?path=' + q + '">Télécharger</a>' +
              (isMp3 ? "" : '<button class="btn ghost small" data-convert="' + esc(s.file) + '">MP3</button>') +
              '<button class="btn ghost small" data-inject="' + esc(s.file) + '" title="Injecter cette piste dans un projet chordZIC">Injecter dans une piste</button>' +
            "</div>" +
          "</div>";
        }).join("");
        return '<div class="track" data-model="' + esc(c.model) + '" data-dir="' + esc(dir) + '">' +
          '<div class="track-head">' +
            '<div class="track-title"><span class="folder">▸</span>' + esc(c.track) + ' <span class="pill muted">' + esc(c.model) + "</span></div>" +
            '<div class="track-actions">' +
              '<button class="btn ghost small" data-analyze-track>Analyser</button>' +
              '<button class="btn ghost small danger" data-delete-track>Supprimer</button>' +
            "</div>" +
          "</div>" +
          '<div class="stems">' + stems + "</div>" +
        "</div>";
      }).join("");

      // Injection dans chordZIC
      $$("[data-inject]", root).forEach(function (b) {
        b.addEventListener("click", function () {
          openInjectModal(b.getAttribute("data-inject"));
        });
      });

      // Actions par piste
      $$("[data-convert]", root).forEach(function (b) {
        b.addEventListener("click", function () {
          const file = b.getAttribute("data-convert");
          b.disabled = true;
          b.textContent = "…";
          postJson("/api/convert", { input: file, format: "mp3" }).then(function () {
            toast("MP3 créé", "ok");
            loadOutputs();
          }).catch(function (e) { toast("Conversion : " + e.message, "bad"); b.disabled = false; b.textContent = "MP3"; });
        });
      });

      $$("[data-analyze-track]", root).forEach(function (b) {
        b.addEventListener("click", function () {
          const card = b.closest(".track");
          const files = $$(".stem", card).map(function (s) { return s.getAttribute("data-file"); });
          b.disabled = true;
          b.textContent = "Analyse…";
          postJson("/api/analyze", { files: files }).then(function (r) {
            (r.results || []).forEach(function (res) {
              const stem = $$(".stem", card).find(function (s) { return s.getAttribute("data-file") === res.file; });
              if (!stem) return;
              const badge = $(".badge-db", stem);
              if (res.error) { badge.hidden = false; badge.textContent = "erreur"; return; }
              badge.hidden = false;
              badge.textContent = (res.meanVolumeDb != null ? res.meanVolumeDb.toFixed(1) : "?") + " / " + (res.maxVolumeDb != null ? res.maxVolumeDb.toFixed(1) : "?") + " dB";
              badge.title = "Volume moyen / max";
            });
            b.disabled = false;
            b.textContent = "Analyser";
          }).catch(function (e) { toast("Analyse : " + e.message, "bad"); b.disabled = false; b.textContent = "Analyser"; });
        });
      });

      $$("[data-delete-track]", root).forEach(function (b) {
        b.addEventListener("click", function () {
          const card = b.closest(".track");
          const dir = card.getAttribute("data-dir");
          const title = $(".track-title", card).textContent.trim();
          if (!confirm("Supprimer définitivement les sorties de « " + title + " » ?")) return;
          b.disabled = true;
          postJson("/api/clean", { dir: dir }).then(function () {
            toast("Dossier supprimé", "ok");
            loadOutputs();
          }).catch(function (e) { toast("Suppression : " + e.message, "bad"); b.disabled = false; });
        });
      });
    }).catch(function (e) {
      $("#library").innerHTML = '<div class="empty">Erreur : ' + esc(e.message) + "</div>";
    });
  }

  // ---------- Injection chordZIC ----------
  let injectFilePath = "";

  function stemKeyFromFile(p) {
    return String(p || "").split("/").pop().replace(/\.[^.]+$/, "");
  }

  function openInjectModal(path) {
    injectFilePath = path;
    $("#injectSource").textContent = "Source : " + path.split("/").pop();
    $("#injectStatus").textContent = "";
    $("#injectPos").value = "0";
    $("#injectTrack").innerHTML = "";
    $("#injectNewNameRow").hidden = true;
    $("#injectInfo").textContent = "";
    $("#injectGo").disabled = true;
    $("#injectProject").innerHTML = '<option value="">Chargement…</option>';
    $("#injectModal").hidden = false;
    document.body.style.overflow = "hidden";

    api("/api/chordzic/projects").then(function (d) {
      const projects = (d && d.projects) || [];
      const sel = $("#injectProject");
      if (!projects.length) {
        sel.innerHTML = '<option value="">Aucun projet chordZIC</option>';
        $("#injectStatus").textContent = "Créez d\'abord un projet dans chordZIC.";
        return;
      }
      sel.innerHTML = projects.map(function (p) {
        return '<option value="' + esc(p.name) + '">' + esc(p.name) + (p.tempo ? " · " + p.tempo + " BPM" : "") + (p.sig ? " · " + esc(p.sig) : "") + "</option>";
      }).join("");
      loadInjectProject();
    }).catch(function (e) {
      $("#injectProject").innerHTML = '<option value="">chordZIC injoignable</option>';
      $("#injectStatus").textContent = e.message;
    });
  }

  function closeInjectModal() {
    $("#injectModal").hidden = true;
    document.body.style.overflow = "";
    injectFilePath = "";
  }

  function loadInjectProject() {
    const name = $("#injectProject").value;
    if (!name) return;
    $("#injectStatus").textContent = "Lecture du projet…";
    $("#injectGo").disabled = true;
    api("/api/chordzic/project?name=" + encodeURIComponent(name)).then(function (d) {
      const tracks = d.audioTracks || [];
      const opts = ['<option value="__new__">➕ Nouvelle piste audio</option>'];
      tracks.forEach(function (t) {
        opts.push('<option value="' + esc(t.id) + '">' + esc(t.name) + " — " + t.clips + " bloc(s) · " + Math.round(t.durationSec) + " s" + (t.mute ? " (mute)" : "") + "</option>");
      });
      $("#injectTrack").innerHTML = opts.join("");
      const stem = stemKeyFromFile(injectFilePath);
      const label = STEM_LABELS[stem] || stem;
      $("#injectNewName").value = label + " — " + name;
      $("#injectNewNameRow").hidden = false;
      $("#injectInfo").textContent = "Projet « " + name + " » · tempo " + d.tempo + " BPM · " + tracks.length + " piste(s) audio.";
      $("#injectStatus").textContent = "";
      $("#injectGo").disabled = false;
    }).catch(function (e) {
      $("#injectTrack").innerHTML = "";
      $("#injectStatus").textContent = e.message;
    });
  }

  function doInject() {
    const project = $("#injectProject").value;
    if (!project) { toast("Choisissez un projet chordZIC.", "bad"); return; }
    const body = {
      stemPath: injectFilePath,
      project: project,
      positionBeat: Number($("#injectPos").value || 0),
    };
    const trackSel = $("#injectTrack").value;
    if (trackSel && trackSel !== "__new__") body.trackId = trackSel;
    else body.newTrackName = $("#injectNewName").value.trim() || undefined;
    const btn = $("#injectGo");
    btn.disabled = true;
    $("#injectStatus").textContent = "Injection en cours…";
    postJson("/api/chordzic/inject", body).then(function (r) {
      toast("Piste injectée dans « " + r.project + " » → " + r.trackName + (r.createdTrack ? " (nouvelle piste)" : ""), "ok");
      closeInjectModal();
    }).catch(function (e) {
      $("#injectStatus").textContent = e.message;
      toast("Injection : " + e.message, "bad");
      btn.disabled = false;
    });
  }

  // ---------- MCP ----------
  function renderTools() {
    $("#toolsList").innerHTML = TOOLS.map(function (t) {
      return '<div class="tool"><b>' + esc(t[0]) + "</b><span>" + esc(t[1]) + "</span></div>";
    }).join("");
    $("#mcpUrl").textContent = location.origin + "/mcp";
  }

  // ---------- Init ----------
  function init() {
    renderTools();
    loadStatus();
    loadModels();
    loadOutputs();
    loadJobs();
    setInterval(loadJobs, 1500);

    // Mode segmented
    $$("#modeSeg button").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("#modeSeg button").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        state.mode = b.getAttribute("data-mode");
        $("#stemField").hidden = state.mode !== "two";
      });
    });

    // Stems
    $$("#stemChips button").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("#stemChips button").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        state.stem = b.getAttribute("data-stem");
      });
    });

    // Format
    $$("#formatChips button").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("#formatChips button").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        state.fmt = b.getAttribute("data-fmt");
      });
    });

    // Modèle
    $("#model").addEventListener("change", updateModelDesc);

    // Dropzone
    const dz = $("#dropzone");
    const fi = $("#fileInput");
    $("#browseBtn").addEventListener("click", function (e) { e.stopPropagation(); fi.click(); });
    dz.addEventListener("click", function (e) { if (e.target.closest("#browseBtn")) return; fi.click(); });
    dz.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fi.click(); } });
    fi.addEventListener("change", function () { if (fi.files && fi.files[0]) handleFile(fi.files[0]); fi.value = ""; });
    ["dragenter", "dragover"].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); dz.classList.add("drag"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); dz.classList.remove("drag"); });
    });
    dz.addEventListener("drop", function (e) {
      const dt = e.dataTransfer;
      if (dt && dt.files && dt.files[0]) handleFile(dt.files[0]);
    });

    // Probe
    $("#probeBtn").addEventListener("click", function () { probeLocal().catch(function () {}); });
    $("#localPath").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); probeLocal().catch(function () {}); }
    });
    $("#localPath").addEventListener("input", function () {
      const v = $("#localPath").value.trim();
      if (v && v !== state.input) {
        state.input = v;
        $("#dropzone").classList.remove("has-file");
        $(".dz-text", dz).innerHTML = '<strong>Glissez un fichier audio ici</strong><span>ou <button class="link" id="browseBtn2" type="button">parcourir</button> — WAV, MP3, FLAC, M4A, OGG</span>';
        const b2 = $("#browseBtn2");
        if (b2) b2.addEventListener("click", function (e) { e.stopPropagation(); fi.click(); });
      }
    });

    // Lancer
    $("#launchBtn").addEventListener("click", launch);

    // Rafraîchir
    $("#refreshBtn").addEventListener("click", function () { loadOutputs(); loadJobs(); toast("Actualisé", ""); });

    // Modale d'injection chordZIC
    $("#injectClose").addEventListener("click", closeInjectModal);
    $("#injectCancel").addEventListener("click", closeInjectModal);
    $("#injectModal").addEventListener("click", function (e) { if (e.target === $("#injectModal")) closeInjectModal(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("#injectModal").hidden) closeInjectModal(); });
    $("#injectProject").addEventListener("change", loadInjectProject);
    $("#injectTrack").addEventListener("change", function () {
      $("#injectNewNameRow").hidden = $("#injectTrack").value !== "__new__";
    });
    $("#injectGo").addEventListener("click", doInject);

    // Copier URL MCP
    $("#copyMcp").addEventListener("click", function () {
      const url = location.origin + "/mcp";
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () {
        toast("URL MCP copiée : " + url, "ok");
      }).catch(function () { toast(url, ""); });
    });

    // Un seul lecteur à la fois
    document.addEventListener("play", function (e) {
      if (e.target && e.target.tagName === "AUDIO") {
        $$("audio").forEach(function (a) { if (a !== e.target && !a.paused) a.pause(); });
      }
    }, true);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
