import { describe, expect, it } from "vitest";
import {
  DEFAULT_PIPELINE_CONFIG,
  mergePipelineConfig,
  parseContigs,
  pipelineConfigSchema,
  serializeContigs,
  validateContigsAgainstLength,
} from "./pipelineConfig";

describe("pipelineConfig schema & contig validation", () => {
  it("accepts the default configuration with scoring_weights=null", () => {
    const res = pipelineConfigSchema.safeParse(DEFAULT_PIPELINE_CONFIG);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.scoring_weights).toBeNull();
    }
  });

  it("rejects min_length >= max_length", () => {
    const cfg = structuredClone(DEFAULT_PIPELINE_CONFIG);
    cfg.design.min_length = 150;
    cfg.design.max_length = 150;
    const res = pipelineConfigSchema.safeParse(cfg);
    expect(res.success).toBe(false);
  });

  it("rejects out-of-range AA lengths, n_variants, and pH", () => {
    const cfg = structuredClone(DEFAULT_PIPELINE_CONFIG);
    cfg.design.n_variants = 99;
    expect(pipelineConfigSchema.safeParse(cfg).success).toBe(false);

    const cfg2 = structuredClone(DEFAULT_PIPELINE_CONFIG);
    cfg2.design.min_length = 12;
    expect(pipelineConfigSchema.safeParse(cfg2).success).toBe(false);

    const cfg3 = structuredClone(DEFAULT_PIPELINE_CONFIG);
    cfg3.design.pH = 12.2;
    expect(pipelineConfigSchema.safeParse(cfg3).success).toBe(false);
  });

  it("parses and round-trips valid contigs", () => {
    const parsed = parseContigs("38-48,A1-12,70-90");
    expect(parsed.ok).toBe(true);
    expect(parsed.totalMin).toBe(120);
    expect(parsed.totalMax).toBe(150);
    expect(serializeContigs(parsed.segments)).toBe("38-48,A1-12,70-90");
  });

  it("rejects malformed, overlapping, and length-mismatched contigs", () => {
    expect(parseContigs("48-38,A1-12").ok).toBe(false);
    expect(parseContigs("30-40,A1-10,A5-12").ok).toBe(false);
    expect(parseContigs("30-40,INVALID").ok).toBe(false);
    expect(validateContigsAgainstLength("10-20,A1-5", 120, 150).ok).toBe(false);

    const cfg = structuredClone(DEFAULT_PIPELINE_CONFIG);
    cfg.rfdiffusion.contigs = "10-20,A1-5";
    expect(pipelineConfigSchema.safeParse(cfg).success).toBe(false);
  });

  it("accepts optional scoring_weights override and preserves merge semantics", () => {
    const merged = mergePipelineConfig({
      design: { n_variants: 12 },
      scoring_weights: {
        composite: {
          plddt: 30, pocket_plddt: 15, iptm: 10, motif_rmsd: 10, rmsd: 8,
          hbond_density: 8, burial_or_dsasa: 7, hydrophobic_sasa: 4,
          ramachandran: 4, coil: 4, penalty_clash: 5, penalty_unpaired_cys: 10,
          penalty_liability: 5, penalty_buns: 2,
        },
        md: null,
      },
    });
    expect(merged.design.n_variants).toBe(12);
    expect(pipelineConfigSchema.safeParse(merged).success).toBe(true);
  });

  it("keeps explicit TIP3P solvent disabled by default and accepts configurable overrides", () => {
    expect(DEFAULT_PIPELINE_CONFIG.md.explicit_solvent_enabled).toBe(false);
    expect(DEFAULT_PIPELINE_CONFIG.md.explicit_solvent_top_k).toBe(2);
    expect(DEFAULT_PIPELINE_CONFIG.md.explicit_solvent_ionic_strength_m).toBeCloseTo(0.15);

    const enabled = mergePipelineConfig({
      md: {
        explicit_solvent_enabled: true,
        explicit_solvent_top_k: 3,
        explicit_solvent_md_ns: 2.0,
      },
    });
    expect(enabled.md.explicit_solvent_enabled).toBe(true);
    expect(enabled.md.explicit_solvent_top_k).toBe(3);
    expect(pipelineConfigSchema.safeParse(enabled).success).toBe(true);
  });
});
