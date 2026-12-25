import { describe, expect, it } from "vitest";
import type { JobStatus } from "@/api/types";
import { parseLiveRunTelemetry } from "./parseLiveRunTelemetry";

describe("parseLiveRunTelemetry", () => {
  it("extracts per-stage flow, breakdowns, stage-scoped candidates, and routing from OptoBind logs", () => {
    const job: JobStatus = {
      run_id: "test_run_v1",
      mode: "colab",
      status: "running",
      stage: "boltz2",
      progress_pct: 68,
      elapsed_sec: 412,
      logs: [
        "[INFO] ═══ MODULE 1 : BoltzGen ═══",
        "[INFO]   ✓ [BOLTZGEN] scaffold_004.pdb prêt (134 AA, 19 atomes HETATM conservés)",
        "[INFO] [BoltzGen] 48 squelettes générés en 110 s → 12 retenus.",
        "[INFO] ═══ MODULE 2 : LigandMPNN ═══",
        "[INFO] [LigandMPNN] 12 squelettes × 8 séquences = 96 séquences générées.",
        "[INFO] ═══ MODULE 2bis : Smart Pre-Filter ═══",
        "[INFO] [Pre-Filter] 74 / 96 séquences retenues (14 solubilité, 6 liabilités, 2 Cys impaires) → Top 24 envoyées à Chai-1.",
        "[INFO] ═══ MODULE 3 : Chai-1 ═══",
        "[INFO] [Chai-1] scaffold_004_seq_01 | pLDDT=94.6 | ipTM=0.668 | mRMSD=0.28 Å | Photo=74.2 | Met-Lig=7.3 Å → ✓ PASS",
        "[INFO] [Chai-1] scaffold_009_seq_06 | pLDDT=83.2 | ipTM=0.391 | mRMSD=1.64 Å | Photo=31.0 | Met-Lig=9.8 Å → ✗ FAIL [pLDDT<85]",
        "[INFO] ═══ MODULE 3bis : Auto-Refine ═══",
        "[INFO] 🎯 Smart Pre-Filter Universel (CPU) : 27 séquences → 6 qualifiées pour Chai-1 (21 éliminées)",
        "[INFO] ═══ MODULE 3 : Allostérie différentielle ═══",
        "[INFO] ✓ scaffold_004_seq_01 | Switch=41.8/100 | ΔBurial=+24.2% | ΔipTM(ON/OFF)=+0.21 | ΔPhoto=+28.4 | PocketΔRMSD=1.65 Å",
        "[INFO] ═══ MODULE 3ter : Boltz-2 ═══",
        "[INFO] [Boltz-2] scaffold_004_seq_01 | P(bind)=0.64 | Kd=0.38 µM | ΔG=-8.74 kcal/mol | LigΔ=0.82 Å | Consensus=86.4 | ΔΔG=-1.85 kcal/mol | Kd_Apo/Holo=22.4× → ✓ PASS",
      ],
      next_offset: 14,
    };

    const tel = parseLiveRunTelemetry(job);
    expect(tel.activeStageId).toBe("boltz2");
    expect(tel.funnel.scaffoldsGenerated).toBe(48);
    expect(tel.funnel.scaffoldsKept).toBe(12);
    expect(tel.funnel.sequencesGenerated).toBe(96);
    expect(tel.funnel.sequencesKept).toBe(74);
    expect(tel.funnel.sentTo3D).toBe(24);
    expect(tel.funnel.validated3D).toBe(2);
    expect(tel.funnel.passCount).toBe(1);

    // Per-stage breakdown & artifacts
    const bgStage = tel.stages.find((s) => s.id === "boltzgen");
    expect(bgStage?.producedCount).toBe(48);
    expect(bgStage?.passedCount).toBe(12);
    expect(bgStage?.eliminatedCount).toBe(36);
    expect(bgStage?.artifacts).toHaveLength(1);
    expect(bgStage?.nextStageLabel).toBe("MPNN");

    const pfStage = tel.stages.find((s) => s.id === "prefilter");
    expect(pfStage?.passedCount).toBe(24);
    expect(pfStage?.breakdown.some((b) => b.label === "Solubilité" && b.count === 14)).toBe(true);
    expect(pfStage?.breakdown.some((b) => b.label === "Liabilités" && b.count === 6)).toBe(true);

    // Stage-scoped candidates isolation
    const chaiStage = tel.stages.find((s) => s.id === "chai_hq");
    const alloStage = tel.stages.find((s) => s.id === "allostery");
    const b2Stage = tel.stages.find((s) => s.id === "boltz2");
    const mdStage = tel.stages.find((s) => s.id === "md_reporting");

    expect(chaiStage?.stageCandidates).toHaveLength(2);
    expect(alloStage?.stageCandidates).toHaveLength(1);
    expect(alloStage?.stageCandidates[0].deltaBurial).toBe(24.2);
    expect(b2Stage?.stageCandidates).toHaveLength(1);
    expect(b2Stage?.stageCandidates[0].deltaG).toBe(-8.74);
    expect(b2Stage?.stageCandidates[0].deltaDeltaG).toBe(-1.85);
    expect(b2Stage?.stageCandidates[0].kdRatioApoHolo).toBe(22.4);
    expect(b2Stage?.state).toBe("running");
    expect(mdStage?.state).toBe("pending");
    expect(mdStage?.stageCandidates).toHaveLength(0);
  });

  it("parses real Colab production logs with camp_XXXXXX_ prefixes, Pre-Filter safety-net mention, Chai-1 HQ & Auto-Refine", () => {
    const job: JobStatus = {
      run_id: "camp_174139",
      mode: "colab",
      status: "running",
      stage: "allostery",
      progress_pct: 85,
      elapsed_sec: 1690,
      logs: [
        "17:45:33 INFO [INPUT] Cible (target) : /content/DFHBI_Ca.pdb ✓",
        "17:51:58 INFO 🎯 [BOLTZGEN POCKET FILTER] Classement 3D de 60 squelettes → Top-12 cavités retenues (48 écartés) :",
        "17:51:58 INFO ✓ [BOLTZGEN] camp_174139_scaffold_000.pdb prêt (141 AA, 19 atomes HETATM conservés | Burial=99/100, 18 contacts)",
        "17:52:16 INFO └─ Séquençage terminé en 17.7s — 108 séquences optimisées.",
        "17:52:17 INFO 🛟 [PRE-FILTER] Filet de sécurité : 1 squelette repêché (corrigeable par Auto-Refine)",
        "17:52:17 INFO 🎯 Smart Pre-Filter Universel (CPU) : 108 séquences → 21 qualifiées pour Chai-1 (87 éliminées)",
        "17:52:17 INFO ↳ Rejets : 30 Liabilities | 0 Cys incompatibles | 12 Native | 45 Quota Top-2",
        "17:52:17 INFO 🚀 [CHAI-1 FUNNEL] Passe 1 Express (21 séq | 2 sample, 60 pas) → Passe 2 Haute Précision (Top-8 | 5 samples, 200 pas)",
        "17:53:34 INFO ✓ [Chai-1 1/21 | W1/2 1/11] camp_174139_scaffold_008_seq_01 replié (69.2s) → ✗ FAIL | pLDDT=79.1 | ipTM=0.209 | [mRMSD=8.54 Å | Met-Lig=18.2 Å]",
        "17:59:59 INFO 🎯 [CHAI-1 FUNNEL] 4/21 survivant(s) promu(s) en Haute Précision (5 samples, 200 pas) : camp_174139_scaffold_002_seq_03, camp_174139_scaffold_005_seq_01",
        "17:59:59 INFO ⚡ [CHAI-1 HQ BATCH] Parallélisme GPU actif : 2 workers VRAM persistants pour 4 séquences",
        "18:01:57 INFO ✓ [Chai-1 2/4 | W2/2 1/2] camp_174139_scaffold_005_seq_01 replié (112.8s) → ✗ FAIL | pLDDT=80.3 | ipTM=0.225 | [mRMSD=3.88 Å | Met-Lig=8.5 Å]",
        "18:03:34 INFO ┌─ MODULE 3-Refine : Affinement Itératif (Auto-Refine) ───────",
        "18:03:41 INFO 🎯 Smart Pre-Filter Universel (CPU) : 27 séquences → 6 qualifiées pour Chai-1 (21 éliminées)",
        "18:05:40 INFO ✓ [Chai-1 2/6 | W1/2 1/3] camp_174139_scaffold_102_seq_04 replié (112.9s) → ✗ FAIL | pLDDT=86.3 | ipTM=0.380 | [mRMSD=9.93 Å | Met-Lig=20.8 Å]",
        "18:27:45 INFO ┌─ MODULE 4 : OpenMM Relaxation & Mini-MD 310 K (Holo/Apo) ───",
        "18:35:10 INFO ✓ [MD 1/4 | CUDA | 142.3s] camp_174139_scaffold_005_seq_01 | MD_Score=74.5/100 | Holo(Prot=1.82 Å, Lig=1.94 Å, Photo=42.1, Clash=0) | Apo(Lig=4.71 Å, ΔLig=+2.77 Å)",
      ],
      next_offset: 17,
    };

    const tel = parseLiveRunTelemetry(job);
    expect(tel.parsedTargetName).toBe("DFHBI_Ca.pdb");
    const pf = tel.stages.find((s) => s.id === "prefilter");
    expect(pf?.inputCount).toBe(108);
    expect(pf?.passedCount).toBe(21);
    expect(pf?.breakdown.some((b) => b.label === "Liabilités" && b.count === 30)).toBe(true);

    const exp = tel.stages.find((s) => s.id === "chai_express");
    expect(exp?.passedCount).toBe(4);

    const hq = tel.stages.find((s) => s.id === "chai_hq");
    expect(hq?.stageCandidates.map((c) => c.variantName)).toEqual(["scaffold_005_seq_01"]);
    expect(hq?.stageCandidates[0].plddt).toBe(80.3);

    const ref = tel.stages.find((s) => s.id === "auto_refine");
    expect(ref?.stageCandidates.map((c) => c.variantName)).toEqual(["scaffold_102_seq_04"]);
    expect(ref?.stageCandidates[0].plddt).toBe(86.3);

    const md = tel.stages.find((s) => s.id === "md_reporting");
    expect(md?.stageCandidates[0].mdHoloLig).toBe(1.94);
    expect(md?.stageCandidates[0].mdApoLig).toBe(4.71);
    expect(md?.stageCandidates[0].mdScore).toBe(74.5);
  });

  it("dynamically adapts Lead Optimization runs to only show executed stages (Boltz-2 -> Maturation -> MD)", () => {
    const job: JobStatus = {
      run_id: "opt_004656",
      mode: "colab",
      status: "completed",
      stage: "completed",
      progress_pct: 100,
      elapsed_sec: 1823,
      logs: [
        "23:46:59 INFO ┌─ MODE LEAD OPTIMIZATION : Reprise directe depuis camp_213753_scaffold_301_seq_08 ─",
        "23:46:59 INFO ✓ Parent camp_213753_scaffold_301_seq_08 chargé (161 AA | pLDDT=90.2 | Photo=48.8 | Switch=32.9)",
        "23:46:59 INFO ┌─ MODULE 3ter : Boltz-2 (Consensus Orthogonal & Affinité ΔG/Kd) ──",
        "23:48:43 INFO ✓ opt_004656_scaffold_000_seq_01 | Consensus=56.2/100 | LigΔ=1.95 Å | P(bind)=0.31 | ΔG=-6.93 kcal/mol (Kd=8.310 µM)",
        "23:48:43 INFO ┌─ MODULE 3quater : Maturation Poche guidée par Boltz-2 ──────",
        "23:48:43 INFO ▸ [BOLTZ-2 MATURATION Cycle 1/2] Évolution dirigée locale",
        "23:55:10 INFO ▸ [BOLTZ-2 MATURATION Cycle 2/2] Évolution dirigée locale",
        "23:59:21 INFO ✓ opt_004656_scaffold_321_seq_04 | Consensus=68.8/100 | LigΔ=1.00 Å | P(bind)=0.44 | ΔG=-6.69 kcal/mol (Kd=12.490 µM)",
        "23:59:22 INFO ★ Mutant promu #1 : opt_004656_scaffold_321_seq_04 | P(bind)=0.438 | ΔG=-6.69 | Kd=12.490 µM | Photo(B2)=83.6 | B2_Cons=68.8",
        "00:01:43 INFO ✓ [Chai-1 2/3 | W1/3 1/1] opt_004656_scaffold_321_seq_04 replié → ✓ PASS | pLDDT=89.6 | ipTM=0.399",
        "00:04:36 INFO ✓ opt_004656_scaffold_321_seq_04 | Switch=22.1/100 | ΔBurial=+1.6% | ΔipTM(ON/OFF)=+0.04 | ΔPhoto=+5.5 | PocketΔRMSD=2.17 Å",
        "00:07:00 INFO ┌─ MODULE 4 : OpenMM Relaxation & Mini-MD 310 K (Holo/Apo) ───",
        "00:15:10 INFO ✓ [MD 1/4 | CUDA] opt_004656_scaffold_321_seq_04 | MD_Score=61.2/100 | Holo(Prot=1.51 Å, Lig=3.10 Å) | Apo(Lig=5.40 Å)",
        "00:17:22 INFO ┌─ RAPPORT : Génération du rapport de validation ─────────────",
        "  RESUME OptoBind-AI",
        "  opt_004656_scaffold_321_seq_04  89.6  0.92  0.40  8.3  792  9.4%  5 0.63 0 5.05 0.08 0.72 60/24/14% 0.0% 0 0 0.84 0.35 1 FAIL  X  Boltz2 P(bind)=0.44 (<0.45)",
        "  Rapport CSV   : /content/Optobind-AI/outputs/opt_004656/reports/report.csv",
      ],
      next_offset: 17,
    };

    const allEnabled = {
      boltzgen: true,
      ligandmpnn: true,
      prefilter: true,
      chai_express: true,
      chai_hq: true,
      auto_refine: true,
      allostery: true,
      switch_design: true,
      boltz2: true,
      maturation: true,
      md_reporting: true,
    };

    const tel = parseLiveRunTelemetry(job, allEnabled);
    expect(tel.runKind).toBe("lead_opt");
    expect(tel.leadOptParent).toBe("camp_213753_scaffold_301_seq_08");
    expect(tel.maturationCycles).toBe(2);
    expect(tel.mdExecuted).toBe(true);

    const activeIds = tel.stages.filter((s) => s.state !== "skipped").map((s) => s.id);
    expect(activeIds).toEqual(["boltz2", "maturation", "md_reporting"]);

    // Internal maturation allostery should NOT leak into skipped allostery stage
    const alloStage = tel.stages.find((s) => s.id === "allostery");
    expect(alloStage?.state).toBe("skipped");
    expect(alloStage?.stageCandidates).toHaveLength(0);

    // Chained nextStage links strictly follow active stages & summary table never pollutes Boltz-2
    const b2Stage = tel.stages.find((s) => s.id === "boltz2");
    const matStage = tel.stages.find((s) => s.id === "maturation");
    expect(b2Stage?.stageCandidates.map((c) => c.variantName)).toEqual(["scaffold_000_seq_01"]);
    expect(b2Stage?.nextStageId).toBe("maturation");
    expect(matStage?.nextStageId).toBe("md_reporting");
    expect(matStage?.stageCandidates[0].photo).toBe(83.6);
    expect(matStage?.stageCandidates[0].switchScore).toBe(22.1);
  });

  it("prunes unexecuted stages on completed runs without MD and adapts final stage label to Rapport final", () => {
    const job: JobStatus = {
      run_id: "camp_legacy",
      mode: "local_wsl",
      status: "completed",
      stage: "completed",
      progress_pct: 100,
      elapsed_sec: 120,
      logs: [
        "00:01:00 INFO ┌─ MODULE 1 : Génération 3D (RFdiffusion) ───",
        "00:01:01 INFO ▸ Générateur 3D : RFDIFFUSION",
        "00:02:00 INFO └─ Scaffolding terminé — 4 squelettes générés.",
        "00:02:10 INFO ┌─ MODULE 2 : Séquençage (ProteinMPNN) ───",
        "00:02:20 INFO └─ Séquençage terminé — 16 séquences optimisées.",
        "00:03:00 INFO ┌─ MODULE 3 : Validation (Chai-1) ───",
        "00:04:00 INFO ✓ [Chai-1 1/4] scaffold_001_seq_01 replié → ✓ PASS | pLDDT=91.2 | ipTM=0.610 | [mRMSD=0.45 Å]",
        "00:05:00 INFO ┌─ RAPPORT : Génération du rapport de validation ───",
        "00:05:01 INFO └─ Rapport sauvegardé : outputs/camp_legacy/reports/report.csv",
      ],
      next_offset: 9,
    };

    const tel = parseLiveRunTelemetry(job);
    expect(tel.runKind).toBe("de_novo");
    expect(tel.mdExecuted).toBe(false);
    const activeIds = tel.stages.filter((s) => s.state !== "skipped").map((s) => s.id);
    expect(activeIds).toEqual(["boltzgen", "ligandmpnn", "chai_hq", "md_reporting"]);
    expect(tel.stages.find((s) => s.id === "boltzgen")?.shortLabel).toBe("RFdiffusion");
    expect(tel.stages.find((s) => s.id === "md_reporting")?.label).toBe("Rapport final");
    expect(tel.stages.find((s) => s.id === "chai_hq")?.nextStageId).toBe("md_reporting");
  });
});
