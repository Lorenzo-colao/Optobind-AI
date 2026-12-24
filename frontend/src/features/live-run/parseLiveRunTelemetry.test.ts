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
        "[INFO] [Boltz-2] scaffold_004_seq_01 | P(bind)=0.64 | Kd=0.38 µM | ΔG=-8.74 kcal/mol | LigΔ=0.82 Å | Consensus=86.4 → ✓ PASS",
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
    expect(b2Stage?.state).toBe("running");
    expect(mdStage?.state).toBe("pending");
    expect(mdStage?.stageCandidates).toHaveLength(0);
  });
});
