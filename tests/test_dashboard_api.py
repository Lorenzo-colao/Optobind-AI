"""
tests/test_dashboard_api.py
===========================
Tests unitaires et d'intégration pour OptoBind Studio v2 :
  1. Pondérations optionnelles de scoring (non-régression bit-for-bit quand None).
  2. Validation Pydantic v2 (PipelineConfig, bornes, contigs) — skippé si pydantic absent.
  3. Routes Starlette : /api/schema, /api/presets CRUD, /api/jobs, /api/runs,
     /api/runs/{id}/variant/{v}/diagnostics (dont pae.npy arrondi à 1 décimale),
     /api/runs/{id}/export (fasta, csv, json, pdb_zip).
"""

from __future__ import annotations

import csv
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from optobind_ai.modules.md_relax import compute_md_stability_score
from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

try:
    from optobind_ai.web.schemas import PipelineConfig, validate_contig_string

    HAS_PYDANTIC = True
except Exception:
    PipelineConfig = None  # type: ignore[assignment,misc]
    validate_contig_string = None  # type: ignore[assignment]
    HAS_PYDANTIC = False

try:
    from starlette.testclient import TestClient
    from optobind_ai.web import presets as preset_store
    from optobind_ai.web import server as web_server

    HAS_TESTCLIENT = True
except Exception:
    TestClient = None  # type: ignore[assignment,misc]
    preset_store = None  # type: ignore[assignment]
    web_server = None  # type: ignore[assignment]
    HAS_TESTCLIENT = False


DEFAULT_COMPOSITE_WEIGHTS: dict[str, float] = {
    "plddt": 25.0,
    "pocket_plddt": 15.0,
    "iptm": 10.0,
    "motif_rmsd": 12.0,
    "rmsd": 8.0,
    "hbond_density": 8.0,
    "burial_or_dsasa": 7.0,
    "hydrophobic_sasa": 5.0,
    "ramachandran": 5.0,
    "coil": 5.0,
    "penalty_clash": 5.0,
    "penalty_unpaired_cys": 10.0,
    "penalty_liability": 5.0,
    "penalty_buns": 2.0,
}

DEFAULT_MD_WEIGHTS: dict[str, float] = {
    "holo_lig_rmsd": 35.0,
    "holo_prot_rmsd": 25.0,
    "holo_photo_mean": 20.0,
    "on_off_contrast": 20.0,
    "penalty_clash": 8.0,
}


def _make_sample_validation_result() -> ValidationResult:
    scaf = Scaffold(index=0, pdb_path=Path("fake_scaf.pdb"), run_id="test_run", n_residues=100)
    seq = DesignedSequence(index=1, scaffold=scaf, sequence="ACDEFGHIKLMNPQRSTVWY" * 5, fasta_path=Path("fake.fasta"))
    return ValidationResult(
        sequence=seq,
        plddt_mean=88.5,
        plddt_pocket=82.3,
        iptm=0.76,
        ptm=0.81,
        motif_rmsd=0.9,
        rmsd=1.4,
        hbond_density=0.28,
        ligand_burial_pct=72.0,
        delta_sasa=480.0,
        hydrophobic_sasa_pct=26.5,
        ramachandran_outliers_pct=1.2,
        coil_pct=31.0,
        n_clashes=1,
        n_unpaired_cys=0,
        n_liabilities=1,
        n_buns=3,
        sap_max=0.48,
    )


