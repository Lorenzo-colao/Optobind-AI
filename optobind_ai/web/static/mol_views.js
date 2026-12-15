/* ============================================================================
   OptoBind Studio — Mol* WebGL2 Engine, PDB Target Builder & Results Inspector
   ============================================================================ */

(() => {
  "use strict";

  const METALS = [
    "ZN", "CA", "MG", "FE", "FE2", "FE3", "CU", "CU1", "MN", "NI", "CO", "CD",
    "NA", "K", "HG", "PT", "AU", "MO", "SR", "BA", "LA", "GD", "EU", "TB", "PB", "V", "W",
  ];
  const METAL_SET = new Set(METALS);
  const METAL_DISPLAY = {
    ZN: "Zn²⁺", CA: "Ca²⁺", MG: "Mg²⁺", FE: "Fe²⁺", FE2: "Fe²⁺", FE3: "Fe³⁺",
    CU: "Cu²⁺", CU1: "Cu⁺", MN: "Mn²⁺", NI: "Ni²⁺", CO: "Co²⁺", CD: "Cd²⁺",
    NA: "Na⁺", K: "K⁺", HG: "Hg²⁺", PT: "Pt²⁺", AU: "Au⁺", MO: "Mo⁶⁺",
    SR: "Sr²⁺", BA: "Ba²⁺", LA: "La³⁺", GD: "Gd³⁺", EU: "Eu³⁺", TB: "Tb³⁺", PB: "Pb²⁺",
  };
  const WATER_SET = new Set(["HOH", "WAT", "DOD", "TIP"]);

  const $ = (id) => document.getElementById(id);

  function parseNum(v) {
    if (v === null || v === undefined) return -Infinity;
    const s = String(v).replace("%", "").replace("Å", "").trim();
    if (!s || s === "N/A" || s === "None" || s === "—") return -Infinity;
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : -Infinity;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getThemeBgHex() {
    return document.documentElement.getAttribute("data-theme") === "light" ? 0xf4f7fa : 0x0c141f;
  }

  function getThemeBgCss() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "#f4f7fa" : "#0c141f";
  }

  function detectEntitiesFromText(text, format = "pdb") {
    const metals = [];
    const ligands = [];
    const polymerResidues = new Set();
    const seenMetal = new Set();
    const seenLig = new Set();

    if (!text) return { metals, ligands, polymerCount: 0 };

    const lines = text.split(/\r?\n/);
    if (format === "pdb") {
      for (const line of lines) {
        if (line.startsWith("ATOM  ")) {
          const chain = (line.slice(21, 22) || "A").trim() || "A";
          const resSeq = line.slice(22, 26).trim();
          polymerResidues.add(`${chain}:${resSeq}`);
        } else if (line.startsWith("HETATM")) {
          const resn = line.slice(17, 20).trim().toUpperCase();
          const chain = (line.slice(21, 22) || "A").trim() || "A";
          const seqId = parseInt(line.slice(22, 26).trim(), 10);
          const elem = line.slice(76, 78).trim().toUpperCase();
          if (!resn || WATER_SET.has(resn)) continue;
          const key = `${resn}:${chain}:${seqId}`;
          if (METAL_SET.has(resn) || METAL_SET.has(elem)) {
            if (!seenMetal.has(key)) {
              seenMetal.add(key);
              metals.push({ auth_comp_id: resn, auth_asym_id: chain, auth_seq_id: Number.isFinite(seqId) ? seqId : undefined });
            }
          } else if (!seenLig.has(key)) {
            seenLig.add(key);
            ligands.push({ auth_comp_id: resn, auth_asym_id: chain, auth_seq_id: Number.isFinite(seqId) ? seqId : undefined });
          }
        }
      }
    } else {
      // Fallback léger pour mmCIF : détection HETATM
      for (const line of lines) {
        if (line.startsWith("ATOM ")) {
          const parts = line.trim().split(/\s+/);
          if (parts.length > 8) polymerResidues.add(`${parts[6]}:${parts[8]}`);
        } else if (line.startsWith("HETATM ")) {
          const parts = line.trim().split(/\s+/);
          const elem = (parts[2] || "").toUpperCase();
          const resn = (parts[5] || "").toUpperCase();
          const chain = parts[6] || "A";
          const seqId = parseInt(parts[8], 10);
          if (!resn || WATER_SET.has(resn)) continue;
          const key = `${resn}:${chain}:${seqId}`;
          if (METAL_SET.has(resn) || METAL_SET.has(elem)) {
            if (!seenMetal.has(key)) {
              seenMetal.add(key);
              metals.push({ auth_comp_id: resn, auth_asym_id: chain, auth_seq_id: Number.isFinite(seqId) ? seqId : undefined });
            }
          } else if (!seenLig.has(key)) {
            seenLig.add(key);
            ligands.push({ auth_comp_id: resn, auth_asym_id: chain, auth_seq_id: Number.isFinite(seqId) ? seqId : undefined });
          }
        }
      }
    }

    return { metals, ligands, polymerCount: polymerResidues.size };
  }

  function createMolstarController({ key, stageId, canvasId }) {
    const ctrl = {
      key,
      stageId,
      canvasId,
      viewer: null,
      initPromise: null,
      pendingLoad: null,
      loadToken: 0,
      showBonds: true,
      spinning: false,
      controlsOpen: false,
      surfaceRefs: [],
      interactionsRefs: [],
      entities: { metals: [], ligands: [], polymerCount: 0 },
      lastOpts: null,
      resizeBound: false,
    };

    function getToolBtn(action) {
      return document.querySelector(`.mol-tool-btn[data-viewer="${key}"][data-mol-action="${action}"]`);
    }

    function applyBestStudioProps(plugin) {
      try {
        const c3d = plugin?.canvas3d;
        if (!c3d) return;
        const curPP = c3d.props?.postprocessing || {};
        const curOutline = curPP.outline?.params || {};
        const curOcc = curPP.occlusion?.params || {};
        const curSmaa = curPP.antialiasing?.name === "smaa" ? curPP.antialiasing.params : {};

        c3d.setProps({
          renderer: {
            backgroundColor: getThemeBgHex(),
          },
          camera: {
            helper: { axes: { name: "off", params: {} } },
          },
          postprocessing: {
            occlusion: {
              name: "on",
              params: {
                ...curOcc,
                samples: 32,
                radius: 5,
                bias: 0.85,
              },
            },
            outline: {
              name: "on",
              params: {
                ...curOutline,
                scale: 1,
                threshold: 0.33,
                includeTransparent: true,
              },
            },
            antialiasing: {
              name: "smaa",
              params: curSmaa,
            },
          },
        });
      } catch {
        // Fallback gracieux si le GPU limite un effet post-processing
      }
    }

    async function ensure() {
      if (ctrl.viewer) return ctrl.viewer;
      if (ctrl.initPromise) return ctrl.initPromise;

      const canvasEl = $(canvasId);
      const stageEl = $(stageId);
      if (!canvasEl || typeof window.molstar === "undefined") return null;

      ctrl.initPromise = (async () => {
        const viewer = await window.molstar.Viewer.create(canvasEl, {
          layoutIsExpanded: false,
          layoutShowControls: false,
          layoutShowRemoteState: false,
          layoutShowSequence: true,
          layoutShowLog: false,
          layoutShowLeftPanel: false,
          collapseLeftPanel: true,
          collapseRightPanel: false,
          viewportShowReset: true,
          viewportShowScreenshotControls: true,
          viewportShowControls: true,
          viewportShowExpand: true,
          viewportShowToggleFullscreen: true,
          viewportShowSettings: true,
          viewportShowSelectionMode: true,
          viewportShowAnimation: false,
          viewportShowTrajectoryControls: false,
          viewportBackgroundColor: getThemeBgCss(),
          transparency: "wboit",
          powerPreference: "high-performance",
          illumination: false,
        });

        ctrl.viewer = viewer;
        applyBestStudioProps(viewer.plugin);

        // Mettre la rotation en pause dès que l'utilisateur saisit la scène
        canvasEl.addEventListener("pointerdown", () => {
          if (ctrl.spinning) setSpin(false);
        });

        if (!ctrl.resizeBound && typeof ResizeObserver !== "undefined" && stageEl) {
          ctrl.resizeBound = true;
          const ro = new ResizeObserver(() => {
            if (ctrl.viewer && canvasEl.offsetWidth > 20 && canvasEl.offsetHeight > 20) {
              ctrl.viewer.handleResize();
            }
          });
          ro.observe(stageEl);
        }

        return viewer;
      })();

      try {
        return await ctrl.initPromise;
      } finally {
        ctrl.initPromise = null;
      }
    }

    function getCurrentStructure() {
      const structs = ctrl.viewer?.plugin?.managers?.structure?.hierarchy?.current?.structures;
      return structs && structs.length ? structs[0] : null;
    }

    function getPolymerComponents() {
      const st = getCurrentStructure();
      if (!st) return [];
      const poly = (st.components || []).filter((c) => {
        const keyStr = String(c.key || c.cell?.obj?.label || "").toLowerCase();
        return keyStr.includes("polymer");
      });
      return poly.length ? poly : (st.components || []);
    }

    async function deleteRefs(refs) {
      const plugin = ctrl.viewer?.plugin;
      if (!plugin || !refs.length) return;
      const update = plugin.state.data.build();
      let hasWork = false;
      refs.forEach((ref) => {
        if (ref && plugin.state.data.cells.has(ref)) {
          update.delete(ref);
          hasWork = true;
        }
      });
      if (hasWork) {
        try { await update.commit(); } catch { /* ignore */ }
      }
    }

    async function syncInteractionsLayer() {
      const plugin = ctrl.viewer?.plugin;
      const st = getCurrentStructure();
      if (!plugin || !st) return;

      await deleteRefs(ctrl.interactionsRefs);
      ctrl.interactionsRefs = [];

      if (ctrl.showBonds) {
        try {
          const repr = await plugin.builders.structure.representation.addRepresentation(st.cell, {
            type: "interactions",
            typeParams: {
              sizeFactor: 0.28,
            },
          });
          if (repr?.ref) ctrl.interactionsRefs.push(repr.ref);
        } catch {
          // Ignore si aucune interaction calculable
        }
      }

      const btn = getToolBtn("toggle-bonds");
      if (btn) btn.classList.toggle("active", ctrl.showBonds);
    }

    async function setSurface(show) {
      const plugin = ctrl.viewer?.plugin;
      if (!plugin) return;
      await deleteRefs(ctrl.surfaceRefs);
      ctrl.surfaceRefs = [];

      if (show) {
        const comps = getPolymerComponents();
        for (const comp of comps) {
          try {
            const repr = await plugin.builders.structure.representation.addRepresentation(comp.cell, {
              type: "molecular-surface",
              typeParams: {
                alpha: 0.34,
              },
            });
            if (repr?.ref) ctrl.surfaceRefs.push(repr.ref);
          } catch {
            // Ignore
          }
        }
      }
    }

    async function applyColorTheme(mode, allowPlddt = true) {
      const plugin = ctrl.viewer?.plugin;
      const comps = getPolymerComponents();
      if (!plugin || !comps.length) return;

      let themeName = "chain-id";
      if (mode === "plddt") {
        themeName = allowPlddt ? "plddt-confidence" : "chain-id";
      } else if (mode === "spectrum") {
        themeName = "sequence-id";
      } else if (mode === "illustrative") {
        themeName = "illustrative";
      } else {
        themeName = "chain-id";
      }

      try {
        await plugin.managers.structure.component.updateRepresentationsTheme(comps, {
          color: themeName,
        });
      } catch {
        if (themeName === "plddt-confidence") {
          try {
            await plugin.managers.structure.component.updateRepresentationsTheme(comps, {
              color: "chain-id",
            });
          } catch { /* ignore */ }
        }
      }
    }

    async function applyPolymerRepr(reprMode, colorMode, allowPlddt) {
      const plugin = ctrl.viewer?.plugin;
      const comps = getPolymerComponents();
      if (!plugin || !comps.length) return;

      const targetType = reprMode === "sticks" ? "ball-and-stick" : "cartoon";
      const toDelete = [];
      for (const comp of comps) {
        for (const r of comp.representations || []) {
          const rName = r.cell?.transform?.params?.type?.name;
          if (rName === "cartoon" || rName === "ball-and-stick") {
            toDelete.push(r.cell.transform.ref);
          }
        }
      }
      await deleteRefs(toDelete);

      for (const comp of comps) {
        try {
          await plugin.builders.structure.representation.addRepresentation(comp.cell, {
            type: targetType,
          });
        } catch { /* ignore */ }
      }
      await applyColorTheme(colorMode, allowPlddt);
    }

    async function load(pdbText, format = "pdb", opts = {}) {
      if (!pdbText) return;
      ctrl.lastOpts = { pdbText, format, opts };

      const canvasEl = $(canvasId);
      // Initialisation paresseuse : attendre que l'onglet soit visible pour éviter un WebGL 0×0
      if (!canvasEl || canvasEl.offsetWidth < 20 || canvasEl.offsetHeight < 20) {
        ctrl.pendingLoad = { pdbText, format, opts };
        return;
      }
      ctrl.pendingLoad = null;

      const myToken = ++ctrl.loadToken;
      const viewer = await ensure();
      if (!viewer || myToken !== ctrl.loadToken) return;

      const plugin = viewer.plugin;
      ctrl.entities = detectEntitiesFromText(pdbText, format);

      const metalBtn = getToolBtn("focus-metal");
      if (metalBtn) {
        metalBtn.hidden = ctrl.entities.metals.length === 0;
        if (ctrl.entities.metals.length > 0) {
          const sym = ctrl.entities.metals[0].auth_comp_id;
          metalBtn.textContent = METAL_DISPLAY[sym] || sym;
        }
      }
      const ligBtn = getToolBtn("focus-ligand");
      if (ligBtn) ligBtn.hidden = ctrl.entities.ligands.length === 0;

      ctrl.surfaceRefs = [];
      ctrl.interactionsRefs = [];

      try {
        await plugin.clear();
        if (myToken !== ctrl.loadToken) return;

        const molFormat = format === "cif" ? "mmcif" : (format || "pdb");
        await viewer.loadStructureFromData(pdbText, molFormat, {
          dataLabel: opts.label || "structure",
        });
        if (myToken !== ctrl.loadToken) return;

        // Pour les très petits motifs isolés (<= 12 résidus), afficher aussi les bâtons all-atom
        if (ctrl.entities.polymerCount > 0 && ctrl.entities.polymerCount <= 12) {
          const comps = getPolymerComponents();
          for (const comp of comps) {
            try {
              await plugin.builders.structure.representation.addRepresentation(comp.cell, {
                type: "ball-and-stick",
                color: "element-symbol",
              });
            } catch { /* ignore */ }
          }
        } else if (opts.reprMode === "sticks") {
          await applyPolymerRepr("sticks", opts.colorMode || "chain", Boolean(opts.allowPlddt));
        }

        if (opts.colorMode) {
          await applyColorTheme(opts.colorMode, Boolean(opts.allowPlddt));
        }

        if (opts.showSurface) {
          await setSurface(true);
        }

        await syncInteractionsLayer();
        syncBackground();
        viewer.handleResize();
      } catch (err) {
        console.warn("[Mol*]", err);
      }
    }

    async function flushPending() {
      const canvasEl = $(canvasId);
      if (!canvasEl || canvasEl.offsetWidth < 20) return;
      if (ctrl.pendingLoad) {
        const { pdbText, format, opts } = ctrl.pendingLoad;
        ctrl.pendingLoad = null;
        await load(pdbText, format, opts);
      } else if (ctrl.viewer) {
        ctrl.viewer.handleResize();
      }
    }

    async function focusSchemaElements(elements) {
      if (!ctrl.viewer || !elements) return;
      const plugin = ctrl.viewer.plugin;
      try {
        await ctrl.viewer.structureInteractivity({ elements, action: "select" });
        const entries = [...plugin.managers.structure.selection.entries.values()];
        let loci = null;
        for (const entry of entries) {
          if (entry.selection && entry.selection.elements && entry.selection.elements.length > 0) {
            loci = entry.selection;
            break;
          }
        }
        plugin.managers.interactivity.lociSelects.deselectAll();
        if (loci) {
          plugin.managers.structure.focus.setFromLoci(loci);
          plugin.managers.camera.focusLoci(loci, { durationMs: 420 });
        }
      } catch (err) {
        console.warn("[Mol* focus]", err);
      }
    }

    function focusAll() {
      if (!ctrl.viewer) return;
      const plugin = ctrl.viewer.plugin;
      try {
        plugin.managers.structure.focus.clear();
        plugin.managers.camera.reset(undefined, 380);
      } catch { /* ignore */ }
    }

    function focusMetal(specific = null) {
      if (specific) {
        const el = {};
        if (specific.resn) el.auth_comp_id = specific.resn;
        if (specific.chain) el.auth_asym_id = specific.chain;
        if (Number.isFinite(specific.resi)) el.auth_seq_id = specific.resi;
        focusSchemaElements(el);
        return;
      }
      if (ctrl.entities.metals.length) {
        const m = ctrl.entities.metals[0];
        focusSchemaElements({
          auth_comp_id: m.auth_comp_id,
          auth_asym_id: m.auth_asym_id,
          ...(m.auth_seq_id !== undefined ? { auth_seq_id: m.auth_seq_id } : {}),
        });
      }
    }

    function focusLigand(specific = null) {
      if (specific) {
        const el = {};
        if (specific.resn) el.auth_comp_id = specific.resn;
        if (specific.chain) el.auth_asym_id = specific.chain;
        if (Number.isFinite(specific.resi)) el.auth_seq_id = specific.resi;
        focusSchemaElements(el);
        return;
      }
      if (ctrl.entities.ligands.length) {
        const l = ctrl.entities.ligands[0];
        focusSchemaElements({
          auth_comp_id: l.auth_comp_id,
          auth_asym_id: l.auth_asym_id,
          ...(l.auth_seq_id !== undefined ? { auth_seq_id: l.auth_seq_id } : {}),
        });
      }
    }

    function setSpin(active) {
      ctrl.spinning = active;
      const c3d = ctrl.viewer?.plugin?.canvas3d;
      if (c3d) {
        c3d.setProps({
          trackball: {
            animate: active
              ? { name: "spin", params: { speed: 0.08 } }
              : { name: "off", params: {} },
          },
        });
      }
      const btn = getToolBtn("toggle-spin");
      if (btn) btn.classList.toggle("active", active);
    }

    function toggleControls() {
      const plugin = ctrl.viewer?.plugin;
      if (!plugin) return;
      ctrl.controlsOpen = !plugin.layout.state.showControls;
      plugin.layout.updateProps({ showControls: ctrl.controlsOpen });
      const stageEl = $(stageId);
      if (stageEl) stageEl.classList.toggle("mol-controls-open", ctrl.controlsOpen);
      const btn = getToolBtn("toggle-controls");
      if (btn) btn.classList.toggle("active", ctrl.controlsOpen);
    }

    function syncBackground() {
      const c3d = ctrl.viewer?.plugin?.canvas3d;
      if (!c3d) return;
      try {
        c3d.setProps({ renderer: { backgroundColor: getThemeBgHex() } });
      } catch { /* ignore */ }
    }

    function handleAction(action) {
      if (action === "focus-all") focusAll();
      else if (action === "focus-metal") focusMetal();
      else if (action === "focus-ligand") focusLigand();
      else if (action === "toggle-bonds") {
        ctrl.showBonds = !ctrl.showBonds;
        syncInteractionsLayer();
      } else if (action === "toggle-spin") {
        setSpin(!ctrl.spinning);
      } else if (action === "toggle-controls") {
        toggleControls();
      }
    }

    return {
      ctrl,
      load,
      flushPending,
      focusAll,
      focusMetal,
      focusLigand,
      setSurface,
      applyColorTheme,
      applyPolymerRepr,
      syncBackground,
      handleAction,
    };
  }

  function createMolViews(ctx) {
    const { state, apiFetch, showToast, switchTab, loadWorkspace } = ctx;

    const builder3D = createMolstarController({
      key: "builder",
      stageId: "builder-mol-stage",
      canvasId: "builder-mol-canvas",
    });

    const insp3D = createMolstarController({
      key: "insp",
      stageId: "insp-mol-stage",
      canvasId: "insp-mol-canvas",
    });

    // ── Mol* Renderers ────────────────────────────────────────────────────
    function renderBuilderStructure(pdbText, format = "pdb", filename = "") {
      if (!pdbText) return;
      state.builderPdbText = pdbText;
      state.builderFormat = format;
      const emptyEl = $("builder-mol-empty");
      if (emptyEl) emptyEl.hidden = true;
      if (filename && $("builder-viewer-filename")) {
        $("builder-viewer-filename").textContent = filename;
      }

      const styleMode = $("builder-style-select")?.value || "cartoon_sticks";
      builder3D.load(pdbText, format, {
        label: filename || "cible_pdb",
        reprMode: styleMode === "sticks" ? "sticks" : "cartoon",
        colorMode: "illustrative",
        allowPlddt: false,
        showSurface: styleMode === "surface",
      });
    }

    async function applyBuilderStyle() {
      const styleMode = $("builder-style-select")?.value || "cartoon_sticks";
      await builder3D.applyPolymerRepr(styleMode === "sticks" ? "sticks" : "cartoon", "illustrative", false);
      await builder3D.setSurface(styleMode === "surface");
    }

    function renderInspectorStructure(pdbText, format = "pdb") {
      if (!pdbText) return;
      state.inspPdbText = pdbText;
      state.inspFormat = format;
      const emptyEl = $("insp-mol-empty");
      if (emptyEl) emptyEl.hidden = true;

      const isPredicted = ($("insp-struct-kind")?.value || "predicted") === "predicted";
      const colorMode = $("insp-color-mode")?.value || "plddt";
      const reprMode = $("insp-repr-mode")?.value || "cartoon";

      const legendEl = $("insp-plddt-legend");
      if (legendEl) legendEl.hidden = !(colorMode === "plddt" && isPredicted);

      insp3D.load(pdbText, format, {
        label: state.selectedVariant?.variant_name || "variant_3d",
        reprMode,
        colorMode,
        allowPlddt: isPredicted,
        showSurface: Boolean(state.showSurface),
      });
    }

    async function applyInspectorColor() {
      const isPredicted = ($("insp-struct-kind")?.value || "predicted") === "predicted";
      const colorMode = $("insp-color-mode")?.value || "plddt";
      const legendEl = $("insp-plddt-legend");
      if (legendEl) legendEl.hidden = !(colorMode === "plddt" && isPredicted);
      await insp3D.applyColorTheme(colorMode, isPredicted);
    }

    async function applyInspectorRepr() {
      const isPredicted = ($("insp-struct-kind")?.value || "predicted") === "predicted";
      const colorMode = $("insp-color-mode")?.value || "plddt";
      const reprMode = $("insp-repr-mode")?.value || "cartoon";
      await insp3D.applyPolymerRepr(reprMode, colorMode, isPredicted);
    }

    async function applyInspectorSurface() {
      await insp3D.setSurface(Boolean(state.showSurface));
    }

    function handleViewerToolbarAction(viewerKey, action) {
      if (viewerKey === "builder") builder3D.handleAction(action);
      else insp3D.handleAction(action);
    }

    function onTabActivated(tabName) {
      setTimeout(() => {
        if (tabName === "builder") builder3D.flushPending();
        if (tabName === "results") insp3D.flushPending();
      }, 45);
    }

    function syncViewerThemes() {
      builder3D.syncBackground();
      insp3D.syncBackground();
    }

    // ── PDB Target Builder ────────────────────────────────────────────────
    async function inspectPdbSource() {
      const src = $("pdb-source-input").value.trim();
      if (!src) return;
      const btn = $("btn-inspect-pdb");
      btn.disabled = true;
      btn.textContent = "Analyse...";

      try {
        const data = await apiFetch("/api/pdb/inspect", {
          method: "POST",
          body: { source: src },
        });
        state.inspectedInfo = data;
        state.selectedMetalId = data.metals?.[0]?.id || null;
        state.selectedLigandId = data.ligands?.[0]?.id || null;

        const badge = $("inspect-summary-badge");
        badge.className = "pill pill-accent";
        badge.textContent = `${data.chains.length} ch · ${data.metals.length} métaux · ${data.ligands.length} lig`;

        renderEntityList();
        renderBuilderStructure(data.pdb_text, "pdb", `${src} (brut)`);

        const cleanSlug = src.split("/").pop().replace(/\.(pdb|cif|mmcif)$/i, "").toLowerCase();
        $("builder-out-name").value = `${cleanSlug}_${state.builderMode}.pdb`;
      } catch (err) {
        showToast(`Inspection échouée : ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = "Inspecter";
      }
    }

    function renderEntityList() {
      const listEl = $("builder-entity-list");
      const info = state.inspectedInfo;
      if (!info || !listEl) return;
      listEl.innerHTML = "";

      if (state.builderMode === "metal_site") {
        if (!info.metals.length) {
          listEl.innerHTML = `<div class="empty-inline" style="color:var(--status-fail);">Aucun ion métallique détecté. Basculez vers « Poche Ligand » ou « Domaine Cible ».</div>`;
          return;
        }
        info.metals.forEach((m) => {
          const div = document.createElement("div");
          div.className = `entity-item ${state.selectedMetalId === m.id ? "selected" : ""}`;
          const coordSummary = (m.coordinating_residues || []).map((c) => `${c.res_name}${c.res_seq}`).join(", ");
          div.innerHTML = `
            <div>
              <div class="mono" style="font-weight:600;color:var(--text-primary);font-size:12.5px;">${escapeHtml(m.id)} · ${escapeHtml(m.geometry)}</div>
              <div class="text-muted" style="font-size:11.5px;">${escapeHtml(coordSummary || "Aucun résidu coordinant proche")}</div>
            </div>
            <span class="pill pill-accent mono">${m.n_coordinating} liaisons</span>
          `;
          div.addEventListener("click", () => {
            state.selectedMetalId = m.id;
            renderEntityList();
            const parts = String(m.id || "").split(":");
            if (parts.length === 3) {
              builder3D.focusMetal({ resn: parts[0], chain: parts[1], resi: parseInt(parts[2], 10) });
            } else {
              builder3D.focusMetal();
            }
          });
          listEl.appendChild(div);
        });
      } else if (state.builderMode === "ligand_pocket") {
        if (!info.ligands.length) {
          listEl.innerHTML = `<div class="empty-inline" style="color:var(--status-warn);">Aucun ligand organique détecté dans cette structure.</div>`;
          return;
        }
        info.ligands.forEach((l) => {
          const div = document.createElement("div");
          div.className = `entity-item ${state.selectedLigandId === l.id ? "selected" : ""}`;
          div.innerHTML = `
            <div>
              <div class="mono" style="font-weight:600;color:var(--text-primary);font-size:12.5px;">${escapeHtml(l.id)} (${l.n_heavy_atoms} atomes)</div>
              <div class="text-muted" style="font-size:11.5px;">Poche : ${escapeHtml((l.pocket_residues || []).slice(0, 5).join(", "))}</div>
            </div>
            <span class="pill pill-neutral mono">${l.n_pocket_residues} rés.</span>
          `;
          div.addEventListener("click", () => {
            state.selectedLigandId = l.id;
            renderEntityList();
            const parts = String(l.id || "").split(":");
            if (parts.length === 3) {
              builder3D.focusLigand({ resn: parts[0], chain: parts[1], resi: parseInt(parts[2], 10) });
            } else {
              builder3D.focusLigand();
            }
          });
          listEl.appendChild(div);
        });
      } else {
        (info.chains || []).forEach((c) => {
          const div = document.createElement("div");
          const isSel = $("binder-chain-input").value.trim().toUpperCase() === c.chain;
          div.className = `entity-item ${isSel ? "selected" : ""}`;
          div.innerHTML = `
            <div>
              <div class="mono" style="font-weight:600;color:var(--text-primary);font-size:12.5px;">Chaîne ${escapeHtml(c.chain)} (${escapeHtml(c.residue_range)})</div>
              <div class="mono text-muted" style="font-size:11px;">${escapeHtml(c.sequence_preview)}</div>
            </div>
            <span class="pill pill-neutral mono">${c.n_residues} AA</span>
          `;
          div.addEventListener("click", () => {
            $("binder-chain-input").value = c.chain;
            renderEntityList();
          });
          listEl.appendChild(div);
        });
      }
    }

    async function buildTargetPdb() {
      const src = $("pdb-source-input").value.trim();
      if (!src) {
        showToast("Indiquez une source PDB ou UniProt.");
        return;
      }
      const btn = $("btn-build-pdb");
      btn.disabled = true;
      btn.textContent = "Synthèse 3D en cours...";

      try {
        const rawAnchors = parseInt($("pocket-max-anchors")?.value, 10);
        const isBiosensor = Boolean($("builder-biosensor-toggle")?.checked);
        const payload = {
          source: src,
          mode: state.builderMode,
          output_name: $("builder-out-name").value.trim(),
          metal_id: state.selectedMetalId,
          ligand_id: state.selectedLigandId,
          reporter_ligand: isBiosensor ? $("reporter-ligand-input").value.trim() : "",
          reporter_distance: parseFloat($("reporter-dist-input").value) || 6.8,
          pocket_cutoff: parseFloat($("pocket-cutoff-input")?.value) || 4.5,
          max_anchor_residues: Number.isFinite(rawAnchors) ? rawAnchors : 4,
          target_chain: $("binder-chain-input").value.trim(),
          residue_range: $("binder-range-input").value.trim(),
          min_length: parseInt($("builder-min-len").value, 10) || 105,
          max_length: parseInt($("builder-max-len").value, 10) || 130,
        };

        const res = await apiFetch("/api/pdb/build", { method: "POST", body: payload });
        state.lastBuiltTarget = res;

        $("build-result-card").hidden = false;
        $("built-contigs-output").value = res.recommended_contigs;
        if ($("built-file-tag")) $("built-file-tag").textContent = res.output_pdb;

        renderBuilderStructure(res.pdb_text, "pdb", res.output_pdb);
        renderGapDiagnostics(res);
        await loadWorkspace();
        showToast(`Cible générée : ${res.output_pdb}`);
      } catch (err) {
        showToast(`Erreur de génération : ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = "Générer la cible PDB & synthétiser les contigs";
      }
    }

    function renderGapDiagnostics(res) {
      const geomBadge = $("builder-geom-badge");
      const wrap = $("builder-gap-table-wrap");
      if (res.coordination_info && res.coordination_info.geometry) {
        geomBadge.textContent = `${res.coordination_info.metal} · ${res.coordination_info.geometry} · Angle moyen ${res.coordination_info.mean_angle_deg}°`;
      } else {
        geomBadge.textContent = `Mode : ${res.mode}`;
      }

      const gaps = res.gap_analysis || [];
      if (!gaps.length) {
        wrap.innerHTML = `<div class="mono text-secondary">Contig : ${escapeHtml(res.recommended_contigs)}</div>`;
        return;
      }

      const rows = gaps
        .map(
          (g) => `<tr>
          <td class="mono" style="color:var(--text-primary);">${escapeHtml(g.from)} → ${escapeHtml(g.to)}</td>
          <td class="mono num">${g.ca_distance_angstrom} Å</td>
          <td>${g.contiguous ? '<span class="pill pill-pass">Peptidique</span>' : '<span class="pill pill-neutral">Disjoint 3D</span>'}</td>
          <td class="mono" style="color:var(--status-pass);">${escapeHtml(g.inserted_loop)}</td>
        </tr>`
        )
        .join("");

      wrap.innerHTML = `<table class="data-table">
        <thead>
          <tr>
            <th>Segment motif</th>
            <th class="num">Distance Cα–Cα</th>
            <th>Continuité</th>
            <th>Boucle insérée</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>`;
    }

    // ── Results Explorer & Molecular Inspector ────────────────────────────
    function switchInspectorSubtab(name) {
      document.querySelectorAll(".subtab").forEach((b) => {
        const active = b.dataset.subtab === name;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      document.querySelectorAll(".subtab-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `subtab-${name}`);
      });
      if (name === "3d") {
        setTimeout(() => {
          insp3D.flushPending();
        }, 40);
      }
    }

    async function loadRunsList(preferredRunId = null) {
      try {
        const data = await apiFetch("/api/runs");
        state.runs = data.runs || [];
        renderOverviewRunsTable(state.runs);

        const sel = $("runs-select");
        sel.innerHTML = "";
        if (!state.runs.length) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "Aucune campagne disponible";
          sel.appendChild(opt);
          return;
        }

        let targetId = preferredRunId || state.currentRunId;
        if (!targetId) {
          const gpuRun = state.runs.find((r) => r.origin.includes("Colab") && r.n_validated > 0);
          targetId = gpuRun ? gpuRun.run_id : state.runs[0].run_id;
        }

        state.runs.forEach((r) => {
          const opt = document.createElement("option");
          opt.value = r.run_id;
          opt.textContent = `${r.run_id} · ${r.origin} (${r.n_validated} val · pLDDT ${r.best_plddt})`;
          sel.appendChild(opt);
        });

        if ([...sel.options].some((o) => o.value === targetId)) {
          sel.value = targetId;
        }
        await loadRunDetail(sel.value);
      } catch (err) {
        showToast(`Erreur lecture campagnes : ${err.message}`);
      }
    }

    function renderOverviewRunsTable(runs) {
      const tbody = $("ov-runs-tbody");
      if ($("ov-count-runs")) $("ov-count-runs").textContent = String(runs.length);
      const maxPlddt = runs.reduce((acc, r) => Math.max(acc, Number(r.best_plddt) || 0), 0);
      if ($("ov-best-plddt")) $("ov-best-plddt").textContent = maxPlddt > 0 ? maxPlddt.toFixed(1) : "—";

      if (!tbody) return;
      if (!runs.length) {
        tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">Aucune campagne exécutée pour le moment.</td></tr>`;
        return;
      }

      tbody.innerHTML = "";
      runs.slice(0, 8).forEach((r) => {
        const tr = document.createElement("tr");
        const originClass = r.origin.includes("Colab") ? "pill-accent" : "pill-neutral";
        tr.innerHTML = `
          <td class="mono" style="color:var(--text-primary);font-weight:500;">${escapeHtml(r.run_id)}</td>
          <td><span class="pill ${originClass}">${escapeHtml(r.origin)}</span></td>
          <td class="mono num">${r.n_total}</td>
          <td class="mono num">${r.n_validated}</td>
          <td class="mono num">${r.n_passed}</td>
          <td class="mono num">${r.best_plddt > 0 ? Number(r.best_plddt).toFixed(1) : "—"}</td>
          <td class="mono num" style="color:var(--text-primary);font-weight:600;">${r.best_score > 0 ? Number(r.best_score).toFixed(1) : "—"}</td>
          <td class="action-col"><button class="btn btn-secondary btn-sm" type="button">Analyser</button></td>
        `;
        tr.querySelector("button").addEventListener("click", async (ev) => {
          ev.stopPropagation();
          await openRunInResults(r.run_id);
        });
        tr.addEventListener("click", () => openRunInResults(r.run_id));
        tbody.appendChild(tr);
      });
    }

    async function openRunInResults(runId) {
      const sel = $("runs-select");
      if (sel && [...sel.options].some((o) => o.value === runId)) {
        sel.value = runId;
      }
      await loadRunDetail(runId);
      switchTab("results");
    }

    async function loadRunDetail(runId) {
      if (!runId) return;
      state.currentRunId = runId;
      try {
        const detail = await apiFetch(`/api/runs/${runId}`);
        state.currentRunData = detail;
        const s = detail.summary;

        $("kpi-origin").textContent = s.origin;
        $("kpi-total").textContent = String(s.n_total);
        $("kpi-passed").textContent = `${s.n_passed} / ${s.n_validated}`;
        $("kpi-plddt").textContent = s.best_plddt > 0 ? Number(s.best_plddt).toFixed(1) : "—";
        $("kpi-score").textContent = s.best_score > 0 ? `${Number(s.best_score).toFixed(1)} / 100` : "—";

        const mrmsds = (detail.variants || [])
          .map((v) => parseNum(v.motif_rmsd_angstrom))
          .filter((n) => n > 0 && Number.isFinite(n));
        $("kpi-mrmsd").textContent = mrmsds.length ? `${Math.min(...mrmsds).toFixed(2)} Å` : "—";

        renderVariantsTable();

        const firstValid = detail.variants.find((v) => v.has_predicted_pdb) || detail.variants[0];
        if (firstValid) selectVariant(firstValid);
      } catch (err) {
        showToast(`Erreur chargement ${runId} : ${err.message}`);
      }
    }

    function renderVariantsTable() {
      const tbody = $("variants-tbody");
      tbody.innerHTML = "";
      if (!state.currentRunData) return;

      document.querySelectorAll("#variants-table thead th[data-sort]").forEach((th) => {
        th.classList.toggle("sorted", th.dataset.sort === state.sortColumn);
      });

      let rows = [...state.currentRunData.variants];
      if (state.resultsFilter === "validated") {
        rows = rows.filter((r) => r.plddt_mean && r.plddt_mean !== "N/A");
      } else if (state.resultsFilter === "passed") {
        rows = rows.filter((r) => r.passed === "True");
      }
      if (state.resultsSearch) {
        const q = state.resultsSearch.toLowerCase();
        rows = rows.filter((r) => (r.variant_name || "").toLowerCase().includes(q));
      }

      const col = state.sortColumn;
      rows.sort((a, b) => {
        if (col === "variant_name" || col === "passed") {
          const cmp = String(a[col] || "").localeCompare(String(b[col] || ""));
          return state.sortDesc ? -cmp : cmp;
        }
        const na = parseNum(a[col]);
        const nb = parseNum(b[col]);
        return state.sortDesc ? nb - na : na - nb;
      });

      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">Aucun variant ne correspond aux filtres actifs.</td></tr>`;
        return;
      }

      rows.forEach((r) => {
        const tr = document.createElement("tr");
        if (state.selectedVariant && state.selectedVariant.variant_name === r.variant_name) {
          tr.classList.add("selected");
        }

        const shortName = (r.variant_name || "").replace(`${state.currentRunId}_`, "");
        let statusBadge = `<span class="pill pill-neutral">Pré-filtré</span>`;
        if (r.passed === "True") statusBadge = `<span class="pill pill-pass">PASS</span>`;
        else if (r.passed === "False") statusBadge = `<span class="pill pill-fail">FAIL</span>`;

        const scoreVal = parseNum(r.composite_score);
        const scorePct = scoreVal > 0 ? Math.min(100, Math.max(0, scoreVal)) : 0;
        const scoreHtml = scoreVal > 0
          ? `<span class="score-inline"><span class="score-bar"><i style="width:${scorePct}%"></i></span><span class="mono" style="color:var(--text-primary);font-weight:600;">${scoreVal.toFixed(1)}</span></span>`
          : `<span class="mono text-muted">—</span>`;

        const fmt = (v, suffix = "") => (v && v !== "N/A" ? `${v}${suffix}` : "—");
        const fmtFixed = (v, digits = 2, suffix = "") => {
          const n = parseNum(v);
          return Number.isFinite(n) && n > -Infinity ? `${n.toFixed(digits)}${suffix}` : "—";
        };

        tr.innerHTML = `
          <td class="mono" style="color:var(--text-primary);font-weight:500;">${escapeHtml(shortName)}</td>
          <td>${statusBadge}</td>
          <td class="num">${scoreHtml}</td>
          <td class="mono num">${fmtFixed(r.plddt_mean, 1)}</td>
          <td class="mono num">${fmtFixed(r.iptm, 2)}</td>
          <td class="mono num">${fmtFixed(r.motif_rmsd_angstrom, 2, " Å")}</td>
          <td class="mono num">${fmtFixed(r.rmsd_angstrom, 2, " Å")}</td>
          <td class="mono num">${fmt(r.n_metal_coord)}</td>
          <td class="mono num">${fmt(r.ligand_burial_pct)}</td>
        `;
        tr.addEventListener("click", () => selectVariant(r));
        tbody.appendChild(tr);
      });
    }

    function buildGaugeRow(label, rawVal, unit, pct, status, targetText, tickPct) {
      const clamped = Math.max(0, Math.min(100, pct));
      const tickHtml = tickPct !== null ? `<span class="gauge-tick" style="left:${tickPct}%;"></span>` : "";
      return `
        <div class="gauge-row">
          <div class="gauge-top">
            <span class="gauge-name">${escapeHtml(label)}</span>
            <span class="gauge-val mono">${escapeHtml(rawVal)}${unit}<span class="gauge-target">${escapeHtml(targetText)}</span></span>
          </div>
          <div class="gauge-track">
            <div class="gauge-fill ${status}" style="width:${clamped}%;"></div>
            ${tickHtml}
          </div>
        </div>
      `;
    }

    async function selectVariant(variant) {
      state.selectedVariant = variant;
      state.lastDnaResult = null;
      $("dna-output-meta").hidden = true;
      $("dna-output-box").hidden = true;
      $("btn-download-dna").hidden = true;
      $("btn-copy-dna").hidden = true;

      renderVariantsTable();

      const shortTitle = (variant.variant_name || "").replace(`${state.currentRunId}_`, "");
      $("insp-variant-title").textContent = shortTitle;
      $("insp-variant-title").title = variant.variant_name || "";
      $("insp-prot-seq").textContent = variant.sequence || "Séquence non disponible";

      const stBadge = $("insp-status-badge");
      stBadge.hidden = false;
      if (variant.passed === "True") {
        stBadge.className = "pill pill-pass";
        stBadge.textContent = "PASS";
      } else if (variant.passed === "False") {
        stBadge.className = "pill pill-fail";
        stBadge.textContent = "FAIL";
      } else {
        stBadge.className = "pill pill-neutral";
        stBadge.textContent = "Pré-filtré";
      }

      const rejBanner = $("insp-rejection-banner");
      if (String(variant.predicted_pdb || "").startsWith("EXCLUDED:")) {
        rejBanner.hidden = false;
        rejBanner.textContent = `Écarté par Smart Pre-Filter CPU : ${variant.predicted_pdb.replace("EXCLUDED:", "").trim()}`;
      } else {
        rejBanner.hidden = true;
      }

      // Quick strip under 3D viewer
      const qPlddt = parseNum(variant.plddt_mean);
      const qMrmsd = parseNum(variant.motif_rmsd_angstrom);
      $("insp-quick-strip").innerHTML = [
        ["pLDDT", qPlddt > 0 ? qPlddt.toFixed(1) : "—"],
        ["Motif RMSD", qMrmsd > 0 ? `${qMrmsd.toFixed(2)} Å` : "—"],
        ["Ligand enfoui", variant.ligand_burial_pct && variant.ligand_burial_pct !== "N/A" ? variant.ligand_burial_pct : "—"],
        ["Coord. métal", variant.n_metal_coord && variant.n_metal_coord !== "N/A" ? `${variant.n_metal_coord} liaisons` : "—"],
      ]
        .map(
          ([lbl, val]) => `<div class="quick-metric"><span class="quick-metric-lbl">${lbl}</span><span class="quick-metric-val mono">${escapeHtml(val)}</span></div>`
        )
        .join("");

      // Biophysical Threshold Gauges
      const plddt = parseNum(variant.plddt_mean);
      const plddtP = parseNum(variant.plddt_pocket);
      const mrmsd = parseNum(variant.motif_rmsd_angstrom);
      const rmsd = parseNum(variant.rmsd_angstrom);
      const burial = parseNum(variant.ligand_burial_pct);
      const sol = parseNum(variant.solubility_percent);

      const gaugesHtml = [];
      if (plddt > 0) {
        gaugesHtml.push(buildGaugeRow("Confiance globale (pLDDT)", plddt.toFixed(1), "", plddt, plddt >= 85 ? "pass" : plddt >= 65 ? "warn" : "fail", "cible ≥ 85", 85));
      }
      if (plddtP > 0) {
        gaugesHtml.push(buildGaugeRow("Confiance poche (pLDDT)", plddtP.toFixed(1), "", plddtP, plddtP >= 85 ? "pass" : plddtP >= 65 ? "warn" : "fail", "cible ≥ 85", 85));
      }
      if (mrmsd > 0) {
        const mPct = Math.max(8, 100 - (mrmsd / 6.0) * 100);
        gaugesHtml.push(buildGaugeRow("Précision motif (mRMSD)", mrmsd.toFixed(2), " Å", mPct, mrmsd <= 1.5 ? "pass" : mrmsd <= 2.5 ? "warn" : "fail", "cible ≤ 1.5 Å", 75));
      }
      if (rmsd > 0) {
        const rPct = Math.max(8, 100 - (rmsd / 12.0) * 100);
        gaugesHtml.push(buildGaugeRow("Stabilité squelette (RMSD)", rmsd.toFixed(2), " Å", rPct, rmsd <= 2.0 ? "pass" : rmsd <= 5.0 ? "warn" : "fail", "cible ≤ 2.0 Å", 83));
      }
      if (burial >= 0) {
        gaugesHtml.push(buildGaugeRow("Enfouissement fluorophore", burial.toFixed(1), "%", burial, burial >= 65 ? "pass" : burial >= 45 ? "warn" : "fail", "cible ≥ 65%", 65));
      }
      if (sol >= 0) {
        gaugesHtml.push(buildGaugeRow("Solubilité (Protein-Sol)", sol.toFixed(1), "%", sol, sol >= 60 ? "pass" : sol >= 45 ? "warn" : "fail", "cible ≥ 60%", 60));
      }
      const photoScore = parseNum(variant.photophysics_score);
      if (photoScore >= 0) {
        gaugesHtml.push(buildGaugeRow("Photophysique fluorophore (plan + H-bond)", photoScore.toFixed(1), " /100", photoScore, photoScore >= 70 ? "pass" : photoScore >= 45 ? "warn" : "fail", "cible ≥ 70", 70));
      }
      const swScore = parseNum(variant.allosteric_switch_score);
      if (swScore >= 0) {
        gaugesHtml.push(buildGaugeRow("Switch ON/OFF & Sélectivité", swScore.toFixed(1), " /100", swScore, swScore >= 60 ? "pass" : swScore >= 35 ? "warn" : "fail", "cible ≥ 60", 60));
      }
      const b2Score = parseNum(variant.boltz2_consensus_score);
      if (b2Score >= 0) {
        gaugesHtml.push(buildGaugeRow("Consensus Boltz-2 & Affinité (ΔG)", b2Score.toFixed(1), " /100", b2Score, b2Score >= 65 ? "pass" : b2Score >= 40 ? "warn" : "fail", "cible ≥ 65", 65));
      }

      $("insp-gauges-list").innerHTML = gaugesHtml.length
        ? gaugesHtml.join("")
        : `<div class="empty-inline">Ce variant n'a pas été replié sous Chai-1 (écarté au pré-filtre CPU).</div>`;

      // Secondary structure composition bar
      const hPct = Math.max(0, parseNum(variant.helix_pct));
      const bPct = Math.max(0, parseNum(variant.beta_pct));
      const cPct = Math.max(0, parseNum(variant.coil_pct));
      if (hPct + bPct + cPct > 0) {
        $("insp-ss-summary").textContent = `α ${hPct.toFixed(1)}% · β ${bPct.toFixed(1)}% · Coil ${cPct.toFixed(1)}%`;
        $("insp-ss-bar").innerHTML = `
          <span class="ss-helix" style="width:${hPct}%" title="Hélice α ${hPct.toFixed(1)}%"></span>
          <span class="ss-beta" style="width:${bPct}%" title="Feuillet β ${bPct.toFixed(1)}%"></span>
          <span class="ss-coil" style="width:${cPct}%" title="Boucles ${cPct.toFixed(1)}%"></span>
        `;
      } else {
        $("insp-ss-summary").textContent = "—";
        $("insp-ss-bar").innerHTML = "";
      }

      const specs = [
        ["Score Composite", `${variant.composite_score || "0.0"} / 100`],
        ["Confiance MPNN", variant.mpnn_score || "—"],
        ["pTM / ipTM", `${variant.ptm || "—"} / ${variant.iptm || "—"}`],
        ["PAE inter-chaînes", variant.pae_inter && variant.pae_inter !== "N/A" ? `${variant.pae_inter} Å` : "—"],
        ["ΔSASA / % Hydro", `${variant.delta_sasa || "—"} Å² · ${variant.hydrophobic_sasa_pct || "—"}`],
        ["Liaisons H (dens.)", `${variant.n_interface_hbonds || "0"} (${variant.hbond_density || "0"})`],
        ["Coordination métal", variant.metal_coord_details && variant.metal_coord_details !== "N/A" ? variant.metal_coord_details : "—"],
        ["Clashes / Rama", `${variant.n_steric_clashes || "—"} · ${variant.ramachandran_outliers_pct || "—"}`],
        ["pI / Charge pH 7.4", `${variant.pi || "—"} / ${variant.charge_ph7 || "—"}`],
        ["GRAVY / Masse", `${variant.gravy || "—"} / ${variant.mw_kda || "—"} kDa`],
        ["Cystéines libres", variant.n_unpaired_cys && variant.n_unpaired_cys !== "N/A" ? `${variant.n_unpaired_cys} (${variant.unpaired_cys_details || "-"})` : "—"],
        ["Polaires enfouis (BUNS)", variant.n_buns && variant.n_buns !== "N/A" ? `${variant.n_buns} (${variant.buns_details || "-"})` : "—"],
        ["Liabilities", variant.n_liabilities && variant.n_liabilities !== "N/A" ? `${variant.n_liabilities} (${variant.liabilities_details || "-"})` : "—"],
      ];
      if (variant.photophysics_score && variant.photophysics_score !== "N/A") {
        specs.push(
          ["Planarité / Torsion dye", `${variant.fluorophore_planarity_rmsd || "—"} Å · ${variant.fluorophore_twist_deg || "—"}°`],
          ["H-bonds phénolate / Score", `${variant.fluorophore_phenolate_hbonds || "0"} H-bonds · ${variant.photophysics_score}/100`],
        );
      }
      if (variant.target_reporter_dist_a && variant.target_reporter_dist_a !== "N/A") {
        specs.push(["Distance allostérique Cible ↔ Fluo", `${variant.target_reporter_dist_a} Å (cible 5–9 Å)`]);
      }
      if (variant.allosteric_switch_score && variant.allosteric_switch_score !== "N/A") {
        specs.push(
          ["Contraste ON/OFF (ΔBurial · ΔipTM · ΔPhoto)", `${variant.delta_burial_pct || "—"} · ${variant.delta_iptm_on_off || "—"} · ${variant.delta_photophysics_on_off || "—"}`],
          ["Amplitude poche Holo↔Apo", variant.holo_apo_pocket_rmsd && variant.holo_apo_pocket_rmsd !== "N/A" ? `${variant.holo_apo_pocket_rmsd} Å (Apo pLDDT ${variant.apo_plddt || "—"})` : "—"],
          [`Sélectivité (vs ${variant.offtarget_name && variant.offtarget_name !== "N/A" ? variant.offtarget_name : "leurre"})`, variant.selectivity_margin && variant.selectivity_margin !== "N/A" ? `ΔipTM ${variant.selectivity_margin} (off ${variant.offtarget_iptm || "—"})` : "—"],
        );
      }
      if (variant.boltz2_consensus_score && variant.boltz2_consensus_score !== "N/A") {
        const kdNum = parseNum(variant.boltz2_kd_um);
        const kdFmt = kdNum >= 0 ? (kdNum < 1.0 ? `${(kdNum * 1000).toFixed(1)} nM` : `${kdNum.toFixed(2)} µM`) : "—";
        const dgFmt = variant.boltz2_delta_g_kcal && variant.boltz2_delta_g_kcal !== "N/A" ? `${variant.boltz2_delta_g_kcal} kcal/mol` : "—";
        const pbFmt = variant.boltz2_bind_prob && variant.boltz2_bind_prob !== "N/A" ? `${(parseFloat(variant.boltz2_bind_prob) * 100).toFixed(0)}%` : "—";
        const ligD = variant.boltz2_ligand_shift_a && variant.boltz2_ligand_shift_a !== "N/A" ? `${variant.boltz2_ligand_shift_a} Å` : "—";
        const metD = variant.boltz2_metal_shift_a && variant.boltz2_metal_shift_a !== "N/A" ? `${variant.boltz2_metal_shift_a} Å` : "—";
        specs.push(
          ["Consensus Chai-1 ↔ Boltz-2", `RMSD ${variant.boltz2_chai_rmsd || "—"} Å · LigΔ ${ligD} · MetΔ ${metD}`],
          ["Confiance & Affinité Boltz-2", `ipTM ${variant.boltz2_iptm || "—"} · ${dgFmt} · Kd ${kdFmt} · P(bind) ${pbFmt}`],
        );
      }

      $("insp-spec-grid").innerHTML = specs
        .map(([dt, dd]) => `<div class="spec-item"><dt>${escapeHtml(dt)}</dt><dd class="mono">${escapeHtml(dd)}</dd></div>`)
        .join("");

      await loadVariantStructure3D();
    }

    async function loadVariantStructure3D() {
      if (!state.selectedVariant || !state.currentRunId) return;
      const kind = $("insp-struct-kind").value;
      const coordBadge = $("insp-coord-badge");
      try {
        const sdata = await apiFetch(
          `/api/runs/${state.currentRunId}/structure/${encodeURIComponent(state.selectedVariant.variant_name)}?kind=${kind}`
        );
        if (sdata.metal_coordination && sdata.metal_coordination.metals_count > 0) {
          coordBadge.hidden = false;
          const mSym = sdata.metal_coordination.metal_element || "";
          const mLabel = METAL_DISPLAY[mSym] || sdata.metal_coordination.metal_label || "Métal";
          coordBadge.textContent = `${mLabel} · ${sdata.metal_coordination.coordination_number} liaisons`;
        } else {
          coordBadge.hidden = true;
        }
        renderInspectorStructure(sdata.pdb_text, sdata.format);
      } catch {
        $("insp-mol-empty").hidden = false;
        coordBadge.hidden = true;
      }
    }

    async function optimizeSelectedDna() {
      if (!state.selectedVariant || !state.selectedVariant.sequence) {
        showToast("Sélectionnez un candidat disposant d'une séquence protéique.");
        return;
      }
      try {
        const res = await apiFetch("/api/dna/optimize", {
          method: "POST",
          body: {
            sequence: state.selectedVariant.sequence,
            variant_name: state.selectedVariant.variant_name,
            host: $("dna-host-select").value,
            add_his_tev: $("dna-his-tag").checked,
          },
        });
        state.lastDnaResult = res;
        $("dna-output-meta").hidden = false;
        $("dna-output-meta").textContent = `${res.dna_length_bp} pb · GC ${res.gc_percent}% · Sans sites BsaI/BbsI/EcoRI : ${res.restriction_sites_free ? "OUI" : "NON"}`;
        $("dna-output-box").hidden = false;
        $("dna-output-box").textContent = res.dna_sequence;
        $("btn-download-dna").hidden = false;
        $("btn-copy-dna").hidden = false;
      } catch (err) {
        showToast(`Erreur optimisation ADN : ${err.message}`);
      }
    }

    return {
      renderBuilderStructure,
      applyBuilderStyle,
      renderInspectorStructure,
      applyInspectorColor,
      applyInspectorRepr,
      applyInspectorSurface,
      handleViewerToolbarAction,
      onTabActivated,
      syncViewerThemes,
      inspectPdbSource,
      renderEntityList,
      buildTargetPdb,
      switchInspectorSubtab,
      loadRunsList,
      loadRunDetail,
      renderVariantsTable,
      selectVariant,
      loadVariantStructure3D,
      optimizeSelectedDna,
      openRunInResults,
    };
  }

  window.OptoBindMolViews = { createMolViews, parseNum };
})();
