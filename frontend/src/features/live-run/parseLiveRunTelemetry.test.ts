import { describe, expect, it } from "vitest";
import type { JobStatus } from "@/api/types";
import { parseLiveRunTelemetry } from "./parseLiveRunTelemetry";

describe("parseLiveRunTelemetry", () => {
  it("extracts per-stage progress, funnel counts, and candidate metrics from OptoBind logs", () => {
    const job: JobStatus = {
      run_id: "test_run_v1",
      mode: "colab",
      status: "running",
      stage: "boltz2",
      progress_pct: 68,
      elapsed_sec: 412,
      logs: [
        "[INFO] ═══ MODULE 1 : BoltzGen ═══",
        "[INFO] [BoltzGen] 48 squelettes générés en 110 s → 12 retenus.",
        "[INFO] ═══ MODULE 2 : LigandMPNN ═══",
        "[INFO] [LigandMPNN] 96 séquences générées.",
        "[INFO] ═══ MODULE 2bis : Smart Pre-Filter ═══",
        "[INFO] [Pre-Filter] 74 / 96 séquences retenues.",
        "[INFO] ═══ MODULE 3 : Chai-1 ═══",
        "[INFO] [Chai-1] scaffold_004_seq_01 | pLDDT=94.6 | ipTM=0.668 | mRMSD=0.28 Å | Photo=74.2 → ✓ PASS",
        "[INFO] [Chai-1] scaffold_009_seq_06 | pLDDT=83.2 | ipTM=0.391 | mRMSD=1.64 Å | Photo=31.0 → ✗ FAIL [pLDDT<85]",
        "[INFO] ═══ MODULE 3 : Allostérie différentielle ═══",
        "[INFO] ✓ scaffold_004_seq_01 | Switch=41.8/100 | ΔPhoto=+28.4",
        "[INFO] ═══ MODULE 3ter : Boltz-2 ═══",
        "[INFO] [Boltz-2] scaffold_004_seq_01 | P(bind)=0.64 | Kd=0.38 µM | LigΔ=0.82 Å → ✓ PASS",
      ],
      next_offset: 13,
    };

    const tel = parseLiveRunTelemetry(job);
    expect(tel.activeStageId).toBe("boltz2");
    expect(tel.funnel.scaffoldsGenerated).toBe(48);
    expect(tel.funnel.scaffoldsKept).toBe(12);
    expect(tel.funnel.sequencesGenerated).toBe(96);
    expect(tel.funnel.sequencesKept).toBe(74);
    expect(tel.funnel.validated3D).toBe(2);
    expect(tel.funnel.passCount).toBe(1);
    expect(tel.best.plddt).toBe(94.6);
    expect(tel.best.mrmsd).toBe(0.28);
    expect(tel.best.switchScore).toBe(41.8);
    expect(tel.best.bindProb).toBe(0.64);
    expect(tel.best.championName).toBe("scaffold_004_seq_01");

    const chaiStage = tel.stages.find((s) => s.id === "chai_hq");
    const b2Stage = tel.stages.find((s) => s.id === "boltz2");
    const mdStage = tel.stages.find((s) => s.id === "md_reporting");
    expect(chaiStage?.state).toBe("done");
    expect(b2Stage?.state).toBe("running");
    expect(mdStage?.state).toBe("pending");

    const failedCand = tel.candidates.find((c) => c.variantName === "scaffold_009_seq_06");
    expect(failedCand?.status).toBe("FAIL");
    expect(failedCand?.failReason).toBe("pLDDT<85");
  });
});