class TestScoringWeights(unittest.TestCase):
    def test_composite_score_non_regression_and_override(self) -> None:
        v_none = _make_sample_validation_result()
        v_def = _make_sample_validation_result()
        v_custom = _make_sample_validation_result()

        s_none = v_none.compute_composite_score()
        s_def = v_def.compute_composite_score(scoring_weights=DEFAULT_COMPOSITE_WEIGHTS)
        self.assertEqual(s_none, s_def)
        self.assertEqual(v_none.metadata["base_composite_score"], v_def.metadata["base_composite_score"])

        # Refresh sans arguments reste identique et idempotent
        self.assertEqual(v_none.refresh_composite_score(), s_none)

        # Override personnalisé : annuler la pénalité clash et augmenter le poids pLDDT
        custom = dict(DEFAULT_COMPOSITE_WEIGHTS, plddt=40.0, penalty_clash=0.0, penalty_liability=0.0)
        s_custom = v_custom.compute_composite_score(scoring_weights=custom)
        self.assertGreater(s_custom, s_none)

    def test_md_stability_score_non_regression_and_override(self) -> None:
        kwargs = dict(
            holo_prot_rmsd_a=1.8,
            holo_lig_rmsd_a=2.2,
            holo_photo_mean=55.0,
            apo_lig_rmsd_a=3.7,
            apo_photo_mean=30.0,
            holo_clashes=1,
        )
        s_none = compute_md_stability_score(**kwargs)
        s_def = compute_md_stability_score(**kwargs, scoring_weights=DEFAULT_MD_WEIGHTS)
        self.assertEqual(s_none, s_def)

        # Override personnalisé : supprimer malus clash et favoriser la photophysique
        custom = dict(DEFAULT_MD_WEIGHTS, penalty_clash=0.0, holo_photo_mean=60.0)
        s_custom = compute_md_stability_score(**kwargs, scoring_weights=custom)
        self.assertNotEqual(s_custom, s_none)
        self.assertGreater(s_custom, s_none)


@unittest.skipUnless(HAS_PYDANTIC, "pydantic non installé dans cet environnement")
class TestPipelineConfigSchema(unittest.TestCase):
    def test_valid_config_and_contigs(self) -> None:
        cfg = PipelineConfig.model_validate({
            "design": {"n_variants": 6, "min_length": 100, "max_length": 140, "pH": 7.4},
            "rfdiffusion": {"contigs": "40-50,A1-20,40-50"},
            "scoring_weights": {"composite": {"plddt": 30.0}, "md": {"holo_lig_rmsd": 40.0}},
        })
        self.assertEqual(cfg.design.min_length, 100)
        self.assertEqual(cfg.scoring_weights.composite.plddt, 30.0)

    def test_invalid_bounds_and_contigs(self) -> None:
        # min_length >= max_length
        with self.assertRaises(Exception):
            PipelineConfig.model_validate({"design": {"min_length": 150, "max_length": 120}})

        # pH hors plage
        with self.assertRaises(Exception):
            PipelineConfig.model_validate({"design": {"pH": 12.5}})

        # contig syntaxe invalide
        with self.assertRaises(ValueError):
            validate_contig_string("40-20,A1-10")

        # contig chevauchant
        with self.assertRaises(ValueError):
            validate_contig_string("A1-10,A5-15")

        # contig incompatible avec [min_length, max_length]
        with self.assertRaises(Exception):
            PipelineConfig.model_validate({
                "design": {"min_length": 120, "max_length": 150},
                "rfdiffusion": {"contigs": "10-20,A1-10"},
            })

        # min_redesign_frac > max_redesign_frac
        with self.assertRaises(Exception):
            PipelineConfig.model_validate({
                "refinement": {"min_redesign_frac": 0.8, "max_redesign_frac": 0.2}
            })


def _write_synthetic_pdb(path: Path, seq_len: int = 8) -> None:
    lines = ["REMARK   OPTOBIND CONTIGS: 2-4,A3-5,2-4"]
    serial = 1
    for i in range(1, seq_len + 1):
        b = 70.0 + i * 2.345  # volontairement > 1 décimale pour vérifier round(..., 1)
        x = 1.0 + i * 1.5
        lines.append(
            f"ATOM  {serial:5d}  CA  ALA A{i:4d}    {x:8.3f}{0.0:8.3f}{0.0:8.3f}  1.00{b:6.2f}           C"
        )
        serial += 1
    # Ligand HETATM proche des résidus 3 et 4 (distance <= 5 Å)
    lines.append(
        f"HETATM{serial:5d}  C1  LIG B   1    {5.5:8.3f}{1.0:8.3f}{0.0:8.3f}  1.00 80.00           C"
    )
    lines.append("END")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


