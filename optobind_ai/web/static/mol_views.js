/* ============================================================================
   OptoBind Studio — 3Dmol WebGL Engine, PDB Target Builder & Results Inspector
   ============================================================================ */

(() => {
  "use strict";

  const METALS = ["ZN", "CA", "MG", "FE", "CU", "MN", "NI", "CO", "CD"];
  const METAL_SET = new Set(METALS);
  const DONOR_SET = new Set(["SG", "ND1", "NE2", "OD1", "OD2", "OE1", "OE2"]);
  const POLAR_ELEMS = new Set(["N", "O", "F", "S"]);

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

  function formatAtomReadout(atom, hasPlddt) {
    if (!atom) return "";
    const elem = (atom.elem || "").toUpperCase();
    const resn = (atom.resn || "").toUpperCase();
    const atomName = (atom.atom || "").trim();
    const chain = atom.chain ? `Ch.${atom.chain}` : "";
    if (METAL_SET.has(elem) || METAL_SET.has(resn)) {
      return `${resn || elem} ${atom.resi ?? ""} ${chain} · Ion métallique`.replace(/\s+/g, " ").trim();
    }
    if (atom.hetflag) {
      return `${resn || "LIG"} ${atom.resi ?? ""} · ${atomName || elem} (Ligand)`.replace(/\s+/g, " ").trim();
    }
    const plddtPart = hasPlddt && Number.isFinite(atom.b) && atom.b > 0 ? ` · pLDDT ${atom.b.toFixed(1)}` : "";
    return `${resn} ${atom.resi ?? ""} · ${atomName} (${chain || "A"})${plddtPart}`.replace(/\s+/g, " ").trim();
  }

  function createInteractiveController({ key, stageId, canvasId, hudId, defaultHint, onRestyle }) {
    const ctrl = {
      key,
      stageId,
      canvasId,
      hudId,
      defaultHint,
      onRestyle,
      viewer: null,
      model: null,
      hasPlddt: false,
      showBonds: true,
      showMetalDistances: false,
      measureMode: false,
      measureAnchor: null,
      measureShapes: [],
      measureLabels: [],
      interactionBonds: [],
      bondShapes: [],
      bondLabels: [],
      metalAtoms: [],
      ligandAtoms: [],
      focusedAtom: null,
      spinning: false,
      resizeBound: false,
    };

    function getToolBtn(action) {
      return document.querySelector(`.mol-tool-btn[data-viewer="${key}"][data-mol-action="${action}"]`);
    }

    function setHud(text, mode = "") {
      const el = $(hudId);
      if (!el) return;
      el.textContent = text || defaultHint;
      el.classList.toggle("is-active", mode === "active");
      el.classList.toggle("is-measure", mode === "measure");
    }

    function restoreIdleHud() {
      if (ctrl.measureMode) {
        if (ctrl.measureAnchor) {
          setHud(`Atome 1 : ${ctrl.measureAnchor.short} · cliquez un 2e atome`, "measure");
        } else {
          setHud("Mode mesure : cliquez 2 atomes pour mesurer (Å)", "measure");
        }
        return;
      }
      if (ctrl.focusedAtom) {
        setHud(`Focus : ${ctrl.focusedAtom.short} · double-clic pour vue complète`, "active");
        return;
      }
      setHud(defaultHint, "");
    }

    function ensure() {
      const canvasEl = $(canvasId);
      const stageEl = $(stageId);
      if (!canvasEl || typeof $3Dmol === "undefined") return null;

      if (!ctrl.viewer) {
        ctrl.viewer = $3Dmol.createViewer(canvasEl, {
          backgroundColor: "#0c141f",
          antialias: true,
        });

        // Arrêter la rotation douce dès que l'utilisateur saisit la molécule
        canvasEl.addEventListener("pointerdown", () => {
          if (ctrl.spinning) setSpin(false);
        });

        // Clic droit + glisser = DÉPLACER (pan/translate natif 3Dmol) au lieu de zoomer
        canvasEl.addEventListener("mousedown", (ev) => {
          if (ev.button === 2 && !ev.ctrlKey && ctrl.viewer) {
            ctrl.viewer.mouseButton = 2;
            canvasEl.classList.add("is-panning");
          }
        });
        window.addEventListener("mouseup", () => {
          canvasEl.classList.remove("is-panning");
        });
        canvasEl.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
        });

        // Molette avant (deltaY < 0) = ZOOM AVANT, molette arrière = DÉZOOM (comme Mol*)
        canvasEl.addEventListener(
          "wheel",
          (ev) => {
            if (!ctrl.viewer || !ctrl.viewer.scene) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (ctrl.spinning) setSpin(false);
            const delta = Math.max(-180, Math.min(180, ev.deltaY));
            const factor = Math.exp(-delta * 0.0014);
            ctrl.viewer.zoom(factor);
          },
          { capture: true, passive: false }
        );

        // Double-clic : retour fluide à la vue complète
        canvasEl.addEventListener("dblclick", () => {
          focusAll();
        });

        if (!ctrl.resizeBound) {
          ctrl.resizeBound = true;
          if (typeof ResizeObserver !== "undefined" && stageEl) {
            const ro = new ResizeObserver(() => {
              if (ctrl.viewer && canvasEl.offsetWidth > 20 && canvasEl.offsetHeight > 20) {
                ctrl.viewer.resize();
                ctrl.viewer.render();
              }
            });
            ro.observe(stageEl);
          }
          document.addEventListener("fullscreenchange", () => {
            if (ctrl.viewer) {
              setTimeout(() => {
                ctrl.viewer.resize();
                ctrl.viewer.render();
              }, 60);
            }
          });
        }
      } else {
        ctrl.viewer.resize();
      }
      return ctrl.viewer;
    }

    function clearBondGraphics() {
      if (!ctrl.viewer) return;
      ctrl.bondShapes.forEach((sh) => {
        try { ctrl.viewer.removeShape(sh); } catch { /* ignore */ }
      });
      ctrl.bondLabels.forEach((lbl) => {
        try { ctrl.viewer.removeLabel(lbl); } catch { /* ignore */ }
      });
      ctrl.bondShapes = [];
      ctrl.bondLabels = [];
    }

    function syncInteractionGraphics() {
      if (!ctrl.viewer) return;
      clearBondGraphics();

      if (ctrl.showBonds) {
        ctrl.interactionBonds.forEach((b) => {
          const sh = ctrl.viewer.addCylinder({
            start: { x: b.a.x, y: b.a.y, z: b.a.z },
            end: { x: b.b.x, y: b.b.y, z: b.b.z },
            radius: b.radius,
            dashed: true,
            dashLength: b.dashLength,
            gapLength: b.gapLength,
            color: b.color,
            fromCap: 1,
            toCap: 1,
          });
          ctrl.bondShapes.push(sh);

          if (ctrl.showMetalDistances && b.showLabel) {
            const lbl = ctrl.viewer.addLabel(`${b.dist.toFixed(2)} Å`, {
              position: { x: (b.a.x + b.b.x) / 2, y: (b.a.y + b.b.y) / 2, z: (b.a.z + b.b.z) / 2 },
              fontSize: 10,
              fontColor: "#eef5fa",
              backgroundColor: "#0d1722",
              backgroundOpacity: 0.88,
              borderColor: b.color,
              borderThickness: 1,
              inFront: true,
            });
            ctrl.bondLabels.push(lbl);
          }
        });
      }

      const bondsBtn = getToolBtn("toggle-bonds");
      if (bondsBtn) bondsBtn.classList.toggle("active", ctrl.showBonds);
      const distBtn = getToolBtn("toggle-dists");
      if (distBtn) distBtn.classList.toggle("active", ctrl.showMetalDistances);
      ctrl.viewer.render();
    }

    function drawMetalBonds() {
      if (!ctrl.viewer || !ctrl.model) return;
      const atoms = ctrl.model.selectedAtoms({});
      ctrl.metalAtoms = atoms.filter(
        (a) => METAL_SET.has((a.elem || "").toUpperCase()) || METAL_SET.has((a.resn || "").toUpperCase())
      );
      ctrl.ligandAtoms = atoms.filter((a) => {
        const resn = (a.resn || "").toUpperCase();
        const elem = (a.elem || "").toUpperCase();
        return a.hetflag && resn !== "HOH" && resn !== "WAT" && !METAL_SET.has(elem) && !METAL_SET.has(resn);
      });

      const protAtoms = atoms.filter((a) => !a.hetflag);
      const donorAtoms = protAtoms.filter((a) => DONOR_SET.has((a.atom || "").trim().toUpperCase()));
      const protPolarAtoms = protAtoms.filter((a) => POLAR_ELEMS.has((a.elem || "").toUpperCase()));
      const ligPolarAtoms = ctrl.ligandAtoms.filter((a) => POLAR_ELEMS.has((a.elem || "").toUpperCase()));

      ctrl.interactionBonds = [];
      const coordResKeys = new Set();
      const interactingPocketRes = new Map();

      // 1. Liaisons de coordination métal ↔ donneurs (CYS/HIS/ASP/GLU <= 3.0 Å)
      ctrl.metalAtoms.forEach((m) => {
        donorAtoms.forEach((d) => {
          const dist = Math.hypot(m.x - d.x, m.y - d.y, m.z - d.z);
          if (dist <= 3.0) {
            coordResKeys.add(`${d.chain}:${d.resi}`);
            interactingPocketRes.set(`${d.chain}:${d.resi}`, { chain: d.chain, resi: d.resi });
            ctrl.interactionBonds.push({
              kind: "metal",
              a: m,
              b: d,
              dist,
              color: "#22d3ee",
              radius: 0.095,
              dashLength: 0.22,
              gapLength: 0.14,
              showLabel: true,
            });
          }
        });
      });

      // 2. Liaisons hydrogène / contacts polaires Ligand ↔ Protéine (<= 3.5 Å)
      const seenLigPairs = new Set();
      ligPolarAtoms.forEach((la) => {
        protPolarAtoms.forEach((pa) => {
          const dist = Math.hypot(la.x - pa.x, la.y - pa.y, la.z - pa.z);
          if (dist >= 1.8 && dist <= 3.5) {
            const pairKey = `${la.serial}-${pa.serial}`;
            if (seenLigPairs.has(pairKey)) return;
            seenLigPairs.add(pairKey);
            interactingPocketRes.set(`${pa.chain}:${pa.resi}`, { chain: pa.chain, resi: pa.resi });
            ctrl.interactionBonds.push({
              kind: "hbond_ligand",
              a: la,
              b: pa,
              dist,
              color: "#fbbf24",
              radius: 0.085,
              dashLength: 0.20,
              gapLength: 0.14,
              showLabel: true,
            });
          }
        });
      });

      // 3. Liaisons H de 2e sphère autour des résidus coordinants (<= 3.3 Å)
      if (coordResKeys.size > 0) {
        const coordPolar = protPolarAtoms.filter(
          (a) => coordResKeys.has(`${a.chain}:${a.resi}`) && !["N", "O"].includes((a.atom || "").trim())
        );
        const seen2nd = new Set();
        coordPolar.forEach((ca) => {
          protPolarAtoms.forEach((pb) => {
            if (ca.chain === pb.chain && Math.abs(ca.resi - pb.resi) < 2) return;
            const dist = Math.hypot(ca.x - pb.x, ca.y - pb.y, ca.z - pb.z);
            if (dist >= 2.2 && dist <= 3.3) {
              const pairKey = `${Math.min(ca.serial, pb.serial)}-${Math.max(ca.serial, pb.serial)}`;
              if (seen2nd.has(pairKey)) return;
              seen2nd.add(pairKey);
              interactingPocketRes.set(`${pb.chain}:${pb.resi}`, { chain: pb.chain, resi: pb.resi });
              ctrl.interactionBonds.push({
                kind: "hbond_second_sphere",
                a: ca,
                b: pb,
                dist,
                color: "#c084fc",
                radius: 0.075,
                dashLength: 0.18,
                gapLength: 0.15,
                showLabel: false,
              });
            }
          });
        });
      }

      // Révéler les bâtons des résidus qui forment une liaison en pointillé pour qu'aucun pointillé ne flotte dans le vide
      if (interactingPocketRes.size > 0) {
        interactingPocketRes.forEach(({ chain, resi }) => {
          ctrl.viewer.addStyle(
            { hetflag: false, chain, resi },
            { stick: { radius: 0.13, colorscheme: "Jmol" } }
          );
        });
      }

      const metalBtn = getToolBtn("focus-metal");
      if (metalBtn) metalBtn.hidden = ctrl.metalAtoms.length === 0;
      const ligBtn = getToolBtn("focus-ligand");
      if (ligBtn) ligBtn.hidden = ctrl.ligandAtoms.length === 0;
      const hasAnyBonds = ctrl.interactionBonds.length > 0;
      const bondsBtn = getToolBtn("toggle-bonds");
      if (bondsBtn) bondsBtn.hidden = !hasAnyBonds;
      const distBtn = getToolBtn("toggle-dists");
      if (distBtn) distBtn.hidden = !hasAnyBonds;

      syncInteractionGraphics();
    }

    function clearMeasurements() {
      if (ctrl.viewer) {
        ctrl.measureShapes.forEach((s) => {
          try { ctrl.viewer.removeShape(s); } catch { /* ignore */ }
        });
        ctrl.measureLabels.forEach((l) => {
          try { ctrl.viewer.removeLabel(l); } catch { /* ignore */ }
        });
        ctrl.viewer.render();
      }
      ctrl.measureShapes = [];
      ctrl.measureLabels = [];
      ctrl.measureAnchor = null;
    }

    function setMeasureMode(active) {
      ctrl.measureMode = active;
      const stageEl = $(stageId);
      if (stageEl) stageEl.classList.toggle("measuring", active);
      const btn = getToolBtn("toggle-measure");
      if (btn) btn.classList.toggle("active", active);
      if (!active) clearMeasurements();
      restoreIdleHud();
    }

    function setSpin(active) {
      ctrl.spinning = active;
      if (ctrl.viewer) {
        ctrl.viewer.spin(active ? "y" : false, active ? 0.45 : 0);
      }
      const btn = getToolBtn("toggle-spin");
      if (btn) btn.classList.toggle("active", active);
    }

    function handleAtomClick(atom, _viewer, event) {
      if (!atom || !ctrl.viewer) return;
      if (event && (event.button === 2 || event.which === 3)) return;
      const short = `${(atom.resn || atom.elem || "").toUpperCase()} ${atom.resi ?? ""}:${(atom.atom || atom.elem || "").trim()}`;

      if (ctrl.measureMode) {
        if (!ctrl.measureAnchor) {
          ctrl.measureAnchor = { x: atom.x, y: atom.y, z: atom.z, short };
          const sp = ctrl.viewer.addSphere({
            center: { x: atom.x, y: atom.y, z: atom.z },
            radius: 0.34,
            color: "#f0a830",
            opacity: 0.85,
          });
          ctrl.measureShapes.push(sp);
          ctrl.viewer.render();
          setHud(`Atome 1 : ${short} · cliquez un 2e atome`, "measure");
        } else {
          const a = ctrl.measureAnchor;
          const dist = Math.hypot(atom.x - a.x, atom.y - a.y, atom.z - a.z);
          const sp2 = ctrl.viewer.addSphere({
            center: { x: atom.x, y: atom.y, z: atom.z },
            radius: 0.34,
            color: "#f0a830",
            opacity: 0.85,
          });
          const cyl = ctrl.viewer.addCylinder({
            start: { x: a.x, y: a.y, z: a.z },
            end: { x: atom.x, y: atom.y, z: atom.z },
            radius: 0.08,
            dashed: true,
            dashLength: 0.22,
            gapLength: 0.14,
            color: "#f0a830",
            fromCap: 1,
            toCap: 1,
          });
          const lbl = ctrl.viewer.addLabel(`${dist.toFixed(2)} Å`, {
            position: { x: (a.x + atom.x) / 2, y: (a.y + atom.y) / 2, z: (a.z + atom.z) / 2 },
            fontSize: 11,
            fontColor: "#fff8eb",
            backgroundColor: "#231a0d",
            backgroundOpacity: 0.9,
            borderColor: "#f0a830",
            borderThickness: 1,
            inFront: true,
          });
          ctrl.measureShapes.push(sp2, cyl);
          ctrl.measureLabels.push(lbl);
          ctrl.measureAnchor = null;
          ctrl.viewer.render();
          setHud(`Distance ${a.short} ↔ ${short} : ${dist.toFixed(2)} Å`, "measure");
        }
        return;
      }

      // Mode exploration : centrage fluide + révélation des chaînes latérales voisines (4.2 Å)
      ctrl.focusedAtom = { chain: atom.chain, resi: atom.resi, short };
      const targetSel = { chain: atom.chain, resi: atom.resi };
      ctrl.viewer.addStyle(
        { hetflag: false, byres: true, within: { distance: 4.2, sel: targetSel } },
        { stick: { radius: 0.13, colorscheme: "Jmol" } }
      );
      ctrl.viewer.zoomTo({ within: { distance: 4.5, sel: targetSel } }, 440);
      ctrl.viewer.render();
      restoreIdleHud();
    }

    function bindInteractions() {
      if (!ctrl.viewer) return;
      ctrl.viewer.setHoverDuration(40);
      ctrl.viewer.setHoverable(
        {},
        true,
        (atom) => {
          setHud(formatAtomReadout(atom, ctrl.hasPlddt), "active");
        },
        () => {
          restoreIdleHud();
        }
      );
      ctrl.viewer.setClickable({}, true, handleAtomClick);
    }

    function focusAll() {
      if (!ctrl.viewer) return;
      ctrl.focusedAtom = null;
      if (typeof ctrl.onRestyle === "function") {
        ctrl.onRestyle(false);
      }
      ctrl.viewer.zoomTo({}, 440);
      ctrl.viewer.render();
      restoreIdleHud();
    }

    function focusMetal(specificSel = null) {
      if (!ctrl.viewer || !ctrl.metalAtoms.length) return;
      const metalSel = specificSel || {
        or: METALS.map((m) => ({ elem: m })).concat(METALS.map((m) => ({ resn: m }))),
      };
      ctrl.viewer.addStyle(
        { hetflag: false, byres: true, within: { distance: 4.2, sel: metalSel } },
        { stick: { radius: 0.15, colorscheme: "Jmol" } }
      );
      ctrl.focusedAtom = { short: specificSel ? `${specificSel.resn || "ZN"} ${specificSel.resi}` : "Site Zn²⁺" };
      ctrl.viewer.zoomTo({ within: { distance: 5.0, sel: metalSel } }, 460);
      ctrl.viewer.render();
      restoreIdleHud();
    }

    function focusLigand(specificSel = null) {
      if (!ctrl.viewer || !ctrl.ligandAtoms.length) return;
      const ligSel = specificSel || {
        hetflag: true,
        not: { resn: ["HOH", "WAT"].concat(METALS) },
      };
      ctrl.viewer.addStyle(
        { hetflag: false, byres: true, within: { distance: 4.5, sel: ligSel } },
        { stick: { radius: 0.13, colorscheme: "Jmol" } }
      );
      ctrl.focusedAtom = { short: specificSel ? `${specificSel.resn} ${specificSel.resi}` : "Poche Ligand" };
      ctrl.viewer.zoomTo({ within: { distance: 4.6, sel: ligSel } }, 460);
      ctrl.viewer.render();
      restoreIdleHud();
    }

    function toggleFullscreen() {
      const stageEl = $(stageId);
      if (!stageEl) return;
      if (document.fullscreenElement === stageEl) {
        document.exitFullscreen().catch(() => {});
      } else if (stageEl.requestFullscreen) {
        stageEl.requestFullscreen().catch(() => {});
      }
    }

    function downloadSnapshot(filenameBase) {
      if (!ctrl.viewer) return;
      const uri = ctrl.viewer.pngURI();
      const a = document.createElement("a");
      a.href = uri;
      a.download = `${filenameBase || "optobind_3d"}.png`;
      a.click();
    }

    function handleAction(action, filenameBase) {
      if (action === "focus-all") focusAll();
      else if (action === "focus-metal") focusMetal();
      else if (action === "focus-ligand") focusLigand();
      else if (action === "toggle-bonds") {
        ctrl.showBonds = !ctrl.showBonds;
        if (!ctrl.showBonds) ctrl.showMetalDistances = false;
        syncInteractionGraphics();
      } else if (action === "toggle-dists") {
        ctrl.showMetalDistances = !ctrl.showMetalDistances;
        if (ctrl.showMetalDistances) ctrl.showBonds = true;
        syncInteractionGraphics();
      } else if (action === "toggle-measure") {
        setMeasureMode(!ctrl.measureMode);
      } else if (action === "toggle-spin") {
        setSpin(!ctrl.spinning);
      } else if (action === "fullscreen") {
        toggleFullscreen();
      } else if (action === "snapshot") {
        downloadSnapshot(filenameBase);
      }
    }

    return {
      ctrl,
      ensure,
      drawMetalBonds,
      bindInteractions,
      clearMeasurements,
      setMeasureMode,
      setSpin,
      focusAll,
      focusMetal,
      focusLigand,
      handleAction,
      restoreIdleHud,
    };
  }

  function createMolViews(ctx) {
    const { state, apiFetch, showToast, switchTab, loadWorkspace } = ctx;

    const builder3D = createInteractiveController({
      key: "builder",
      stageId: "builder-mol-stage",
      canvasId: "builder-mol-canvas",
      hudId: "builder-mol-hud",
      defaultHint: "Gauche : pivoter · Droit : déplacer · Molette : zoom",
      onRestyle: (preserve) => {
        if (state.builderPdbText) renderBuilderStructure(state.builderPdbText, state.builderFormat, "", preserve);
      },
    });

    const insp3D = createInteractiveController({
      key: "insp",
      stageId: "insp-mol-stage",
      canvasId: "insp-mol-canvas",
      hudId: "insp-mol-hud",
      defaultHint: "Gauche : pivoter · Droit : déplacer · Clic : zoomer",
      onRestyle: (preserve) => {
        if (state.inspPdbText) renderInspectorStructure(state.inspPdbText, state.inspFormat, preserve);
      },
    });

    // ── 3Dmol Renderers ───────────────────────────────────────────────────
    function renderBuilderStructure(pdbText, format = "pdb", filename = "", preserveView = false) {
      if (!pdbText) return;
      state.builderPdbText = pdbText;
      state.builderFormat = format;
      const emptyEl = $("builder-mol-empty");
      if (emptyEl) emptyEl.hidden = true;
      if (filename && $("builder-viewer-filename")) {
        $("builder-viewer-filename").textContent = filename;
      }

      const v = builder3D.ensure();
      state.builderViewer = v;
      if (!v) return;

      const savedView = preserveView ? v.getView() : null;
      builder3D.clearMeasurements();
      v.removeAllModels();
      v.removeAllShapes();
      v.removeAllLabels();
      v.removeAllSurfaces();

      const model = v.addModel(pdbText, format);
      builder3D.ctrl.model = model;
      builder3D.ctrl.hasPlddt = false;
      const styleMode = $("builder-style-select")?.value || "cartoon_sticks";

      if (styleMode === "sticks") {
        v.setStyle({}, { stick: { radius: 0.16, colorscheme: "Jmol" } });
      } else {
        v.setStyle({ hetflag: false }, { cartoon: { color: "#7c90a6", thickness: 0.28, style: "oval" } });
        const protAtoms = model.selectedAtoms({ hetflag: false });
        const resCount = new Set(protAtoms.map((a) => `${a.chain}:${a.resi}`)).size;
        if (resCount <= 12) {
          v.setStyle(
            { hetflag: false },
            {
              stick: { radius: 0.18, colorscheme: "orangeCarbon" },
              cartoon: { color: "#7c90a6", opacity: 0.48 },
            }
          );
          model.selectedAtoms({ hetflag: false, atom: "CA" }).forEach((ca) => {
            v.addLabel(`${ca.resn}${ca.resi}`, {
              position: { x: ca.x, y: ca.y, z: ca.z },
              fontSize: 10,
              fontColor: "#fcd34d",
              backgroundColor: "#0e1721",
              backgroundOpacity: 0.82,
            });
          });
        } else {
          v.addStyle(
            { resn: ["CYS", "HIS", "ASP", "GLU"] },
            { stick: { radius: 0.14, colorscheme: "orangeCarbon" } }
          );
        }
      }

      v.setStyle({ hetflag: true }, { stick: { radius: 0.2, colorscheme: "greenCarbon" } });
      v.setStyle({ resn: ["HOH", "WAT"] }, {});

      METALS.forEach((m) => {
        v.setStyle({ elem: m }, { sphere: { scale: 0.56, color: "#18b7c9" } });
        v.setStyle({ resn: m }, { sphere: { scale: 0.56, color: "#18b7c9" } });
      });

      if (styleMode === "surface") {
        v.addSurface($3Dmol.SurfaceType.VDW, { opacity: 0.48, color: "#1b2838" }, { hetflag: false });
      }

      builder3D.drawMetalBonds();
      builder3D.bindInteractions();
      if (savedView) {
        v.setView(savedView);
      } else {
        builder3D.ctrl.focusedAtom = null;
        v.zoomTo({}, 380);
      }
      builder3D.restoreIdleHud();
      v.render();
    }

    function renderInspectorStructure(pdbText, format = "pdb", preserveView = false) {
      if (!pdbText) return;
      state.inspPdbText = pdbText;
      state.inspFormat = format;
      const emptyEl = $("insp-mol-empty");
      if (emptyEl) emptyEl.hidden = true;

      const v = insp3D.ensure();
      state.inspViewer = v;
      if (!v) return;

      const savedView = preserveView ? v.getView() : null;
      insp3D.clearMeasurements();
      v.removeAllModels();
      v.removeAllShapes();
      v.removeAllLabels();
      v.removeAllSurfaces();

      const model = v.addModel(pdbText, format);
      insp3D.ctrl.model = model;
      insp3D.ctrl.hasPlddt = ($("insp-struct-kind")?.value || "predicted") === "predicted";
      const colorMode = $("insp-color-mode")?.value || "plddt";
      const reprMode = $("insp-repr-mode")?.value || "cartoon";

      const plddtColor = (atom) => {
        const b = atom.b || 0;
        if (b >= 90) return "#3b82f6";
        if (b >= 70) return "#18b7c9";
        if (b >= 50) return "#f0a830";
        return "#eb5757";
      };

      if (reprMode === "sticks") {
        if (colorMode === "plddt") {
          v.setStyle({ hetflag: false }, { stick: { radius: 0.15, colorfunc: plddtColor } });
        } else if (colorMode === "spectrum") {
          v.setStyle({ hetflag: false }, { stick: { radius: 0.15, color: "spectrum" } });
        } else {
          v.setStyle({ hetflag: false }, { stick: { radius: 0.15, colorscheme: "Jmol" } });
        }
      } else {
        if (colorMode === "plddt") {
          v.setStyle({ hetflag: false }, { cartoon: { colorfunc: plddtColor, style: "oval", thickness: 0.28 } });
        } else if (colorMode === "spectrum") {
          v.setStyle({ hetflag: false }, { cartoon: { color: "spectrum", style: "oval", thickness: 0.28 } });
        } else {
          v.setStyle({ hetflag: false }, { cartoon: { color: "#8ba1b8", style: "oval", thickness: 0.28 } });
        }
        v.addStyle(
          { hetflag: false, resn: ["CYS", "HIS"] },
          { stick: { radius: 0.14, colorscheme: "Jmol" } }
        );
      }

      v.setStyle({ hetflag: true }, { stick: { radius: 0.22, colorscheme: "greenCarbon" } });
      v.setStyle({ resn: ["HOH", "WAT"] }, {});

      METALS.forEach((m) => {
        v.setStyle({ elem: m }, { sphere: { scale: 0.58, color: "#18b7c9" } });
        v.setStyle({ resn: m }, { sphere: { scale: 0.58, color: "#18b7c9" } });
      });

      if (state.showSurface) {
        v.addSurface($3Dmol.SurfaceType.MS, { opacity: 0.34, color: "#2d3f54" }, { hetflag: false });
      }

      insp3D.drawMetalBonds();
      insp3D.bindInteractions();
      if (savedView) {
        v.setView(savedView);
      } else {
        insp3D.ctrl.focusedAtom = null;
        v.zoomTo({}, 380);
      }
      insp3D.restoreIdleHud();
      v.render();
    }

    function handleViewerToolbarAction(viewerKey, action) {
      if (viewerKey === "builder") {
        const slug = ($("builder-viewer-filename")?.textContent || "cible_pdb").replace(/[^\w.-]+/g, "_");
        builder3D.handleAction(action, slug);
      } else {
        const slug = (state.selectedVariant?.variant_name || "optobind_3d").replace(/[^\w.-]+/g, "_");
        insp3D.handleAction(action, slug);
      }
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
        const payload = {
          source: src,
          mode: state.builderMode,
          output_name: $("builder-out-name").value.trim(),
          metal_id: state.selectedMetalId,
          ligand_id: state.selectedLigandId,
          reporter_ligand: state.builderMode === "metal_site" ? $("reporter-ligand-input").value.trim() : "",
          reporter_distance: parseFloat($("reporter-dist-input").value) || 8.5,
          target_chain: $("binder-chain-input").value.trim(),
          residue_range: $("binder-range-input").value.trim(),
          min_length: parseInt($("builder-min-len").value, 10) || 70,
          max_length: parseInt($("builder-max-len").value, 10) || 100,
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
      if (name === "3d" && state.inspViewer) {
        setTimeout(() => {
          state.inspViewer.resize();
          state.inspViewer.render();
        }, 30);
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
        ["Coord. Zn²⁺", variant.n_metal_coord && variant.n_metal_coord !== "N/A" ? `${variant.n_metal_coord} liaisons` : "—"],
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
        ["Liabilities", variant.n_liabilities && variant.n_liabilities !== "N/A" ? `${variant.n_liabilities} (${variant.liabilities_details || "-"})` : "—"],
      ];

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
          coordBadge.textContent = `Zn²⁺ · ${sdata.metal_coordination.coordination_number} liaisons`;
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
      renderInspectorStructure,
      handleViewerToolbarAction,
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
