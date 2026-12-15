/* ============================================================================
   OptoBind Studio — Core Application Shell, Colab GPU Bridge & Pipeline Runner
   ============================================================================ */

(() => {
  "use strict";

  const STAGE_DESCRIPTIONS = {
    scaffolding: "Génération des squelettes 3D tout-atome (RFdiffusion / BoltzGen / BindCraft)...",
    sequencing: "Design des séquences optimisées autour du ligand via LigandMPNN...",
    prefilter: "Criblage analytique CPU (liabilities, cystéines, solubilité, quota Top-K)...",
    validation: "Repliement structural complet, BUNS & photophysique via Chai-1...",
    refinement: "Affinement itératif ciblé (Auto-Refine LigandMPNN T=0.06 → Chai-1)...",
    allostery: "Validation différentielle allostérique ON/OFF (Apo vs Holo & compétiteur)...",
    boltz2: "Validation orthogonale Boltz-2 (consensus RMSD & affinité ΔG / Kd Top-5)...",
    solubility: "Annotation de solubilité des meilleurs candidats via Protein-Sol...",
    reporting: "Compilation des métriques biophysiques et export Excel / CSV...",
    completed: "Campagne terminée — tous les rapports et structures 3D sont synchronisés.",
    failed: "Exécution interrompue suite à une erreur. Consultez le journal ci-dessous.",
    cancelled: "Exécution annulée à la demande de l'utilisateur.",
  };

  const state = {
    activeTab: "overview",
    workspace: null,
    colab: { connected: false, url: "" },

    builderMode: "metal_site",
    inspectedInfo: null,
    selectedMetalId: null,
    selectedLigandId: null,
    lastBuiltTarget: null,
    builderPdbText: "",
    builderFormat: "pdb",
    builderViewer: null,

    execMode: "colab",
    activeJobId: null,
    jobPollTimer: null,
    jobLogOffset: 0,
    jobLogLines: [],
    jobLogFilter: "",
    completedRunId: null,

    runs: [],
    currentRunId: null,
    currentRunData: null,
    resultsFilter: "all",
    resultsSearch: "",
    sortColumn: "composite_score",
    sortDesc: true,
    selectedVariant: null,
    inspViewer: null,
    inspPdbText: "",
    inspFormat: "pdb",
    showSurface: false,
    lastDnaResult: null,
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg, duration = 3400) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("visible");
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove("visible"), duration);
  }

  async function apiFetch(url, options = {}) {
    const opts = { ...options };
    if (opts.body && typeof opts.body === "object") {
      opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const resp = await fetch(url, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data;
  }

  let activeMolViews = null;

  // ── Theme Switcher (Dark Lab / Light Clinical) ──────────────────────────
  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("optobind_theme", t);
    const lbl = $("theme-toggle-label");
    if (lbl) lbl.textContent = t === "light" ? "Mode sombre" : "Mode clair";
    if (activeMolViews) activeMolViews.syncViewerThemes(t);
  }

  // ── Navigation Rail ─────────────────────────────────────────────────────
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".rail-item").forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".workspace-view").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `view-${tabName}`);
    });
    if (activeMolViews) activeMolViews.onTabActivated(tabName);
  }

  // ── Workspace & Config Form ─────────────────────────────────────────────
  async function loadWorkspace() {
    try {
      const ws = await apiFetch("/api/workspace");
      state.workspace = ws;
      populateInputSelects(ws);
      applyConfigToForm(ws.default_config);
      updateColabTelemetry(ws.colab);

      if ($("ov-count-targets")) $("ov-count-targets").textContent = String((ws.targets || []).length);
      if ($("ov-count-ligands")) $("ov-count-ligands").textContent = String((ws.ligands || []).length);
    } catch (err) {
      showToast(`Erreur d'initialisation : ${err.message}`);
    }
  }

  function populateInputSelects(ws) {
    const tgtSel = $("cfg-target-select");
    const ligSel = $("cfg-ligand-select");
    const prevTgt = tgtSel.value;
    const prevLig = ligSel.value;

    tgtSel.innerHTML = "";
    (ws.targets || []).forEach((t) => {
      const opt = document.createElement("option");
      opt.value = t.path;
      opt.textContent = `${t.name} (${t.n_residues} AA)`;
      tgtSel.appendChild(opt);
    });

    const preferredTargets = [
      prevTgt,
      "inputs/targets/1a1l_metal_site.pdb",
      "inputs/targets/zn2+_1a1l_auto.pdb",
      "inputs/targets/zn2+_site.pdb",
    ];
    for (const p of preferredTargets) {
      if (p && [...tgtSel.options].some((o) => o.value === p)) {
        tgtSel.value = p;
        break;
      }
    }

    ligSel.innerHTML = "";
    (ws.ligands || []).forEach((l) => {
      const opt = document.createElement("option");
      opt.value = l.path;
      opt.textContent = l.name;
      ligSel.appendChild(opt);
    });
    if (prevLig && [...ligSel.options].some((o) => o.value === prevLig)) {
      ligSel.value = prevLig;
    }
  }

  function applyConfigToForm(cfg) {
    if (!cfg) return;
    const d = cfg.design || {};
    const rf = cfg.rfdiffusion || {};
    const mp = cfg.proteinmpnn || {};
    const pf = cfg.pre_filter || {};
    const af = cfg.alphafold || {};
    const vl = cfg.validation || {};

    if (d.n_variants !== undefined) $("cfg-n-variants").value = d.n_variants;
    if (d.min_length !== undefined) $("cfg-min-len").value = d.min_length;
    if (d.max_length !== undefined) $("cfg-max-len").value = d.max_length;
    if (d.pH !== undefined) $("cfg-ph").value = d.pH;

    if (rf.backend !== undefined) $("cfg-generator-backend").value = rf.backend;
    if (rf.contigs !== undefined) $("cfg-contigs").value = rf.contigs;
    if (rf.num_steps !== undefined) $("cfg-diff-steps").value = rf.num_steps;
    if (rf.seed !== undefined) $("cfg-seed").value = rf.seed;

    if (mp.model !== undefined) $("cfg-mpnn-model").value = mp.model;
    if (mp.num_seq_per_target !== undefined) $("cfg-seqs-per-scaf").value = mp.num_seq_per_target;
    if (mp.sampling_temp !== undefined) $("cfg-temp").value = mp.sampling_temp;
    if (mp.omit_aa !== undefined) $("cfg-omit-aa").value = mp.omit_aa;

    if (pf.top_k_per_scaffold !== undefined) $("cfg-topk").value = pf.top_k_per_scaffold;
    if (pf.max_liabilities !== undefined) $("cfg-max-liab").value = pf.max_liabilities;

    if (af.num_trunk_recycles !== undefined) $("cfg-recycles").value = af.num_trunk_recycles;
    if (af.num_diffn_samples !== undefined) $("cfg-samples").value = af.num_diffn_samples;
    if (af.use_esm_embeddings !== undefined) $("cfg-use-esm").checked = Boolean(af.use_esm_embeddings);

    if (vl.plddt_threshold !== undefined) $("cfg-plddt-thresh").value = vl.plddt_threshold;
    if (vl.rmsd_threshold !== undefined) $("cfg-rmsd-thresh").value = vl.rmsd_threshold;
    if (vl.motif_rmsd_threshold !== undefined) $("cfg-mrmsd-thresh").value = vl.motif_rmsd_threshold;

    const allo = cfg.allostery || {};
    if (allo.enabled !== undefined) $("cfg-allostery-enabled").checked = Boolean(allo.enabled);
    if (allo.competitor !== undefined) $("cfg-allostery-competitor").value = allo.competitor;
  }

  function collectFormConfig() {
    const base = structuredClone(state.workspace?.default_config || {});
    const maxLiab = parseInt($("cfg-max-liab").value, 10);
    const safeLiab = Number.isFinite(maxLiab) ? maxLiab : 1;

    base.inputs = {
      target: $("cfg-target-select").value,
      ligand: $("cfg-ligand-select").value,
    };
    base.design = {
      ...(base.design || {}),
      n_variants: parseInt($("cfg-n-variants").value, 10) || 2,
      min_length: parseInt($("cfg-min-len").value, 10) || 70,
      max_length: parseInt($("cfg-max-len").value, 10) || 100,
      pH: parseFloat($("cfg-ph").value) || 7.4,
    };
    base.rfdiffusion = {
      ...(base.rfdiffusion || {}),
      backend: $("cfg-generator-backend").value || "boltzgen",
      contigs: $("cfg-contigs").value.trim() || "auto",
      num_steps: parseInt($("cfg-diff-steps").value, 10) || 50,
      seed: parseInt($("cfg-seed").value, 10) || 42,
    };
    base.proteinmpnn = {
      ...(base.proteinmpnn || {}),
      model: $("cfg-mpnn-model").value,
      num_seq_per_target: parseInt($("cfg-seqs-per-scaf").value, 10) || 8,
      sampling_temp: parseFloat($("cfg-temp").value) || 0.1,
      omit_aa: $("cfg-omit-aa").value.trim().toUpperCase(),
      seed: parseInt($("cfg-seed").value, 10) || 42,
    };
    base.pre_filter = {
      ...(base.pre_filter || {}),
      enabled: true,
      max_liabilities: safeLiab,
      top_k_per_scaffold: parseInt($("cfg-topk").value, 10) || 3,
    };
    base.alphafold = {
      ...(base.alphafold || {}),
      backend: "chai-1",
      num_trunk_recycles: parseInt($("cfg-recycles").value, 10) || 2,
      num_diffn_samples: parseInt($("cfg-samples").value, 10) || 2,
      use_esm_embeddings: Boolean($("cfg-use-esm").checked),
    };
    base.validation = {
      ...(base.validation || {}),
      max_liabilities: safeLiab,
      plddt_threshold: parseFloat($("cfg-plddt-thresh").value) || 85.0,
      rmsd_threshold: parseFloat($("cfg-rmsd-thresh").value) || 2.0,
      motif_rmsd_threshold: parseFloat($("cfg-mrmsd-thresh").value) || 1.5,
    };
    base.refinement = {
      ...(base.refinement || {}),
      enabled: Boolean($("cfg-refine-enabled")?.checked ?? true),
      cycles: parseInt($("cfg-refine-cycles")?.value, 10) || 1,
    };
    base.allostery = {
      ...(base.allostery || {}),
      enabled: Boolean($("cfg-allostery-enabled").checked),
      competitor: $("cfg-allostery-competitor").value.trim() || "auto",
    };
    base.boltz2 = {
      ...(base.boltz2 || {}),
      enabled: Boolean($("cfg-boltz2-enabled")?.checked ?? true),
      top_k: parseInt($("cfg-boltz2-topk")?.value, 10) || 5,
    };
    return base;
  }

  // ── Colab GPU Hardware Telemetry (Rail Dock + Overview Card) ────────────
  function updateColabTelemetry(colab) {
    state.colab = colab || { connected: false, url: "" };
    const dot = $("colab-dot");
    const railName = $("colab-label");
    const railSub = $("colab-sub");
    const railVramWrap = $("rail-vram-wrap");
    const railVramFill = $("rail-vram-fill");

    const ovBadge = $("ov-hw-badge");
    const ovName = $("ov-gpu-name");
    const ovDetail = $("ov-gpu-detail");
    const ovVram = $("ov-vram-val");
    const ovLat = $("ov-latency-val");
    const ovCommit = $("ov-commit-val");

    dot.className = "status-dot";

    if (colab && colab.connected) {
      dot.classList.add(colab.active_job_id ? "busy" : "online");
      const totalGb = colab.vram_total_mb ? (colab.vram_total_mb / 1024).toFixed(1) : null;
      const freeGb = colab.vram_free_mb ? (colab.vram_free_mb / 1024).toFixed(1) : null;
      const usedPct = colab.vram_total_mb
        ? Math.min(100, Math.max(4, ((colab.vram_total_mb - (colab.vram_free_mb || 0)) / colab.vram_total_mb) * 100))
        : 0;

      railName.textContent = colab.gpu_name || "GPU Colab";
      railSub.textContent = `${totalGb ? `${freeGb}/${totalGb} Go libres` : "Prêt"} · ${colab.latency_ms || 0} ms`;
      railVramWrap.hidden = !totalGb;
      railVramFill.style.width = `${usedPct.toFixed(0)}%`;

      ovBadge.className = "pill pill-pass";
      ovBadge.textContent = colab.active_job_id ? "Actif" : "En ligne";
      ovName.textContent = colab.gpu_name || "GPU Colab connecté";
      ovDetail.textContent = colab.url || "";
      ovVram.textContent = totalGb ? `${freeGb} / ${totalGb} Go libres` : "—";
      ovLat.textContent = `${colab.latency_ms || 0} ms`;
      ovCommit.textContent = colab.git_commit || "main";

      if ($("colab-url-input") && !$("colab-url-input").value) {
        $("colab-url-input").value = colab.url || "";
      }
    } else {
      railName.textContent = "Hors ligne";
      railSub.textContent = "Aucun runtime connecté";
      railVramWrap.hidden = true;

      ovBadge.className = "pill pill-neutral";
      ovBadge.textContent = "Déconnecté";
      ovName.textContent = "Aucun GPU connecté";
      ovDetail.textContent = "Connectez un runtime Google Colab (T4, L4, A100) ou basculez en mode Local WSL2.";
      ovVram.textContent = "—";
      ovLat.textContent = "—";
      ovCommit.textContent = "—";
    }

    const w = (colab && colab.weights) || {};
    document.querySelectorAll("#ov-weights-strip .weight-chip").forEach((chip) => {
      chip.classList.toggle("ready", Boolean(w[chip.dataset.weight]));
    });
  }

  async function connectColab() {
    const url = $("colab-url-input").value.trim();
    const token = $("colab-token-input").value.trim();
    const telem = $("colab-modal-telemetry");
    const btn = $("btn-test-colab");
    if (!url) {
      showToast("Saisissez l'URL publique du Worker Google Colab.");
      return;
    }

    btn.disabled = true;
    btn.textContent = "Vérification...";
    telem.hidden = false;
    telem.textContent = "Connexion au tunnel GPU distant...";

    try {
      const info = await apiFetch("/api/colab/connect", {
        method: "POST",
        body: { url, token },
      });
      updateColabTelemetry(info);
      const w = info.weights || {};
      telem.textContent = [
        `Statut   : CONNECTÉ (${info.latency_ms} ms)`,
        `GPU      : ${info.gpu_name} (${info.vram_free_mb}/${info.vram_total_mb} Mo libres)`,
        `Révision : ${info.git_commit || "n/a"}`,
        `Poids    : RFdiffusion=${w.rfdiffusion ? "OK" : "NON"} · LigandMPNN=${w.ligandmpnn ? "OK" : "NON"} · BoltzGen=${w.boltzgen ? "OK" : "NON"} · Boltz-2=${w.boltz2 ? "OK" : "NON"}`,
      ].join("\n");
      showToast(`Connecté à ${info.gpu_name}`);
    } catch (err) {
      updateColabTelemetry({ connected: false, url });
      telem.textContent = `Échec de connexion : ${err.message}`;
      showToast(`Connexion refusée : ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "Connecter & tester le GPU";
    }
  }

  // ── Pipeline Execution & Signal Track ───────────────────────────────────
  function setStepperState(stage, status) {
    const order = ["scaffolding", "sequencing", "prefilter", "validation", "reporting"];
    const normalized =
      stage === "solubility"
        ? "reporting"
        : stage === "allostery" || stage === "boltz2" || stage === "refinement"
          ? "validation"
          : stage;
    const curIdx = order.indexOf(normalized);

    document.querySelectorAll("#pipeline-stepper .signal-node").forEach((node, idx) => {
      node.classList.remove("active", "done");
      if (status === "completed") {
        node.classList.add("done");
      } else if (curIdx >= 0) {
        if (idx < curIdx) node.classList.add("done");
        else if (idx === curIdx && status === "running") node.classList.add("active");
      }
    });

    const descKey = status === "completed" || status === "failed" || status === "cancelled" ? status : stage;
    if (STAGE_DESCRIPTIONS[descKey]) {
      $("job-stage-desc").textContent = STAGE_DESCRIPTIONS[descKey];
    }
  }

  function renderTerminalOutput() {
    const term = $("job-terminal");
    const filter = state.jobLogFilter.toLowerCase();
    const lines = filter
      ? state.jobLogLines.filter((l) => l.toLowerCase().includes(filter))
      : state.jobLogLines;

    term.innerHTML = "";
    const frag = document.createDocumentFragment();
    lines.forEach((line) => {
      const div = document.createElement("div");
      if (line.includes("PASS") || line.includes("terminé avec succès")) div.className = "log-line-pass";
      else if (line.includes("ERROR") || line.includes("FAIL ")) div.className = "log-line-err";
      else if (line.includes("WARN")) div.className = "log-line-warn";
      else if (line.includes("MODULE ") || line.includes("====")) div.className = "log-line-head";
      div.textContent = line;
      frag.appendChild(div);
    });
    term.appendChild(frag);
    term.scrollTop = term.scrollHeight;
  }

  function appendTerminalLines(lines) {
    if (!lines || !lines.length) return;
    state.jobLogLines.push(...lines);
    renderTerminalOutput();
  }

  async function startPipelineJob(molViews) {
    if (state.execMode === "colab" && !state.colab?.connected) {
      $("colab-modal").classList.add("open");
      showToast("Connectez votre Worker Google Colab ou basculez en Local WSL2 / Dry-Run.");
      return;
    }

    const cfg = collectFormConfig();
    $("btn-start-job").disabled = true;
    $("btn-cancel-job").hidden = false;
    $("btn-open-completed-run").hidden = true;
    $("rail-running-dot").hidden = false;
    state.jobLogOffset = 0;
    state.jobLogLines = [];
    $("job-terminal").textContent = "Initialisation du pipeline...";

    try {
      const res = await apiFetch("/api/jobs/start", {
        method: "POST",
        body: {
          execution_mode: state.execMode,
          config: cfg,
          target: $("cfg-target-select").value,
          ligand: $("cfg-ligand-select").value,
        },
      });
      state.activeJobId = res.run_id;
      $("job-id-label").textContent = `${res.run_id} · ${res.mode}`;
      $("job-status-badge").className = "pill pill-accent";
      $("job-status-badge").textContent = "En cours";
      setStepperState("scaffolding", "running");
      pollActiveJob(molViews);
    } catch (err) {
      $("btn-start-job").disabled = false;
      $("btn-cancel-job").hidden = true;
      $("rail-running-dot").hidden = true;
      $("job-status-badge").className = "pill pill-fail";
      $("job-status-badge").textContent = "Erreur";
      $("job-terminal").textContent = `Erreur au démarrage : ${err.message}`;
      showToast(err.message);
    }
  }

  function pollActiveJob(molViews) {
    clearTimeout(state.jobPollTimer);
    if (!state.activeJobId) return;

    apiFetch(`/api/jobs/${state.activeJobId}?offset=${state.jobLogOffset}`)
      .then(async (data) => {
        appendTerminalLines(data.logs);
        state.jobLogOffset = data.next_offset;
        $("job-progress-fill").style.width = `${data.progress_pct || 0}%`;
        $("job-elapsed").textContent = `${data.elapsed_sec} s`;
        setStepperState(data.stage, data.status);

        if (data.status === "completed") {
          $("job-status-badge").className = "pill pill-pass";
          $("job-status-badge").textContent = "Terminé";
          $("btn-start-job").disabled = false;
          $("btn-cancel-job").hidden = true;
          $("rail-running-dot").hidden = true;
          state.completedRunId = state.activeJobId;
          $("btn-open-completed-run").hidden = false;
          await molViews.loadRunsList(state.completedRunId);
          showToast(`Campagne ${state.completedRunId} terminée.`);
          return;
        }
        if (data.status === "failed" || data.status === "cancelled") {
          $("job-status-badge").className = "pill pill-fail";
          $("job-status-badge").textContent = data.status === "cancelled" ? "Interrompu" : "Échec";
          $("btn-start-job").disabled = false;
          $("btn-cancel-job").hidden = true;
          $("rail-running-dot").hidden = true;
          return;
        }
        state.jobPollTimer = setTimeout(() => pollActiveJob(molViews), 900);
      })
      .catch(() => {
        state.jobPollTimer = setTimeout(() => pollActiveJob(molViews), 1500);
      });
  }

  // ── Event Binding ───────────────────────────────────────────────────────
  function bindEvents(molViews) {
    // Theme toggle
    $("btn-theme-toggle").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      applyTheme(cur === "light" ? "dark" : "light");
    });

    // Rail Navigation & Overview quick jumps
    document.querySelectorAll(".rail-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.jump));
    });
    $("btn-ov-new-target").addEventListener("click", () => switchTab("builder"));
    $("btn-ov-new-run").addEventListener("click", () => switchTab("pipeline"));
    $("btn-ov-connect-colab").addEventListener("click", () => $("colab-modal").classList.add("open"));
    $("btn-ov-refresh").addEventListener("click", async () => {
      await loadWorkspace();
      await molViews.loadRunsList(state.currentRunId);
      showToast("Espace de travail actualisé.");
    });

    // Colab Modal
    const modal = $("colab-modal");
    $("btn-colab-modal").addEventListener("click", () => modal.classList.add("open"));
    $("btn-close-colab-modal").addEventListener("click", () => modal.classList.remove("open"));
    modal.addEventListener("click", (ev) => {
      if (ev.target === modal) modal.classList.remove("open");
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") modal.classList.remove("open");
    });
    $("btn-test-colab").addEventListener("click", connectColab);
    $("btn-disconnect-colab").addEventListener("click", async () => {
      await apiFetch("/api/colab/disconnect", { method: "POST", body: {} });
      updateColabTelemetry({ connected: false, url: "" });
      $("colab-modal-telemetry").hidden = true;
      showToast("Déconnecté de Google Colab.");
    });

    // Builder
    $("btn-inspect-pdb").addEventListener("click", molViews.inspectPdbSource);
    document.querySelectorAll("[data-preset-source]").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("pdb-source-input").value = chip.dataset.presetSource;
        molViews.inspectPdbSource();
      });
    });

    $("upload-target-file").addEventListener("change", (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const b64 = String(reader.result).split(",")[1] || "";
        try {
          const res = await apiFetch("/api/files/upload", {
            method: "POST",
            body: { kind: "target", filename: file.name, content_b64: b64 },
          });
          $("pdb-source-input").value = res.path;
          await loadWorkspace();
          await molViews.inspectPdbSource();
        } catch (err) {
          showToast(`Import échoué : ${err.message}`);
        }
      };
      reader.readAsDataURL(file);
    });

    function syncBiosensorUi(updateFilename = true) {
      const bioToggle = $("builder-biosensor-toggle");
      const isBio = Boolean(bioToggle?.checked);
      $("reporter-fields").hidden = !isBio;

      const hint = $("biosensor-mode-hint");
      if (hint) {
        if (!isBio) {
          hint.textContent = "Mode binder / récepteur pur : aucun fluorophore rapporteur co-embarqué.";
        } else if (state.builderMode === "metal_site") {
          hint.textContent = "Place le fluorophore à ~8,5 Å de l'ion : la coordination métallique stabilise la poche et allume la fluorescence (ON).";
        } else if (state.builderMode === "ligand_pocket") {
          hint.textContent = "Place le fluorophore en bordure du ligand cible : la poche ne se referme et ne brille qu'en présence de la cible (switch ON/OFF).";
        } else {
          hint.textContent = "Place le fluorophore à l'interface des hotspots : il ne brille que lorsque le binder est fixé sur la protéine cible.";
        }
      }

      if (updateFilename) {
        const src = $("pdb-source-input")?.value.trim();
        if (src) {
          const slug = src.split("/").pop().replace(/\.(pdb|cif|mmcif)$/i, "").toLowerCase();
          const bioSuffix = isBio && state.builderMode !== "metal_site" ? "_biosensor" : "";
          $("builder-out-name").value = `${slug}_${state.builderMode}${bioSuffix}.pdb`;
        }
      }
    }

    $("builder-biosensor-toggle").addEventListener("change", () => syncBiosensorUi(true));

    function computeOptimalReporterDistance() {
      const info = state.inspectedInfo;
      if (state.builderMode === "metal_site") {
        const m = (info?.metals || []).find((x) => x.id === state.selectedMetalId) || info?.metals?.[0];
        const nCoord = Number(m?.n_coordinating || 4);
        if (nCoord >= 5) {
          return { dist: 9.0, reason: `${m?.id || "Site métallique"} (${nCoord} liaisons) → 9.0 Å (couplage octaédrique)` };
        }
        return { dist: 8.5, reason: `${m?.id || "Site métallique"} (${nCoord} liaisons) → 8.5 Å (sweet spot allostérique)` };
      }
      if (state.builderMode === "ligand_pocket") {
        const lig = (info?.ligands || []).find((x) => x.id === state.selectedLigandId) || info?.ligands?.[0];
        const nAtoms = Number(lig?.n_heavy_atoms || 20);
        let dist = 9.5;
        if (nAtoms <= 12) dist = 8.5;
        else if (nAtoms <= 22) dist = 9.5;
        else if (nAtoms <= 35) dist = 11.0;
        else dist = 12.5;
        return {
          dist,
          reason: `${lig?.id || "Ligand"} (${nAtoms} atomes) → ${dist.toFixed(1)} Å (~4,5 Å de paroi protéique entre cible et fluorophore)`,
        };
      }
      return { dist: 8.0, reason: "Interface protéine cible → 8.0 Å (surface exposée des hotspots)" };
    }

    $("btn-auto-reporter-dist").addEventListener("click", () => {
      const { dist, reason } = computeOptimalReporterDistance();
      $("reporter-dist-input").value = dist.toFixed(1);
      showToast(`Distance optimale : ${reason}`);
    });

    document.querySelectorAll("#builder-mode-cards .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#builder-mode-cards .seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.builderMode = btn.dataset.mode;
        $("protein-binder-fields").hidden = state.builderMode !== "protein_binder";
        $("ligand-pocket-fields").hidden = state.builderMode !== "ligand_pocket";
        // Par défaut : coché en Site Métallique, librement activable en Poche Ligand et Domaine Cible
        const bioToggle = $("builder-biosensor-toggle");
        if (bioToggle) bioToggle.checked = state.builderMode === "metal_site";
        syncBiosensorUi(true);
        molViews.renderEntityList();
      });
    });

    $("btn-fetch-pubchem").addEventListener("click", async () => {
      const q = $("reporter-ligand-input").value.trim();
      if (!q) return;
      try {
        const res = await apiFetch("/api/pdb/pubchem", { method: "POST", body: { query: q } });
        $("reporter-ligand-input").value = res.path;
        await loadWorkspace();
        showToast(`Ligand 3D téléchargé : ${res.name} (${res.n_heavy_atoms} atomes)`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-build-pdb").addEventListener("click", molViews.buildTargetPdb);
    $("builder-style-select").addEventListener("change", () => {
      if (state.builderPdbText) molViews.applyBuilderStyle();
    });
    $("btn-builder-reset-cam").addEventListener("click", () => {
      molViews.handleViewerToolbarAction("builder", "focus-all");
    });

    document.querySelectorAll(".mol-tool-btn[data-viewer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        molViews.handleViewerToolbarAction(btn.dataset.viewer, btn.dataset.molAction);
      });
    });

    $("btn-apply-to-pipeline").addEventListener("click", async () => {
      if (!state.lastBuiltTarget) return;
      await loadWorkspace();
      $("cfg-target-select").value = state.lastBuiltTarget.output_pdb;
      if (state.lastBuiltTarget.ligand_sdf) $("cfg-ligand-select").value = state.lastBuiltTarget.ligand_sdf;
      $("cfg-contigs").value = state.lastBuiltTarget.recommended_contigs || "auto";
      switchTab("pipeline");
      showToast("Cible PDB et contigs transférés vers le Pipeline.");
    });

    // Pipeline Mode & Presets
    document.querySelectorAll("#exec-mode-cards .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#exec-mode-cards .seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.execMode = btn.dataset.exec;
      });
    });

    document.querySelectorAll("[data-cfg-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-cfg-preset]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const p = btn.dataset.cfgPreset;
        if (p === "fast") {
          $("cfg-n-variants").value = 2;
          $("cfg-diff-steps").value = 25;
          $("cfg-seqs-per-scaf").value = 6;
          $("cfg-topk").value = 2;
          $("cfg-recycles").value = 1;
          $("cfg-samples").value = 1;
        } else if (p === "balanced") {
          $("cfg-n-variants").value = 4;
          $("cfg-diff-steps").value = 50;
          $("cfg-seqs-per-scaf").value = 8;
          $("cfg-topk").value = 3;
          $("cfg-recycles").value = 2;
          $("cfg-samples").value = 2;
        } else {
          $("cfg-n-variants").value = 6;
          $("cfg-diff-steps").value = 100;
          $("cfg-seqs-per-scaf").value = 12;
          $("cfg-topk").value = 3;
          $("cfg-recycles").value = 3;
          $("cfg-samples").value = 3;
        }
      });
    });

    $("btn-start-job").addEventListener("click", () => startPipelineJob(molViews));
    $("btn-cancel-job").addEventListener("click", async () => {
      if (!state.activeJobId) return;
      await apiFetch(`/api/jobs/${state.activeJobId}/cancel`, { method: "POST", body: {} });
    });
    $("log-search-input").addEventListener("input", (ev) => {
      state.jobLogFilter = ev.target.value.trim();
      renderTerminalOutput();
    });
    $("btn-copy-logs").addEventListener("click", () => {
      if (!state.jobLogLines.length) return;
      navigator.clipboard.writeText(state.jobLogLines.join("\n"));
      showToast("Journal copié dans le presse-papiers.");
    });
    $("btn-clear-logs").addEventListener("click", () => {
      state.jobLogLines = [];
      $("job-terminal").innerHTML = "";
    });
    $("btn-open-completed-run").addEventListener("click", async () => {
      if (state.completedRunId) {
        await molViews.openRunInResults(state.completedRunId);
      }
    });

    // Results & Inspector Sub-tabs
    $("runs-select").addEventListener("change", (ev) => molViews.loadRunDetail(ev.target.value));
    $("btn-refresh-runs").addEventListener("click", () => molViews.loadRunsList(state.currentRunId));
    $("results-search").addEventListener("input", (ev) => {
      state.resultsSearch = ev.target.value.trim();
      molViews.renderVariantsTable();
    });

    document.querySelectorAll("#results-filter-chips .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll("#results-filter-chips .chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        state.resultsFilter = chip.dataset.filter;
        molViews.renderVariantsTable();
      });
    });

    document.querySelectorAll("#variants-table th[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const col = th.dataset.sort;
        if (state.sortColumn === col) state.sortDesc = !state.sortDesc;
        else {
          state.sortColumn = col;
          state.sortDesc = true;
        }
        molViews.renderVariantsTable();
      });
    });

    document.querySelectorAll(".subtab").forEach((btn) => {
      btn.addEventListener("click", () => molViews.switchInspectorSubtab(btn.dataset.subtab));
    });

    $("insp-struct-kind").addEventListener("change", molViews.loadVariantStructure3D);
    $("insp-color-mode").addEventListener("change", () => {
      if (state.inspPdbText) molViews.applyInspectorColor();
    });
    $("insp-repr-mode").addEventListener("change", () => {
      if (state.inspPdbText) molViews.applyInspectorRepr();
    });
    $("btn-insp-surface").addEventListener("click", () => {
      state.showSurface = !state.showSurface;
      $("btn-insp-surface").classList.toggle("btn-primary", state.showSurface);
      $("btn-insp-surface").classList.toggle("btn-secondary", !state.showSurface);
      if (state.inspPdbText) molViews.applyInspectorSurface();
    });
    $("btn-insp-reset").addEventListener("click", () => {
      molViews.handleViewerToolbarAction("insp", "focus-all");
    });

    $("btn-copy-prot-seq").addEventListener("click", () => {
      if (state.selectedVariant?.sequence) {
        navigator.clipboard.writeText(state.selectedVariant.sequence);
        showToast("Séquence protéique copiée.");
      }
    });

    $("btn-optimize-dna").addEventListener("click", molViews.optimizeSelectedDna);
    $("btn-copy-dna").addEventListener("click", () => {
      if (state.lastDnaResult?.dna_sequence) {
        navigator.clipboard.writeText(state.lastDnaResult.dna_sequence);
        showToast("Séquence ADN copiée.");
      }
    });
    $("btn-download-dna").addEventListener("click", () => {
      if (!state.lastDnaResult) return;
      const blob = new Blob([state.lastDnaResult.fasta], { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${state.selectedVariant.variant_name}_DNA.fasta`;
      a.click();
    });

    ["xlsx", "csv", "zip"].forEach((kind) => {
      $(`btn-dl-${kind}`).addEventListener("click", () => {
        if (!state.currentRunId) return;
        window.open(`/api/runs/${state.currentRunId}/download/${kind}`, "_blank");
      });
    });
  }

  // ── Boot Sequence ───────────────────────────────────────────────────────
  window.addEventListener("DOMContentLoaded", async () => {
    applyTheme(localStorage.getItem("optobind_theme") || "dark");

    const molViews = window.OptoBindMolViews.createMolViews({
      state,
      apiFetch,
      showToast,
      switchTab,
      loadWorkspace,
    });
    activeMolViews = molViews;

    bindEvents(molViews);
    await loadWorkspace();
    await molViews.loadRunsList();

    // Précharger la cible de référence dans le constructeur 3D
    try {
      const targets = state.workspace?.targets || [];
      const preferred =
        targets.find((t) => t.name === "1a1l_metal_site.pdb") ||
        targets.find((t) => t.name === "zn2+_1a1l_auto.pdb") ||
        targets.find((t) => t.name === "zn2+_site.pdb");
      if (preferred) {
        const prev = await apiFetch(`/api/pdb/preview?path=${encodeURIComponent(preferred.path)}`);
        molViews.renderBuilderStructure(prev.pdb_text, prev.format, prev.filename);
      }
    } catch {
      // Ignore si absent
    }
  });
})();