@unittest.skipUnless(HAS_TESTCLIENT, "starlette TestClient/httpx non disponible")
class TestDashboardAPI(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmpdir.name)
        self.builtin_presets = self.tmp / "builtin_presets"
        self.user_presets = self.tmp / "user_presets"
        self.builtin_presets.mkdir(parents=True)
        (self.builtin_presets / "default.yaml").write_text(
            "# Default preset\ndesign:\n  n_variants: 5\n  min_length: 120\n  max_length: 150\n",
            encoding="utf-8",
        )

        # Créer un run synthétique complet avec predicted, boltz2, apo, md_holo, md_apo, scaffold et pae.npy
        self.run_id = "synth_run_01"
        self.v1 = f"{self.run_id}_scaffold_000_seq_01"
        self.v2 = f"{self.run_id}_scaffold_000_seq_02"
        self.run_dir = self.tmp / "outputs" / self.run_id
        (self.run_dir / "reports").mkdir(parents=True)
        (self.run_dir / "inputs").mkdir(parents=True)

        _write_synthetic_pdb(self.run_dir / "pdbs" / self.v1 / "pred.pdb", seq_len=8)
        _write_synthetic_pdb(self.run_dir / "pdbs" / self.v1 / "boltz2_pred.pdb", seq_len=8)
        _write_synthetic_pdb(self.run_dir / "pdbs" / f"{self.v1}__apo" / "pred.pdb", seq_len=8)
        _write_synthetic_pdb(self.run_dir / "pdbs" / self.v1 / "_openmm_md" / "holo" / "pred_md_final.pdb", seq_len=8)
        _write_synthetic_pdb(self.run_dir / "pdbs" / self.v1 / "_openmm_md" / "apo" / "pred_md_final.pdb", seq_len=8)
        _write_synthetic_pdb(self.run_dir / "pdbs" / f"{self.run_id}_scaffold_000.pdb", seq_len=8)

        # Synthétique pae.npy (80x80 > 64 pour tester le downsampling stride=2 + arrondi 1 décimale)
        rng = np.random.default_rng(42)
        pae = rng.uniform(0.5, 25.0, size=(80, 80)).astype(np.float32)
        np.save(str(self.run_dir / "pdbs" / self.v1 / "pae.npy"), pae)

        report_csv = self.run_dir / "reports" / "report.csv"
        with report_csv.open("w", newline="", encoding="utf-8") as fh:
            w = csv.DictWriter(
                fh,
                fieldnames=[
                    "variant_name",
                    "sequence",
                    "sequence_length",
                    "plddt_mean",
                    "composite_score",
                    "passed",
                    "liabilities_details",
                    "fail_reasons",
                ],
            )
            w.writeheader()
            w.writerow({
                "variant_name": self.v1,
                "sequence": "AAAAAAAA",
                "sequence_length": "8",
                "plddt_mean": "88.2",
                "composite_score": "76.4",
                "passed": "True",
                "liabilities_details": "NG(3), DP(6)",
                "fail_reasons": "OK",
            })
            w.writerow({
                "variant_name": self.v2,
                "sequence": "CCCCCCCC",
                "sequence_length": "8",
                "plddt_mean": "71.0",
                "composite_score": "42.1",
                "passed": "False",
                "liabilities_details": "",
                "fail_reasons": "pLDDT=71.0<85.0",
            })

        md_csv = self.run_dir / "reports" / "md_validation.csv"
        with md_csv.open("w", newline="", encoding="utf-8") as fh:
            w = csv.DictWriter(
                fh,
                fieldnames=[
                    "variant_name",
                    "passed",
                    "md_stability_score",
                    "md_holo_prot_rmsd_a",
                    "md_holo_lig_rmsd_a",
                    "md_holo_photo_mean",
                    "md_apo_lig_rmsd_a",
                ],
            )
            w.writeheader()
            w.writerow({
                "variant_name": self.v1,
                "passed": "True",
                "md_stability_score": "68.5",
                "md_holo_prot_rmsd_a": "1.6",
                "md_holo_lig_rmsd_a": "1.9",
                "md_holo_photo_mean": "61.0",
                "md_apo_lig_rmsd_a": "3.4",
            })

        self.patchers = [
            mock.patch.object(preset_store, "BUILTIN_PRESETS_DIR", self.builtin_presets),
            mock.patch.object(preset_store, "USER_PRESETS_DIR", self.user_presets),
            mock.patch.object(
                web_server,
                "_discover_run_directories",
                return_value={self.run_id: (self.run_dir, "Local")},
            ),
        ]
        for p in self.patchers:
            p.start()
        self.client = TestClient(web_server.app)

    def tearDown(self) -> None:
        for p in self.patchers:
            p.stop()
        self._tmpdir.cleanup()

    def test_schema_endpoint(self) -> None:
        if not HAS_PYDANTIC:
            self.skipTest("pydantic non installé")
        r = self.client.get("/api/schema")
        self.assertEqual(r.status_code, 200)
        data = r.json()
        self.assertIn("schema", data)
        self.assertIn("defaults", data)
        self.assertIn("properties", data["schema"])

    def test_presets_crud(self) -> None:
        # List builtin
        r = self.client.get("/api/presets")
        self.assertEqual(r.status_code, 200)
        presets = r.json()["presets"]
        self.assertEqual(len(presets), 1)
        self.assertEqual(presets[0]["source"], "builtin")

        # Cannot delete builtin
        r_del_b = self.client.delete("/api/presets/default")
        self.assertEqual(r_del_b.status_code, 403)

        # Create user preset
        r_create = self.client.post(
            "/api/presets",
            json={
                "name": "My Fast Run",
                "description": "Test preset",
                "config": {"design": {"n_variants": 3, "min_length": 100, "max_length": 130}},
            },
        )
        self.assertEqual(r_create.status_code, 201)
        created = r_create.json()
        self.assertEqual(created["source"], "user")
        pid = created["id"]

        # Read back
        r_get = self.client.get(f"/api/presets/{pid}")
        self.assertEqual(r_get.status_code, 200)
        self.assertEqual(r_get.json()["config"]["design"]["n_variants"], 3)

        # Delete user preset
        r_del = self.client.delete(f"/api/presets/{pid}")
        self.assertEqual(r_del.status_code, 200)
        self.assertEqual(self.client.get(f"/api/presets/{pid}").status_code, 404)

    def test_runs_and_md_enrichment(self) -> None:
        r_list = self.client.get("/api/runs")
        self.assertEqual(r_list.status_code, 200)
        self.assertEqual(r_list.json()["runs"][0]["run_id"], self.run_id)

        r_det = self.client.get(f"/api/runs/{self.run_id}")
        self.assertEqual(r_det.status_code, 200)
        variants = r_det.json()["variants"]
        v1 = next(x for x in variants if x["variant_name"] == self.v1)
        self.assertEqual(v1["md_stability_score"], "68.5")
        self.assertEqual(v1["fail_reasons"], "OK")
        self.assertEqual(
            set(v1["available_structures"]),
            {"predicted", "boltz2", "apo", "md_holo", "md_apo", "scaffold"},
        )

    def test_diagnostics_with_pae_rounding(self) -> None:
        r = self.client.get(f"/api/runs/{self.run_id}/variant/{self.v1}/diagnostics")
        self.assertEqual(r.status_code, 200)
        d = r.json()
        self.assertEqual(
            set(d["available_structures"]),
            {"predicted", "boltz2", "apo", "md_holo", "md_apo", "scaffold"},
        )
        self.assertEqual(d["sequence"], "AAAAAAAA")
        self.assertEqual(d["sequence_length"], 8)
        self.assertEqual(d["motif_positions"], [3, 4, 5])
        self.assertIn(3, d["pocket_positions"])
        self.assertEqual(d["liability_positions"], [3, 6])
        self.assertEqual(d["md_metrics"]["md_stability_score"], "68.5")
        self.assertEqual(len(d["per_residue_plddt"]), 8)
        for val in d["per_residue_plddt"]:
            self.assertEqual(val, round(val, 1))

        # Vérification pae.npy : 80x80 -> stride=2 -> 40x40, valeurs arrondies à 1 décimale
        self.assertEqual(d["pae_stride"], 2)
        self.assertEqual(d["pae_size"], 80)
        mat = d["pae_matrix"]
        self.assertEqual(len(mat), 40)
        self.assertEqual(len(mat[0]), 40)
        for row in mat[:5]:
            for v in row[:5]:
                self.assertEqual(v, round(v, 1))

    def test_export_formats(self) -> None:
        # FASTA
        r_fa = self.client.post(
            f"/api/runs/{self.run_id}/export",
            json={"variant_names": [self.v1], "format": "fasta"},
        )
        self.assertEqual(r_fa.status_code, 200)
        self.assertIn("attachment;", r_fa.headers.get("content-disposition", ""))
        self.assertIn(f">{self.v1}", r_fa.text)
        self.assertIn("AAAAAAAA", r_fa.text)

        # CSV
        r_csv = self.client.post(
            f"/api/runs/{self.run_id}/export",
            json={"variant_names": [self.v1, self.v2], "format": "csv"},
        )
        self.assertEqual(r_csv.status_code, 200)
        self.assertIn("text/csv", r_csv.headers.get("content-type", ""))
        rows = list(csv.DictReader(io.StringIO(r_csv.text.lstrip("\ufeff"))))
        self.assertEqual(len(rows), 2)

        # JSON
        r_json = self.client.post(
            f"/api/runs/{self.run_id}/export",
            json={"variant_names": [self.v1], "format": "json"},
        )
        self.assertEqual(r_json.status_code, 200)
        payload = json.loads(r_json.text)
        self.assertEqual(payload["count"], 1)
        self.assertEqual(payload["variants"][0]["md_stability_score"], "68.5")

        # PDB ZIP
        r_zip = self.client.post(
            f"/api/runs/{self.run_id}/export",
            json={"variant_names": [self.v1], "format": "pdb_zip"},
        )
        self.assertEqual(r_zip.status_code, 200)
        self.assertEqual(r_zip.headers.get("content-type"), "application/zip")
        with zipfile.ZipFile(io.BytesIO(r_zip.content), "r") as zf:
            names = zf.namelist()
            self.assertEqual(len(names), 6)

    def test_stage_detection_all_11_stages(self) -> None:
        samples = [
            ("MODULE 1 — BoltzGen Scaffolding", "boltzgen"),
            ("MODULE 2 — Séquençage LigandMPNN", "ligandmpnn"),
            ("Smart Pre-Filter CPU", "prefilter"),
            ("Chai-1 Entonnoir Express", "chai_express"),
            ("Chai-1 Haute Précision", "chai_hq"),
            ("MODULE 3-Refine — AUTO-REFINE", "auto_refine"),
            ("MODULE 3bis — ALLOSTERY BATCH", "allostery"),
            ("MULTI-STATE SWITCH DESIGN", "switch_design"),
            ("MODULE 3ter — BOLTZ-2 BATCH", "boltz2"),
            ("MODULE 3quater — BOLTZ-2 MATURATION", "maturation"),
            ("MODULE 4 — OpenMM Relaxation & Mini-MD", "md_reporting"),
            ("Pipeline OptoBind-AI terminé avec succès", "completed"),
        ]
        stage, pct = "initializing", 0
        for line, expected in samples:
            stage, pct = web_server._stage_from_log_line(line, stage, pct)
            self.assertEqual(stage, expected, f"Ligne: {line}")

    def test_jobs_list_and_stream_404(self) -> None:
        r = self.client.get("/api/jobs")
        self.assertEqual(r.status_code, 200)
        self.assertIn("jobs", r.json())
        self.assertEqual(self.client.get("/api/jobs/nonexistent/stream").status_code, 404)

    def test_structure_kabsch_align_to(self) -> None:
        # Translate + rotate synthetic apo PDB, then verify ?align_to=predicted recovers ~0.0 Å CA RMSD
        apo_path = self.run_dir / "pdbs" / f"{self.v1}__apo" / "pred.pdb"
        src = apo_path.read_text(encoding="utf-8")
        shifted_lines = []
        for ln in src.splitlines():
            if ln.startswith(("ATOM  ", "HETATM")) and len(ln) >= 54:
                x = float(ln[30:38])
                y = float(ln[38:46])
                z = float(ln[46:54])
                # 90-deg rotation in XY + translation (+15, -8, +4)
                nx, ny, nz = -y + 15.0, x - 8.0, z + 4.0
                shifted_lines.append(f"{ln[:30]}{nx:8.3f}{ny:8.3f}{nz:8.3f}{ln[54:]}")
            else:
                shifted_lines.append(ln)
        apo_path.write_text("\n".join(shifted_lines) + "\n", encoding="utf-8")

        r = self.client.get(
            f"/api/runs/{self.run_id}/structure/{self.v1}?kind=apo&align_to=predicted"
        )
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual(body["aligned_to"], "predicted")
        self.assertIsNotNone(body["ca_rmsd_a"])
        self.assertLess(body["ca_rmsd_a"], 0.05)

        # Cross-variant Kabsch alignment (v2 aligned onto v1)
        v2_pred = self.run_dir / "pdbs" / self.v2 / "pred.pdb"
        v2_pred.parent.mkdir(parents=True, exist_ok=True)
        v2_pred.write_text("\n".join(shifted_lines) + "\n", encoding="utf-8")
        r2 = self.client.get(
            f"/api/runs/{self.run_id}/structure/{self.v2}?kind=predicted&align_to_variant={self.v1}&align_to_kind=predicted"
        )
        self.assertEqual(r2.status_code, 200)
        body2 = r2.json()
        self.assertEqual(body2["aligned_to"], f"{self.v1}:predicted")
        self.assertIsNotNone(body2["ca_rmsd_a"])
        self.assertLess(body2["ca_rmsd_a"], 0.05)


class TestContigRescaling(unittest.TestCase):
    """Vérifie que la taille AA choisie dans Pipeline Studio pilote les contigs auto."""

    def test_single_motif_rescaling(self) -> None:
        from optobind_ai.modules.pdb_builder import rescale_contigs_to_length

        res = rescale_contigs_to_length("20-25,A1-12,38-63", 140, 170)
        parts = res.split(",")
        self.assertEqual(parts[1], "A1-12")
        n_lo, n_hi = map(int, parts[0].split("-"))
        c_lo, c_hi = map(int, parts[2].split("-"))
        self.assertEqual(n_lo + 12 + c_lo, 140)
        self.assertEqual(n_hi + 12 + c_hi, 170)

    def test_multi_block_preserves_internal_linkers(self) -> None:
        from optobind_ai.modules.pdb_builder import rescale_contigs_to_length

        orig = "20-25,A1-1,3-7,A2-2,4-10,A3-3,3-8,A4-4,36-46"
        res = rescale_contigs_to_length(orig, 130, 160)
        self.assertIn("A1-1,3-7,A2-2,4-10,A3-3,3-8,A4-4", res)
        parts = res.split(",")
        n_lo, n_hi = map(int, parts[0].split("-"))
        c_lo, c_hi = map(int, parts[-1].split("-"))
        # 4 motif AA + (3+4+3=10) internal min, (7+10+8=25) internal max
        self.assertEqual(n_lo + 4 + 10 + c_lo, 130)
        self.assertEqual(n_hi + 4 + 25 + c_hi, 160)

    def test_protein_binder_rescaling(self) -> None:
        from optobind_ai.modules.pdb_builder import rescale_contigs_to_length

        res = rescale_contigs_to_length("A1-144/0 70-100", 120, 150)
        self.assertEqual(res, "A1-144/0 120-150")

    def test_scaffolding_auto_uses_pipeline_length_and_respects_manual_override(self) -> None:
        from optobind_ai.modules.scaffolding import _build_contigs

        with tempfile.TemporaryDirectory() as tmp:
            pdb = Path(tmp) / "target.pdb"
            pdb.write_text(
                "REMARK   OPTOBIND CONTIGS: 20-25,A1-12,38-63\nEND\n",
                encoding="utf-8",
            )
            # Mode auto -> rescalé sur backbone_len (140, 170)
            auto_c = _build_contigs({"contigs": "auto"}, (140, 170), target_pdb=pdb)
            self.assertIn(",A1-12,", auto_c)
            parts = auto_c.split(",")
            self.assertEqual(int(parts[0].split("-")[0]) + 12 + int(parts[2].split("-")[0]), 140)

            # Override manuel -> strictement respecté
            manual_c = _build_contigs({"contigs": "15-20,A1-12,25-35"}, (140, 170), target_pdb=pdb)
            self.assertEqual(manual_c, "15-20,A1-12,25-35")


if __name__ == "__main__":
    unittest.main(verbosity=2)
