"""
Tests unitaires d'OptoBind-AI — mode dry_run (sans GPU)
=========================================================
Lancez avec : pytest tests/ -v
"""

from __future__ import annotations

import pytest
from pathlib import Path
import tempfile
import sys

# Ajouter la racine du projet au PYTHONPATH
sys.path.insert(0, str(Path(__file__).parent.parent))


# ──────────────────────────────────────────────────────────────────────────────
# Fixtures
# ──────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def tmp_dirs(tmp_path):
    """Retourne un ensemble de répertoires temporaires pour les tests."""
    (tmp_path / "pdbs").mkdir()
    (tmp_path / "fasta").mkdir()
    (tmp_path / "reports").mkdir()
    return {
        "root"    : tmp_path,
        "pdbs"    : tmp_path / "pdbs",
        "fasta"   : tmp_path / "fasta",
        "reports" : tmp_path / "reports",
    }


@pytest.fixture
def dummy_target(tmp_path) -> Path:
    """Crée un fichier PDB fictif pour la cible Zn²⁺."""
    pdb = tmp_path / "zn_site.pdb"
    pdb.write_text(
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C  \n"
        "HETATM    2  ZN  ZN  A   2       3.000   0.000   0.000  1.00  0.00          ZN  \n"
        "END\n",
        encoding="utf-8",
    )
    return pdb


@pytest.fixture
def dummy_ligand(tmp_path) -> Path:
    """Crée un fichier SDF minimal pour DFHBI-1T."""
    sdf = tmp_path / "DFHBI-1T.sdf"
    sdf.write_text(
        "\n  DFHBI-1T\n\n"
        "  0  0  0  0  0  0  0  0  0  0999 V2000\n"
        "M  END\n$$$$\n",
        encoding="utf-8",
    )
    return sdf


@pytest.fixture
def default_cfg(tmp_path) -> Path:
    """Crée un fichier YAML de configuration minimal."""
    import yaml
    cfg = {
        "design": {"n_variants": 2, "min_length": 70, "max_length": 90, "pH": 7.4},
        "rfdiffusion": {},
        "proteinmpnn": {"num_seq_per_target": 2},
        "alphafold": {"backend": "chai-1"},
        "validation": {"rmsd_threshold": 2.0, "plddt_threshold": 90.0},
    }
    path = tmp_path / "test_config.yaml"
    path.write_text(yaml.dump(cfg), encoding="utf-8")
    return path


# ──────────────────────────────────────────────────────────────────────────────
# Tests — Configuration
# ──────────────────────────────────────────────────────────────────────────────

class TestConfig:
    def test_load_default_config(self, default_cfg):
        from optobind_ai.utils.config import load_config
        cfg = load_config(default_cfg)
        assert cfg["design"]["n_variants"] == 2
        assert cfg["design"]["pH"] == 7.4

    def test_validate_config_ok(self, default_cfg):
        from optobind_ai.utils.config import load_config, validate_config
        cfg = load_config(default_cfg)
        validate_config(cfg)  # ne doit pas lever d'exception

    def test_validate_config_bad_n_variants(self, default_cfg):
        from optobind_ai.utils.config import load_config, validate_config
        cfg = load_config(default_cfg)
        cfg["design"]["n_variants"] = 0
        with pytest.raises(ValueError, match="n_variants"):
            validate_config(cfg)

    def test_validate_config_bad_length(self, default_cfg):
        from optobind_ai.utils.config import load_config, validate_config
        cfg = load_config(default_cfg)
        cfg["design"]["min_length"] = 100
        cfg["design"]["max_length"] = 70
        with pytest.raises(ValueError, match="min_length"):
            validate_config(cfg)

    def test_missing_config_file(self, tmp_path):
        from optobind_ai.utils.config import load_config
        with pytest.raises(FileNotFoundError):
            load_config(tmp_path / "nonexistent.yaml")


# ──────────────────────────────────────────────────────────────────────────────
# Tests — IO Helpers
# ──────────────────────────────────────────────────────────────────────────────

class TestIOHelpers:
    def test_ensure_output_dirs(self, tmp_path):
        from optobind_ai.utils.io_helpers import ensure_output_dirs
        dirs = ensure_output_dirs(tmp_path, "run_test")
        for key in ["root", "pdbs", "fasta", "reports", "logs", "inputs_snapshot"]:
            assert dirs[key].exists(), f"Répertoire manquant : {key}"

    def test_count_pdb_residues(self, dummy_target):
        from optobind_ai.utils.io_helpers import count_pdb_residues
        n = count_pdb_residues(dummy_target)
        assert n == 1  # seul l'ATOM record compte (pas HETATM)

    def test_read_fasta(self, tmp_path):
        from optobind_ai.utils.io_helpers import read_fasta
        fasta = tmp_path / "test.fasta"
        fasta.write_text(">seq1\nACDEFGHI\n>seq2\nKLMNPQRS\n", encoding="utf-8")
        entries = list(read_fasta(fasta))
        assert len(entries) == 2
        assert entries[0] == ("seq1", "ACDEFGHI")
        assert entries[1] == ("seq2", "KLMNPQRS")

    def test_scaffold_name(self):
        from optobind_ai.utils.io_helpers import Scaffold
        s = Scaffold(index=3, pdb_path=Path("dummy.pdb"), run_id="run_001", n_residues=80)
        assert s.name == "run_001_scaffold_003"

    def test_designed_sequence_fasta(self):
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence
        sc = Scaffold(index=0, pdb_path=Path("dummy.pdb"), run_id="run_001", n_residues=75)
        ds = DesignedSequence(
            index=1, scaffold=sc, sequence="ACDEFGHIKLM",
            fasta_path=Path("dummy.fasta"), mpnn_score=0.45,
        )
        fasta_str = ds.to_fasta()
        assert fasta_str.startswith(">run_001_scaffold_000_seq_01")
        assert "ACDEFGHIKLM" in fasta_str


# ──────────────────────────────────────────────────────────────────────────────
# Tests — Module Scaffolding (dry_run)
# ──────────────────────────────────────────────────────────────────────────────

class TestScaffolding:
    def test_dry_run_scaffolding(self, dummy_target, dummy_ligand, tmp_dirs, default_cfg):
        import logging
        from optobind_ai.utils.config import load_config
        from optobind_ai.modules.scaffolding import run_rfdiffusion

        cfg = load_config(default_cfg)
        logger = logging.getLogger("test")

        scaffolds = run_rfdiffusion(
            target_pdb   = dummy_target,
            ligand_file  = dummy_ligand,
            output_dir   = tmp_dirs["pdbs"],
            n_variants   = 2,
            backbone_len = (70, 90),
            ph           = 7.4,
            dry_run      = True,
            cfg          = cfg.get("rfdiffusion", {}),
            logger       = logger,
        )
        assert len(scaffolds) == 2
        for s in scaffolds:
            assert s.pdb_path.exists()
            assert 70 <= s.n_residues <= 90


# ──────────────────────────────────────────────────────────────────────────────
# Tests — Module Séquençage (dry_run)
# ──────────────────────────────────────────────────────────────────────────────

class TestSequencing:
    def _make_scaffold(self, tmp_path):
        from optobind_ai.utils.io_helpers import Scaffold
        pdb = tmp_path / "scaffold_000.pdb"
        pdb.write_text("REMARK test\nEND\n", encoding="utf-8")
        return Scaffold(index=0, pdb_path=pdb, run_id="run_test", n_residues=75)

    def test_dry_run_sequencing(self, tmp_dirs, tmp_path, default_cfg):
        import logging
        from optobind_ai.utils.config import load_config
        from optobind_ai.modules.sequencing import run_proteinmpnn

        cfg = load_config(default_cfg)
        logger = logging.getLogger("test")
        scaffold = self._make_scaffold(tmp_path)

        sequences = run_proteinmpnn(
            scaffolds  = [scaffold],
            output_dir = tmp_dirs["fasta"],
            ph         = 7.4,
            dry_run    = True,
            cfg        = cfg.get("proteinmpnn", {}),
            logger     = logger,
        )
        assert len(sequences) == 2  # num_seq_per_target = 2
        for s in sequences:
            assert len(s.sequence) == 75
            assert s.fasta_path.exists()

    def test_auto_model_selection(self, dummy_target, dummy_ligand, tmp_path):
        from optobind_ai.modules.sequencing import detect_optimal_mpnn_model

        # 1. Cible avec ion métallique (dummy_target contient ZN)
        model, reason = detect_optimal_mpnn_model(target_pdb=dummy_target)
        assert model == "ligandmpnn"
        assert "métallique" in reason or "hétéroatomes" in reason

        # 2. Cible avec fichier ligand
        pure_protein = tmp_path / "pure.pdb"
        pure_protein.write_text("ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C  \nEND\n")
        model, _ = detect_optimal_mpnn_model(target_pdb=pure_protein, ligand_file=dummy_ligand)
        assert model == "ligandmpnn"

        # 3. Cible purement protéique (sans ligand ni métal)
        model, reason = detect_optimal_mpnn_model(target_pdb=pure_protein)
        assert model == "proteinmpnn"
        assert "protéique pure" in reason

        # 4. Forçage utilisateur via config
        model, _ = detect_optimal_mpnn_model(target_pdb=dummy_target, configured_model="proteinmpnn")
        assert model == "proteinmpnn"
        model, _ = detect_optimal_mpnn_model(target_pdb=pure_protein, configured_model="ligandmpnn")
        assert model == "ligandmpnn"


# ──────────────────────────────────────────────────────────────────────────────
# Tests — Module Validation (dry_run)
# ──────────────────────────────────────────────────────────────────────────────

class TestValidation:
    def _make_sequence(self, tmp_path):
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence
        sc = Scaffold(index=0, pdb_path=tmp_path / "scaffold.pdb",
                      run_id="run_test", n_residues=75)
        return DesignedSequence(
            index=0, scaffold=sc,
            sequence="A" * 75,
            fasta_path=tmp_path / "seq.fasta",
            mpnn_score=0.5,
        )

    def test_dry_run_validation(self, dummy_target, dummy_ligand, tmp_dirs, tmp_path, default_cfg):
        import logging
        from optobind_ai.utils.config import load_config
        from optobind_ai.modules.validation import run_alphafold

        cfg = load_config(default_cfg)
        logger = logging.getLogger("test")
        seq = self._make_sequence(tmp_path)

        results = run_alphafold(
            sequences   = [seq],
            ligand_file = dummy_ligand,
            target_pdb  = dummy_target,
            output_dir  = tmp_dirs["pdbs"],
            dry_run     = True,
            cfg         = cfg.get("alphafold", {}),
            logger      = logger,
        )
        assert len(results) == 1
        r = results[0]
        assert 0 <= r.plddt_mean <= 100
        assert r.rmsd >= 0


# ──────────────────────────────────────────────────────────────────────────────
# Tests — Module Reporting
# ──────────────────────────────────────────────────────────────────────────────

class TestReporting:
    def test_build_report_no_validation(self, tmp_dirs, tmp_path, default_cfg):
        import logging
        import csv
        from optobind_ai.utils.config import load_config
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence
        from optobind_ai.modules.reporting import build_report

        cfg = load_config(default_cfg)
        logger = logging.getLogger("test")

        sc = Scaffold(index=0, pdb_path=tmp_path / "s.pdb", run_id="run_test", n_residues=75)
        seq = DesignedSequence(
            index=0, scaffold=sc, sequence="A"*75,
            fasta_path=tmp_path / "seq.fasta", mpnn_score=0.5
        )

        report = build_report(
            scaffolds=[], sequences=[seq], validation_results=[],
            output_path=tmp_dirs["reports"] / "report.csv",
            run_id="run_test", cfg=cfg, logger=logger,
        )
        assert report.exists()
        with report.open("r", encoding="utf-8") as fh:
            rows = list(csv.DictReader(fh))
        assert len(rows) == 1
        assert rows[0]["passed"] == "N/A"


# ──────────────────────────────────────────────────────────────────────────────
# Tests — Constructeur Automatisé PDB, Contigs 3D & Optimisation ADN
# ──────────────────────────────────────────────────────────────────────────────

class TestPdbBuilderAndOptimizations:
    def test_automated_pdb_builder_on_zn_site(self, tmp_path):
        from optobind_ai.modules.pdb_builder import inspect_structure, build_target_pdb

        ref_pdb = Path(__file__).parent.parent / "inputs" / "targets" / "zn2+_site.pdb"
        ref_sdf = Path(__file__).parent.parent / "inputs" / "ligands" / "DFHBI-1T.sdf"

        info = inspect_structure(ref_pdb)
        assert len(info["metals"]) >= 1
        assert info["metals"][0]["element"] == "ZN"
        assert info["metals"][0]["n_coordinating"] == 4

        out_pdb = tmp_path / "built_zn_target.pdb"
        res = build_target_pdb(
            source=ref_pdb,
            output_pdb=out_pdb,
            mode="metal_site",
            metal_id="ZN",
            reporter_ligand=ref_sdf,
            min_length=70,
            max_length=100,
        )
        assert out_pdb.is_file()
        assert "A1-1," in res.recommended_contigs
        assert "A4-4," in res.recommended_contigs
        assert len(res.gap_analysis) == 3
        content = out_pdb.read_text(encoding="utf-8")
        assert "OPTOBIND CONTIGS:" in content
        assert "CONECT" in content

    def test_multi_segment_3d_motif_resolver(self, tmp_path):
        from optobind_ai.modules.sequencing import motif_positions_from_contigs

        tgt = tmp_path / "tgt.pdb"
        tgt.write_text(
            "ATOM      1  CA  CYS A   1       0.000   0.000   0.000  1.00 20.00           C\n"
            "ATOM      2  CA  HIS A   2       8.000   0.000   0.000  1.00 20.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        # Squelette de 12 résidus où CYS1 est en pos 4 et HIS2 en pos 9 (écart 4 résidus libres)
        lines = []
        for idx in range(1, 13):
            if idx == 4:
                rname, x, y, z = "CYS", 0.0, 0.0, 0.0
            elif idx == 9:
                rname, x, y, z = "HIS", 8.0, 0.0, 0.0
            else:
                rname, x, y, z = "ALA", float(idx) * 2.0, 5.0, 0.0
            lines.append(
                f"ATOM  {idx:5d}  CA  {rname} A{idx:4d}    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 20.00           C\n"
            )
        lines.append("END\n")
        scaf = tmp_path / "scaf.pdb"
        scaf.write_text("".join(lines), encoding="utf-8")

        pos = motif_positions_from_contigs(
            "2-5,A1,3-6,A2,2-5",
            n_residues=12,
            scaffold_pdb=scaf,
            target_pdb=tgt,
        )
        assert pos == [4, 9]

    def test_codon_optimization_restriction_free(self):
        from optobind_ai.modules.biophysics import optimize_dna_sequence

        res = optimize_dna_sequence("MCHHCADEFGKLMNPQRSTVWY", host="ecoli", add_his_tev=True)
        assert res["restriction_sites_free"] is True
        assert res["dna_length_bp"] % 3 == 0
        assert 35.0 <= res["gc_percent"] <= 70.0

    def test_rfdiffusion_contig_normalization_and_sdf_conect(self, tmp_path):
        from optobind_ai.modules.scaffolding import _normalize_contigs_for_rfdiffusion
        from optobind_ai.modules.pdb_builder import (
            parse_sdf_heavy_atoms,
            _build_ligand_conect_lines,
        )

        assert (
            _normalize_contigs_for_rfdiffusion("20-25,A1,3-7,A2,4-10,A3,36-46")
            == "20-25,A1-1,3-7,A2-2,4-10,A3-3,36-46"
        )
        assert (
            _normalize_contigs_for_rfdiffusion("10-15,A1-3,5-8,A4-4,20-30")
            == "10-15,A1-3,5-8,A4-4,20-30"
        )

        sdf = Path("inputs/ligands/DFHBI-1T.sdf")
        if sdf.is_file():
            atoms = parse_sdf_heavy_atoms(sdf)
            assert len(atoms) == 22
            # 2D SDF rescalé : C-F / C-C autour de 1.42 Å
            serials = [(35 + i, a) for i, a in enumerate(atoms)]
            conect = _build_ligand_conect_lines(serials)
            # Chaque fluor (atomes 35, 36, 37) ne doit avoir qu'une seule liaison covalente (au carbone CF3)
            f_conects = [l for l in conect if l.startswith("CONECT   35 ") or l.startswith("CONECT   36 ") or l.startswith("CONECT   37 ")]
            assert len(f_conects) == 3
            for line in f_conects:
                parts = line.split()
                assert len(parts) == 3  # CONECT <atom> <1 partenaire>

    def test_chai_restraints_use_mapped_scaffold_motif_and_best_model_idx(self, tmp_path):
        import numpy as np
        import logging
        from optobind_ai.modules.validation import (
            _write_chai_restraints,
            _select_best_chai_model_idx,
            _parse_chai_tm_scores,
        )

        ref_pdb = Path("inputs/targets/zn2+_site.pdb")
        if ref_pdb.is_file():
            seq_07 = "APLLPYPPLRDIRYPRGPAPRCLQEGEPKCTVASPTRPFLHLTIHIESGSAKRVSAVSGGRTVSITEDDERVEGPPGEVAYRRRP"
            out_csv = tmp_path / "restraints_sc1.csv"
            ok = _write_chai_restraints(
                out_csv,
                ref_pdb,
                motif_positions=[22, 30, 41, 45],
                protein_seq=seq_07,
            )
            assert ok is True
            txt = out_csv.read_text(encoding="utf-8")
            assert ",A,C22," in txt
            assert ",A,C30," in txt
            assert ",A,H41," in txt
            assert ",A,H45," in txt
            assert ",A,C1," not in txt

        out_dir = tmp_path / "chai_out"
        out_dir.mkdir()
        np.savez(out_dir / "scores.model_idx_0.npz", aggregate_score=np.array([0.27]), ptm=np.array([0.57]), iptm=np.array([0.19]))
        np.savez(out_dir / "scores.model_idx_1.npz", aggregate_score=np.array([0.65]), ptm=np.array([0.72]), iptm=np.array([0.62]))
        assert _select_best_chai_model_idx(out_dir) == 1
        ptm, iptm = _parse_chai_tm_scores(out_dir, logging.getLogger("test"))
        assert round(ptm, 2) == 0.72 and round(iptm, 2) == 0.62

    def test_ligandmpnn_preserves_last_id_and_ranks_confidence_descending(self, tmp_path):
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence
        from optobind_ai.modules.sequencing import _collect_sequences
        from optobind_ai.modules.biophysics import smart_pre_filter_sequences

        sc_pdb = tmp_path / "sc.pdb"
        sc_pdb.write_text("END\n", encoding="utf-8")
        sc = Scaffold(index=0, pdb_path=sc_pdb, run_id="run_t", n_residues=10)

        seqs_dir = tmp_path / "seqs"
        seqs_dir.mkdir()
        (seqs_dir / "sc.fa").write_text(
            ">sc, T=0.1, seed=42\n"
            "AAAAAAAAAA\n"
            ">sc, id=1, T=0.1, seed=42, overall_confidence=0.3100, ligand_confidence=0.2500\n"
            "MKEEEEEEEE\n"
            ">sc, id=2, T=0.1, seed=42, overall_confidence=0.4900, ligand_confidence=0.4100\n"
            "MKEEEEEEEK\n",
            encoding="utf-8",
        )
        out_fa = tmp_path / "out_fa"
        out_fa.mkdir()
        collected = _collect_sequences(sc, tmp_path, num_seq=2, output_dir=out_fa)
        assert len(collected) == 3  # seq_00 native + id=1 + id=2

        for ds in collected:
            ds.metadata["mpnn_model"] = "ligandmpnn"
        kept, _ = smart_pre_filter_sequences(
            collected,
            target_pdb=sc_pdb,
            cfg={"pre_filter": {"enabled": True, "max_liabilities": 1, "filter_cysteines": False, "min_net_charge": 0.0, "avoid_neutral_pi": False, "top_k_per_scaffold": 1, "filter_native": True}},
        )
        assert len(kept) == 1
        assert kept[0].mpnn_score == pytest.approx(0.49)

    def test_universal_metal_ion_pipeline_support(self, tmp_path):
        import logging
        from optobind_ai.modules.biophysics import (
            analyze_metal_coordination,
            detect_target_metals,
            smart_pre_filter_sequences,
        )
        from optobind_ai.modules.validation import _write_chai_fasta, _write_chai_restraints
        from optobind_ai.modules.sequencing import _prepare_scaffold_for_ligandmpnn
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence

        # 1. Cible Ca2+ octaédrique autonome (géométrie 6JJU : VAL1/ALA2/ILE3/GLU4/ASN5/ASP6 + CA)
        ca_pdb = tmp_path / "ca_6jju_site.pdb"
        ca_pdb.write_text(
            "ATOM      1  CA  VAL A   1      32.525  19.581  58.477  1.00 86.62           C\n"
            "ATOM      2  O   VAL A   1      30.849  18.304  57.308  1.00 88.05           O\n"
            "ATOM      3  CA  ALA A   2      29.065  18.291  59.387  1.00 89.02           C\n"
            "ATOM      4  O   ALA A   2      27.499  18.104  57.580  1.00 89.55           O\n"
            "ATOM      5  CA  ILE A   3      29.378  20.633  54.199  1.00 86.43           C\n"
            "ATOM      6  O   ILE A   3      29.049  18.260  54.069  1.00 88.19           O\n"
            "ATOM      7  CA  GLU A   4      31.497  16.384  51.233  1.00 89.77           C\n"
            "ATOM      8  OE2 GLU A   4      29.481  15.664  54.117  1.00 85.81           O\n"
            "ATOM      9  CA  ASN A   5      28.686  13.856  59.932  1.00 84.69           C\n"
            "ATOM     10  OD1 ASN A   5      30.172  15.505  57.758  1.00 85.85           O\n"
            "ATOM     11  CA  ASP A   6      26.132  12.369  55.437  1.00 77.67           C\n"
            "ATOM     12  OD2 ASP A   6      26.381  15.936  56.267  1.00 83.19           O\n"
            "HETATM   13 CA    CA A 100      28.997  16.832  55.978  1.00 20.00          CA\n"
            "END\n",
            encoding="utf-8",
        )
        if ca_pdb.is_file():
            metals = detect_target_metals(ca_pdb)
            assert len(metals) == 1
            assert metals[0]["element"] == "CA"
            assert metals[0]["smiles"] == "[Ca+2]"
            assert metals[0]["label"] == "Ca2+"

            coord = analyze_metal_coordination(ca_pdb)
            assert coord["metals_count"] == 1
            assert coord["metal_element"] == "CA"
            assert coord["coordination_number"] >= 6  # 6 résidus (dont carboxylate bidentate = 7 liaisons O-Ca2+)

            fa_ca = tmp_path / "ca.fasta"
            _write_chai_fasta(fa_ca, "MVAIENDKKKKK", "CCO", target_pdb=ca_pdb)
            fa_txt = fa_ca.read_text(encoding="utf-8")
            assert ">ligand|name=Ca2+\n[Ca+2]" in fa_txt
            assert "[Zn+2]" not in fa_txt

            rest_ca = tmp_path / "restraints_ca.csv"
            ok = _write_chai_restraints(
                rest_ca,
                ca_pdb,
                motif_positions=[2, 3, 4, 5, 6, 7],
                protein_seq="MVAIENDKKKKK",
                has_organic_ligand=True,
            )
            assert ok is True
            r_txt = rest_ca.read_text(encoding="utf-8")
            assert "restraint_ca_1,C,,A,V2,pocket,1.0,0.0,2.95," in r_txt
            assert ",A,A3," in r_txt
            assert ",A,I4," in r_txt
            assert ",A,E5," in r_txt
            assert ",A,N6," in r_txt
            assert ",A,D7," in r_txt
            assert "Ca2+" in r_txt

            # Vérifier que le pré-filtre reconnaît CA comme cible métallique
            sc_dummy = Scaffold(index=0, pdb_path=ca_pdb, run_id="r", n_residues=10)
            ds_cys = DesignedSequence(
                scaffold=sc_dummy, index=1, sequence="MKELACKEAL", fasta_path=tmp_path / "d.fa", mpnn_score=0.5
            )
            _, rej = smart_pre_filter_sequences(
                [ds_cys],
                target_pdb=ca_pdb,
                cfg={"pre_filter": {"enabled": True, "filter_cysteines": True, "avoid_neutral_pi": False, "max_mpnn_score": 2.0, "top_k_per_scaffold": 0}},
            )
            assert len(rej) == 1
            assert "cible métallique sans Cys" in rej[0][1]

        # 2. Cible Mg2+ + transfert Kabsch dans un scaffold contenant uniquement LIG
        mg_tgt = tmp_path / "mg_target.pdb"
        mg_tgt.write_text(
            "ATOM      1  CA  ASP A   1       0.000   0.000   0.000  1.00 20.00           C\n"
            "ATOM      2  OD1 ASP A   1       0.000   0.000   2.100  1.00 20.00           O\n"
            "ATOM      3  CA  GLU A   2       4.000   0.000   0.000  1.00 20.00           C\n"
            "ATOM      4  CA  SER A   3       0.000   4.000   0.000  1.00 20.00           C\n"
            "HETATM    5 MG    MG A 100       0.000   0.000   4.200  1.00 20.00          MG\n"
            "END\n",
            encoding="utf-8",
        )
        # Scaffold décalé de (+10, +20, +30) avec LIG mais SANS MG
        mg_scaf = tmp_path / "mg_scaf.pdb"
        mg_scaf.write_text(
            "ATOM      1  CA  ALA A   1      10.000  20.000  30.000  1.00 20.00           C\n"
            "ATOM      2  CA  ALA A   2      14.000  20.000  30.000  1.00 20.00           C\n"
            "ATOM      3  CA  ALA A   3      10.000  24.000  30.000  1.00 20.00           C\n"
            "HETATM    4  C1  LIG B 200      18.000  20.000  30.000  1.00 20.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        sc_mg = Scaffold(index=0, pdb_path=mg_scaf, run_id="r_mg", n_residues=3)
        enriched = _prepare_scaffold_for_ligandmpnn(
            sc_mg, mg_tgt, tmp_path, logging.getLogger("test"), fixed_positions=[1, 2, 3]
        )
        enr_metals = detect_target_metals(enriched)
        assert len(enr_metals) == 1
        assert enr_metals[0]["element"] == "MG"
        assert enr_metals[0]["pos"][0] == pytest.approx(10.0, abs=0.05)
        assert enr_metals[0]["pos"][1] == pytest.approx(20.0, abs=0.05)
        assert enr_metals[0]["pos"][2] == pytest.approx(34.2, abs=0.05)

        # 3. Cible SANS ion métallique : Chai-1 ne doit injecter AUCUN ion fantôme
        no_metal = tmp_path / "no_metal.pdb"
        no_metal.write_text(
            "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\n"
            "HETATM    2  C1  LIG B 200       5.000   0.000   0.000  1.00 20.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        assert detect_target_metals(no_metal) == []
        fa_none = tmp_path / "none.fasta"
        _write_chai_fasta(fa_none, "MAAAA", "CCO", target_pdb=no_metal)
        fa_none_txt = fa_none.read_text(encoding="utf-8")
        assert "[Zn+2]" not in fa_none_txt
        assert ">ligand|name=DFHBI-1T\nCCO" in fa_none_txt

    def test_ligand_pocket_configurable_anchor_residues(self, tmp_path):
        from optobind_ai.modules.pdb_builder import build_target_pdb

        # Construire un PDB synthétique avec 1 ligand LIG entouré de 8 résidus protéiques à < 4.5 Å
        lines = []
        serial = 1
        for i in range(1, 9):
            x = float(i) * 1.2
            lines.append(
                f"ATOM  {serial:5d}  CA  ALA A{i:4d}    {x:8.3f}   0.000   0.000  1.00 80.00           C"
            )
            serial += 1
        for j in range(4):
            lines.append(
                f"HETATM{serial:5d}  C{j+1:<2d} ATP B 200    {3.0 + j*1.2:8.3f}   3.000   0.000  1.00 20.00           C"
            )
            serial += 1
        lines.append("END\n")
        src = tmp_path / "pocket_src.pdb"
        src.write_text("\n".join(lines), encoding="utf-8")

        # 7 résidus d'ancrage demandés
        res7 = build_target_pdb(
            src,
            tmp_path / "out7.pdb",
            mode="ligand_pocket",
            ligand_id="ATP",
            pocket_cutoff=6.0,
            max_anchor_residues=7,
            min_length=80,
            max_length=120,
        )
        assert len(res7.motif_summary) == 7
        assert len(res7.hotspot_residues) == 7

        # 0 résidu d'ancrage (100 % de novo autour du ligand)
        res0 = build_target_pdb(
            src,
            tmp_path / "out0.pdb",
            mode="ligand_pocket",
            ligand_id="ATP",
            pocket_cutoff=6.0,
            max_anchor_residues=0,
            min_length=70,
            max_length=100,
        )
        assert len(res0.motif_summary) == 0
        assert res0.recommended_contigs == "70-100"

    def test_pharmacophore_anchor_selection_preserves_pi_stacking(self, tmp_path):
        from optobind_ai.modules.pdb_builder import build_target_pdb

        # Ligand aromatique (cycle de 6 atomes C/N autour de y=0) + queue phosphate (O autour de x=8)
        lines = []
        s = 1
        # 4 résidus polaires très proches (2.6 Å) de la queue phosphate (x=8)
        for idx, (resn, x, y, z) in enumerate([
            ("ARG", 8.0, 2.6, 0.0),
            ("ASP", 8.0, -2.6, 0.0),
            ("THR", 8.0, 0.0, 2.6),
            ("LYS", 10.6, 0.0, 0.0),
        ], 1):
            lines.append(f"ATOM  {s:5d}  CA  {resn} A{idx:4d}    {x:8.3f}{y+1.5:8.3f}{z:8.3f}  1.00 85.00           C")
            s += 1
            lines.append(f"ATOM  {s:5d}  OD1 {resn} A{idx:4d}    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 85.00           O")
            s += 1

        # 1 PHE aromatique empilé à 3.6 Å au-dessus du cycle aromatique du ligand (plus loin que les 4 polaires!)
        phe_ring = [
            ("CA",  0.0, 5.2, 0.0),
            ("CG",  0.0, 3.6, 0.0),
            ("CD1", 1.2, 3.6, 0.7),
            ("CD2", -1.2, 3.6, 0.7),
            ("CE1", 1.2, 3.6, 2.1),
            ("CE2", -1.2, 3.6, 2.1),
            ("CZ",  0.0, 3.6, 2.8),
        ]
        for aname, x, y, z in phe_ring:
            lines.append(f"ATOM  {s:5d}  {aname:<3s} PHE A   5    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 90.00           C")
            s += 1

        # Ligand : 6 atomes C/N formant un cycle plan à y=0 + 1 oxygène phosphate à x=8
        for j, (el, x, y, z) in enumerate([
            ("C", 0.0, 0.0, 0.0),
            ("C", 1.2, 0.0, 0.7),
            ("N", -1.2, 0.0, 0.7),
            ("C", 1.2, 0.0, 2.1),
            ("C", -1.2, 0.0, 2.1),
            ("N", 0.0, 0.0, 2.8),
            ("O", 8.0, 0.0, 0.0),
        ], 1):
            lines.append(f"HETATM{s:5d}  {el}{j:<2d} LIG B 200    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 20.00           {el}")
            s += 1
        lines.append("END\n")

        src = tmp_path / "pi_src.pdb"
        src.write_text("\n".join(lines), encoding="utf-8")

        res = build_target_pdb(
            src, tmp_path / "pi_out.pdb",
            mode="ligand_pocket", ligand_id="LIG",
            pocket_cutoff=4.5, max_anchor_residues=4,
            min_length=70, max_length=100,
        )
        assert len(res.motif_summary) == 4
        names = [m["res_name"] for m in res.motif_summary]
        roles = {m["res_name"]: m["anchor_role"] for m in res.motif_summary}
        assert "PHE" in names
        assert roles["PHE"] == "π-stacking"

    def test_universal_biosensor_mode_across_all_target_modes(self, tmp_path):
        from optobind_ai.modules.pdb_builder import build_target_pdb, extract_biosensor_metadata
        from optobind_ai.modules.validation import _write_chai_fasta

        dfhbi = Path("inputs/ligands/DFHBI-1T.sdf")
        if not dfhbi.is_file():
            pytest.skip("DFHBI-1T.sdf absent")

        # 1. Poche Ligand + Mode Biosenseur (LIG + FLR + FASTA ternaire Chai-1)
        src = tmp_path / "src_lig_bio.pdb"
        src.write_text(
            "ATOM      1  CA  ARG A   1       0.000   3.000   0.000  1.00 85.00           C\n"
            "ATOM      2  NH1 ARG A   1       0.000   2.600   0.000  1.00 85.00           N\n"
            "ATOM      3  CA  ASP A   2       4.000   3.000   0.000  1.00 85.00           C\n"
            "ATOM      4  OD1 ASP A   2       4.000   2.600   0.000  1.00 85.00           O\n"
            "ATOM      5  CA  THR A   3       8.000   3.000   0.000  1.00 85.00           C\n"
            "ATOM      6  OG1 THR A   3       8.000   2.600   0.000  1.00 85.00           O\n"
            "HETATM    7  C1  ATP B 200       0.000   0.000   0.000  1.00 20.00           C\n"
            "HETATM    8  C2  ATP B 200       1.400   0.000   0.000  1.00 20.00           C\n"
            "HETATM    9  N1  ATP B 200       2.800   0.000   0.000  1.00 20.00           N\n"
            "HETATM   10  O1  ATP B 200       4.200   0.000   0.000  1.00 20.00           O\n"
            "END\n",
            encoding="utf-8",
        )
        out_lp_bio = tmp_path / "lp_biosensor.pdb"
        res_lp = build_target_pdb(
            src, out_lp_bio,
            mode="ligand_pocket", ligand_id="ATP",
            reporter_ligand=dfhbi, reporter_distance=8.5,
            pocket_cutoff=4.5, max_anchor_residues=3,
        )
        txt_lp = out_lp_bio.read_text(encoding="utf-8")
        assert "OPTOBIND BIOSENSOR: true" in txt_lp
        assert " LIG B 200" in txt_lp
        assert " FLR C 201" in txt_lp
        meta_lp = extract_biosensor_metadata(out_lp_bio)
        assert meta_lp["mode"] == "ligand_pocket"
        assert meta_lp["biosensor"] is True

        fa_lp = tmp_path / "chai_lp_bio.fasta"
        _write_chai_fasta(fa_lp, "MKEEEEEEEE", "CCO", target_pdb=out_lp_bio)
        fa_lp_txt = fa_lp.read_text(encoding="utf-8")
        assert ">ligand|name=target_ligand" in fa_lp_txt
        assert ">ligand|name=fluorophore_reporter" in fa_lp_txt

        # 2. Domaine Cible + Mode Biosenseur (Protéine Cible + Binder + FLR)
        out_pb_bio = tmp_path / "pb_biosensor.pdb"
        res_pb = build_target_pdb(
            src, out_pb_bio,
            mode="protein_binder", target_chain="A",
            reporter_ligand=dfhbi, reporter_distance=8.0,
        )
        txt_pb = out_pb_bio.read_text(encoding="utf-8")
        assert "OPTOBIND BIOSENSOR: true" in txt_pb
        assert " FLR C 201" in txt_pb
        assert res_pb.ligand_sdf is not None

        fa_pb = tmp_path / "chai_pb_bio.fasta"
        _write_chai_fasta(fa_pb, "MGGGGGG", "CCO", target_pdb=out_pb_bio)
        fa_pb_txt = fa_pb.read_text(encoding="utf-8")
        assert ">protein|name=target_protein\nRDT" in fa_pb_txt
        assert ">protein|name=designed_binder\nMGGGGGG" in fa_pb_txt
        assert ">ligand|name=fluorophore_reporter" in fa_pb_txt

        # 3. Domaine Cible SANS Biosenseur -> aucun fluorophore fantôme
        out_pb_pure = tmp_path / "pb_pure.pdb"
        build_target_pdb(src, out_pb_pure, mode="protein_binder", target_chain="A", reporter_ligand=None)
        fa_pb_pure = tmp_path / "chai_pb_pure.fasta"
        _write_chai_fasta(fa_pb_pure, "MGGGGGG", "CCO", target_pdb=out_pb_pure)
        assert "fluorophore_reporter" not in fa_pb_pure.read_text(encoding="utf-8")

    def test_modified_aa_selenomethionine_normalized_not_ligand(self, tmp_path):
        """MSE (sélénométhionine) en HETATM doit être normalisé en MET (SE->SD) et exclu des ligands."""
        from optobind_ai.modules.pdb_builder import inspect_structure, _parse_clean_pdb_atoms

        pdb_mse = tmp_path / "mse_prot.pdb"
        pdb_mse.write_text(
            "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 20.00           N\n"
            "ATOM      2  CA  ALA A   1       1.450   0.000   0.000  1.00 20.00           C\n"
            "ATOM      3  C   ALA A   1       2.000   1.400   0.000  1.00 20.00           C\n"
            "ATOM      4  O   ALA A   1       1.300   2.400   0.000  1.00 20.00           O\n"
            "HETATM    5  N   MSE A   2       3.300   1.500   0.000  1.00 20.00           N\n"
            "HETATM    6  CA  MSE A   2       4.000   2.800   0.000  1.00 20.00           C\n"
            "HETATM    7  C   MSE A   2       5.500   2.700   0.000  1.00 20.00           C\n"
            "HETATM    8  O   MSE A   2       6.100   1.600   0.000  1.00 20.00           O\n"
            "HETATM    9  CB  MSE A   2       3.500   3.600   1.200  1.00 20.00           C\n"
            "HETATM   10  CG  MSE A   2       4.200   4.900   1.400  1.00 20.00           C\n"
            "HETATM   11 SE   MSE A   2       3.500   5.900   2.800  1.00 20.00          SE\n"
            "HETATM   12  CE  MSE A   2       4.600   7.300   2.800  1.00 20.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        atoms = _parse_clean_pdb_atoms(pdb_mse)
        mse_atoms = [a for a in atoms if a["res_seq"] == 2]
        assert all(a["res_name"] == "MET" and a["record"] == "ATOM" for a in mse_atoms)
        assert any(a["atom_name"] == "SD" and a["element"] == "S" for a in mse_atoms)

        info = inspect_structure(pdb_mse)
        assert info["chains"][0]["n_residues"] == 2
        assert len(info["ligands"]) == 0

    def test_chai_restraints_chain_layout_biosensor_and_metal(self, tmp_path):
        """Vérifie que _compute_chai_chain_layout aligne exactement la chaîne métal avec _write_chai_fasta."""
        from optobind_ai.modules.validation import _compute_chai_chain_layout, _write_chai_restraints

        # 1. ligand_pocket + Biosenseur (2 ligands : target + reporter) + métal -> chaîne métal = D
        tgt_sdf = tmp_path / "tgt.sdf"
        tgt_sdf.write_text("M  END\n$$$$\n", encoding="utf-8")
        pdb_ternary_metal = tmp_path / "lp_bio_metal.pdb"
        pdb_ternary_metal.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=ligand_pocket, source=TEST)\n"
            "REMARK   OPTOBIND BIOSENSOR: true\n"
            f"REMARK   OPTOBIND TARGET_LIGAND_SDF: {tgt_sdf.as_posix()}\n"
            "ATOM      1  CA  CYS A   1       0.000   0.000   0.000  1.00 20.00           C\n"
            "ATOM      2  SG  CYS A   1       1.800   0.000   0.000  1.00 20.00           S\n"
            "HETATM    3  ZN   ZN A 100       4.000   0.000   0.000  1.00 20.00          ZN\n"
            "END\n",
            encoding="utf-8",
        )
        p_ch, m_ch = _compute_chai_chain_layout("CCO", target_pdb=pdb_ternary_metal)
        assert (p_ch, m_ch) == ("A", "D")

        rest_csv = tmp_path / "rest.csv"
        ok = _write_chai_restraints(
            rest_csv, pdb_ternary_metal, motif_positions=[5], protein_seq="AAAACAAAAA", ligand_smiles="CCO"
        )
        assert ok is True
        assert ",D,,A,C5,pocket," in rest_csv.read_text(encoding="utf-8")

        # 2. metal_site sans biosenseur -> métal sur chaîne B (aucun ligand fantôme)
        pdb_metal_pure = tmp_path / "metal_pure.pdb"
        pdb_metal_pure.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=metal_site, source=TEST)\n"
            "REMARK   OPTOBIND BIOSENSOR: false\n"
            "ATOM      1  SG  CYS A   1       1.800   0.000   0.000  1.00 20.00           S\n"
            "HETATM    2  ZN   ZN A 100       4.000   0.000   0.000  1.00 20.00          ZN\n"
            "END\n",
            encoding="utf-8",
        )
        assert _compute_chai_chain_layout("CCO", target_pdb=pdb_metal_pure) == ("A", "B")

    def test_analyze_cysteines_universal_27_metals(self, tmp_path):
        """analyze_cysteines doit reconnaître les métaux lourds de METAL_ION_SPECS (ex: HG, PT, PB)."""
        from optobind_ai.modules.biophysics import analyze_cysteines

        pdb_hg = tmp_path / "hg_cys.pdb"
        pdb_hg.write_text(
            "ATOM      1  N   CYS A   1       0.000   0.000   0.000  1.00 20.00           N\n"
            "ATOM      2  CA  CYS A   1       1.450   0.000   0.000  1.00 20.00           C\n"
            "ATOM      3  SG  CYS A   1       2.000   1.500   0.000  1.00 20.00           S\n"
            "HETATM    4 HG    HG B 100       4.300   1.500   0.000  1.00 20.00          HG\n"
            "END\n",
            encoding="utf-8",
        )
        res = analyze_cysteines(pdb_hg)
        assert res["total_cys"] == 1
        assert res["metal_coord"] == [1]
        assert res["n_unpaired"] == 0

    def test_differential_allostery_competitor_and_fastas(self, tmp_path):
        """Vérifie la résolution auto des compétiteurs, les FASTA Apo/OffTarget et le score ON/OFF."""
        from optobind_ai.modules.validation import (
            resolve_competitor_spec,
            _write_apo_chai_fasta,
            _write_competitor_chai_fasta,
            compute_allosteric_switch_score,
        )

        pdb_zn = tmp_path / "zn_bio.pdb"
        pdb_zn.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=metal_site, source=1A1L)\n"
            "REMARK   OPTOBIND BIOSENSOR: true\n"
            "ATOM      1  SG  CYS A   1       1.800   0.000   0.000  1.00 20.00           S\n"
            "HETATM    2  ZN   ZN A 100       4.000   0.000   0.000  1.00 20.00          ZN\n"
            "END\n",
            encoding="utf-8",
        )
        comp_zn = resolve_competitor_spec("auto", pdb_zn)
        assert comp_zn is not None and comp_zn["element"] == "MG" and comp_zn["smiles"] == "[Mg+2]"

        comp_custom = resolve_competitor_spec("CA", pdb_zn)
        assert comp_custom is not None and comp_custom["element"] == "CA"
        assert resolve_competitor_spec("none", pdb_zn) is None

        # FASTA Apo : retire Zn2+ mais garde le fluorophore rapporteur
        apo_fa = tmp_path / "apo.fasta"
        has_rep = _write_apo_chai_fasta(apo_fa, "MKEEEEEE", "CCO", target_pdb=pdb_zn)
        apo_txt = apo_fa.read_text(encoding="utf-8")
        assert has_rep is True
        assert ">ligand|name=fluorophore_reporter\nCCO" in apo_txt
        assert "[Zn+2]" not in apo_txt

        # FASTA Compétiteur : remplace Zn2+ par Mg2+ et conserve le fluorophore
        comp_fa = tmp_path / "comp.fasta"
        _write_competitor_chai_fasta(comp_fa, "MKEEEEEE", "CCO", pdb_zn, comp_zn)
        comp_txt = comp_fa.read_text(encoding="utf-8")
        assert ">ligand|name=fluorophore_reporter\nCCO" in comp_txt
        assert "[Mg+2]" in comp_txt and "[Zn+2]" not in comp_txt

        # Score Switch ON/OFF : fort contraste > faible contraste
        s_high = compute_allosteric_switch_score(
            delta_burial_pct=35.0, delta_iptm_on_off=0.40,
            holo_apo_pocket_rmsd=2.2, selectivity_margin=0.35, apo_plddt=85.0,
        )
        s_low = compute_allosteric_switch_score(
            delta_burial_pct=0.0, delta_iptm_on_off=-0.05,
            holo_apo_pocket_rmsd=0.1, selectivity_margin=-0.10, apo_plddt=85.0,
        )
        assert s_high >= 90.0 and s_low <= 5.0

    def test_differential_allostery_dry_run_and_report_export(self, tmp_path):
        """Vérifie run_differential_allostery_validation en dry_run et l'export des 55 colonnes CSV."""
        import csv
        import logging
        from optobind_ai.modules.validation import run_differential_allostery_validation
        from optobind_ai.modules.reporting import build_report
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence, ValidationResult

        logger = logging.getLogger("test_allo")
        tgt = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig = Path("inputs/ligands/DFHBI-1T.sdf")
        scaf = Scaffold(index=0, pdb_path=tmp_path / "scaf.pdb", run_id="r1", n_residues=80)
        seq = DesignedSequence(index=1, scaffold=scaf, sequence="A" * 80, fasta_path=tmp_path / "s1.fasta")
        vr = ValidationResult(
            sequence=seq, pdb_path=tmp_path / "pred.pdb",
            plddt_mean=94.0, plddt_pocket=93.0, rmsd=1.2, motif_rmsd=0.8,
            iptm=0.82, ptm=0.88, ligand_burial_pct=82.0, delta_sasa=650.0,
            hbond_density=0.35, hydrophobic_sasa_pct=15.0, coil_pct=25.0,
            ramachandran_outliers_pct=0.0, passed=True,
        )
        vr.compute_composite_score()

        run_differential_allostery_validation(
            validation_results=[vr],
            ligand_file=lig,
            target_pdb=tgt,
            output_dir=tmp_path / "pdbs",
            dry_run=True,
            cfg=DEFAULT_CONFIG,
            logger=logger,
        )
        assert vr.apo_plddt is not None
        assert vr.delta_burial_pct is not None
        assert vr.offtarget_name == "Mg2+"
        assert vr.selectivity_margin is not None
        assert vr.allosteric_switch_score is not None and 0.0 <= vr.allosteric_switch_score <= 100.0

        rep_csv = build_report([scaf], [seq], [vr], tmp_path / "report.csv", "r1", DEFAULT_CONFIG, logger)
        with rep_csv.open("r", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
        assert len(rows) == 1
        assert rows[0]["offtarget_name"] == "Mg2+"
        assert rows[0]["allosteric_switch_score"] != "N/A"
        assert rows[0]["delta_burial_pct"] != "N/A"

    def test_boltzgen_yaml_and_bindcraft_settings_generation(self, tmp_path):
        """Vérifie la génération exacte des specs YAML BoltzGen (3 modes + Biosenseur) et JSON BindCraft."""
        import json
        import yaml
        from optobind_ai.modules.generators import (
            build_boltzgen_yaml,
            build_bindcraft_settings,
            detect_optimal_generator_backend,
        )
        from optobind_ai.modules.biophysics import smart_pre_filter_sequences
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence

        # 1a. BoltzGen 3D Motif Scaffolding (défaut) sur site métallique + Biosenseur (zn2+_1a1l_auto.pdb)
        zn_pdb = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        dfhbi = Path("inputs/ligands/DFHBI-1T.sdf")
        bg_yaml, proto = build_boltzgen_yaml(zn_pdb, dfhbi, (70, 100), tmp_path / "bg_zn.yaml")
        assert proto == "protein-small_molecule"
        spec = yaml.safe_load(bg_yaml.read_text(encoding="utf-8"))
        ents = spec["entities"]
        assert "file" in ents[0]
        inc_map = {c["chain"]["id"]: c["chain"] for c in ents[0]["file"]["include"]}
        assert "A" in inc_map and "M" in inc_map and "L" in inc_map
        assert "smiles" in inc_map["L"]
        assert ents[0]["file"]["structure_groups"] == "all"
        assert len(ents[0]["file"].get("design_insertions", [])) >= 1
        assert any(e.get("protein", {}).get("fuse") == "A" for e in ents)

        # 1b. BoltzGen mode séquence-seule (boltzgen_3d_motif=False)
        bg_yaml_1d, _ = build_boltzgen_yaml(
            zn_pdb, dfhbi, (70, 100), tmp_path / "bg_zn_1d.yaml", cfg={"boltzgen_3d_motif": False}
        )
        ents_1d = yaml.safe_load(bg_yaml_1d.read_text(encoding="utf-8"))["entities"]
        assert ents_1d[0]["protein"]["id"] == "A"
        assert "C" in ents_1d[0]["protein"]["sequence"] and "H" in ents_1d[0]["protein"]["sequence"]
        assert any(e.get("ligand", {}).get("ccd") == "ZN" for e in ents_1d)

        # 2. BoltzGen + BindCraft sur cible protein_binder avec hotspots
        pb_pdb = tmp_path / "target_pb.pdb"
        pb_pdb.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=protein_binder, source=TEST)\n"
            "REMARK   OPTOBIND BIOSENSOR: false\n"
            "REMARK   OPTOBIND CONTIGS: A1-3/0 70-100\n"
            "REMARK   OPTOBIND HOTSPOTS: A1,A3\n"
            "ATOM      1  N   TYR A   1       0.000   0.000   0.000  1.00 20.00           N\n"
            "ATOM      2  CA  TYR A   1       1.450   0.000   0.000  1.00 20.00           C\n"
            "ATOM      3  CA  ALA A   2       5.200   0.000   0.000  1.00 20.00           C\n"
            "ATOM      4  CA  TRP A   3       9.000   0.000   0.000  1.00 20.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        bg_pb_yaml, proto_pb = build_boltzgen_yaml(pb_pdb, dfhbi, (70, 100), tmp_path / "bg_pb.yaml")
        assert proto_pb == "protein-anything"
        spec_pb = yaml.safe_load(bg_pb_yaml.read_text(encoding="utf-8"))
        assert spec_pb["entities"][0]["protein"]["sequence"] == "70..100"
        assert spec_pb["entities"][1]["file"]["binding_types"][0]["chain"]["binding"] == "1,3"

        bc_json = build_bindcraft_settings(pb_pdb, tmp_path / "bc_out", "run_bc", 5, (70, 100))
        bc_cfg = json.loads(bc_json.read_text(encoding="utf-8"))
        assert bc_cfg["target_hotspot_residues"] == "1,3"
        assert bc_cfg["lengths"] == [70, 100]
        assert bc_cfg["number_of_final_designs"] == 5

        # 3. Routeur explicite et automatique
        assert detect_optimal_generator_backend(pb_pdb, "boltzgen")[0] == "boltzgen"
        assert detect_optimal_generator_backend(pb_pdb, "bindcraft")[0] == "bindcraft"
        assert detect_optimal_generator_backend(pb_pdb, "rfdiffusion")[0] == "rfdiffusion"

        # 4. Pre-Filter préserve seq_00 si générée tout-atome par BoltzGen / BindCraft
        scaf_bg = Scaffold(
            index=0, pdb_path=pb_pdb, run_id="r_bg", n_residues=75,
            metadata={"generator": "boltzgen", "has_designed_sequence": True},
        )
        good_seq = "MKEAEKLAKELKAEIEKLAEELKAEIKKLAEELKAEIEKLAEELKAEIKKLAEELKAEIEKLAEELKAEIKKLAE"
        s0 = DesignedSequence(index=0, scaffold=scaf_bg, sequence=good_seq, fasta_path=tmp_path / "s0.fasta", mpnn_score=0.8)
        kept, rej = smart_pre_filter_sequences([s0], pb_pdb, DEFAULT_CONFIG)
        assert len(kept) == 1 and len(rej) == 0

    def test_analyze_buns_buried_vs_hbond_satisfied(self, tmp_path):
        """Vérifie la détection vectorisée BUNS (polaire enfoui seul vs satisfait par H-bond)."""
        import math
        from optobind_ai.modules.biophysics import analyze_buns

        # Construire une cage compacte de 18 carbones entourant un ASN1:ND2 enfoui à l'origine
        def _write_cage(path: Path, include_hbond_partner: bool) -> None:
            lines = [
                "ATOM      1  CA  ASN A   1       0.000   0.000  -1.500  1.00 20.00           C\n",
                "ATOM      2  ND2 ASN A   1       0.000   0.000   0.000  1.00 20.00           N\n",
            ]
            serial = 3
            res_id = 2
            # Coquille hydrophobe dense (rayon 3.6 Å) enfouissant totalement ND2 (SASA -> 0 Å²)
            golden = math.pi * (3.0 - math.sqrt(5.0))
            n_shell = 26
            for k in range(n_shell):
                y = 1.0 - (k / float(n_shell - 1)) * 2.0
                rad = math.sqrt(max(0.0, 1.0 - y * y))
                theta = golden * k
                x = math.cos(theta) * rad * 3.6
                z = math.sin(theta) * rad * 3.6
                y_pos = y * 3.6
                lines.append(
                    f"ATOM  {serial:5d}  CB  LEU A{res_id:4d}    {x:8.3f}{y_pos:8.3f}{z:8.3f}  1.00 20.00           C\n"
                )
                serial += 1
                res_id += 1
            if include_hbond_partner:
                lines.append(
                    f"ATOM  {serial:5d}  OG  SER A{res_id:4d}       0.000   0.000   2.900  1.00 20.00           O\n"
                )
            lines.append("END\n")
            path.write_text("".join(lines), encoding="utf-8")

        pdb_unsat = tmp_path / "buns_unsat.pdb"
        pdb_sat = tmp_path / "buns_sat.pdb"
        _write_cage(pdb_unsat, include_hbond_partner=False)
        _write_cage(pdb_sat, include_hbond_partner=True)

        res_unsat = analyze_buns(pdb_unsat)
        res_sat = analyze_buns(pdb_sat)

        assert res_unsat["n_buns"] >= 1
        assert "ASN1:ND2" in res_unsat["buns_list"]
        assert "ASN1:ND2" not in res_sat["buns_list"]

    def test_analyze_fluorophore_photophysics_planar_vs_twisted(self, tmp_path):
        """Vérifie le scoring photophysique SVD (plan cis + H-bond phénolate >> tordu TICT)."""
        import math
        from optobind_ai.modules.biophysics import analyze_fluorophore_photophysics

        def _make_dye_pdb(path: Path, twist_deg: float, with_phenolate_hbond: bool) -> None:
            # Deux cycles conjugués de 6 atomes reliés par un pont méthine le long de l'axe X
            ring1 = [
                (-3.4, -0.7, 0.0, "C"), (-3.4, 0.7, 0.0, "C"), (-2.2, 1.4, 0.0, "C"),
                (-1.0, 0.7, 0.0, "C"), (-1.0, -0.7, 0.0, "C"), (-2.2, -1.4, 0.0, "C"),
                (-4.6, 0.0, 0.0, "O"),  # oxygène phénolique terminal
            ]
            rad = math.radians(twist_deg)
            c_t, s_t = math.cos(rad), math.sin(rad)
            ring2_raw = [
                (0.2, 0.0, 0.0, "C"),
                (1.4, -0.7, 0.0, "C"), (1.4, 0.7, 0.0, "N"), (2.6, 1.4, 0.0, "C"),
                (3.8, 0.7, 0.0, "C"), (3.8, -0.7, 0.0, "C"), (2.6, -1.4, 0.0, "N"),
            ]
            ring2 = [(x, y * c_t - z * s_t, y * s_t + z * c_t, el) for x, y, z, el in ring2_raw]

            lines: list[str] = []
            serial = 1
            # Cage protéique stérique à 3.7 Å au-dessus et au-dessous du fluorophore
            for r_idx, x_p in enumerate((-3.0, -1.0, 1.0, 3.0), 1):
                for z_p in (-3.6, 3.6):
                    lines.append(
                        f"ATOM  {serial:5d}  CA  LEU A{r_idx:4d}    {x_p:8.3f}{0.0:8.3f}{z_p:8.3f}  1.00 20.00           C\n"
                    )
                    serial += 1
            if with_phenolate_hbond:
                # Donneur ARG:NH1 à 2.85 Å de l'oxygène phénolique (-4.6, 0, 0)
                lines.append(
                    f"ATOM  {serial:5d}  NH1 ARG A  10    {-7.450:8.3f}{0.0:8.3f}{0.0:8.3f}  1.00 20.00           N\n"
                )
                serial += 1
                lines.append(
                    f"ATOM  {serial:5d}  OH  TYR A  11    {-4.600:8.3f}{2.850:8.3f}{0.0:8.3f}  1.00 20.00           O\n"
                )
                serial += 1

            for idx, (x, y, z, el) in enumerate(ring1 + ring2, 1):
                aname = f"{el}{idx}"
                lines.append(
                    f"HETATM{serial:5d}  {aname:<3} FLR B 201    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 20.00           {el:>2}\n"
                )
                serial += 1
            lines.append("END\n")
            path.write_text("".join(lines), encoding="utf-8")

        pdb_planar = tmp_path / "flr_planar.pdb"
        pdb_twisted = tmp_path / "flr_twisted.pdb"
        _make_dye_pdb(pdb_planar, twist_deg=0.0, with_phenolate_hbond=True)
        _make_dye_pdb(pdb_twisted, twist_deg=75.0, with_phenolate_hbond=False)

        p_res = analyze_fluorophore_photophysics(pdb_planar)
        t_res = analyze_fluorophore_photophysics(pdb_twisted)

        assert p_res["has_fluorophore"] is True
        assert p_res["planarity_rmsd"] < 0.05
        assert p_res["methine_twist_deg"] < 5.0
        assert p_res["n_phenolate_hbonds"] >= 2
        assert t_res["methine_twist_deg"] > 50.0
        assert p_res["photophysics_score"] > t_res["photophysics_score"] + 35.0

    def test_single_pass_sasa_bindcraft_vram_env_and_allostery_stage(self):
        """Vérifie la passe unique SASA atome+résidu, la garde VRAM JAX BindCraft et le stage Module 3bis."""
        from Bio.PDB import PDBParser
        from optobind_ai.colab_worker import JobRecord
        from optobind_ai.modules.biophysics import ensure_atom_and_residue_sasa
        from optobind_ai.modules.generators import build_bindcraft_env, _read_target_pdb_summary

        st = PDBParser(QUIET=True).get_structure("zn", "inputs/targets/zn2+_1a1l_auto.pdb")
        assert ensure_atom_and_residue_sasa(st) is True
        atoms = list(st.get_atoms())
        residues = list(st.get_residues())
        assert all(hasattr(a, "sasa") for a in atoms)
        assert all(hasattr(r, "sasa") for r in residues)

        env = build_bindcraft_env({})
        assert env["XLA_PYTHON_CLIENT_PREALLOCATE"] == "false"
        assert env["TF_FORCE_GPU_ALLOW_GROWTH"] == "true"

        summary = _read_target_pdb_summary(Path("inputs/targets/zn2+_1a1l_auto.pdb"))
        assert len(summary["aa_map"]) >= 4 and summary["embedded_contigs"]

        job = JobRecord("test_run")
        job.append_log("MODULE 3bis : Validation Différentielle Allostérique")
        assert job.stage == "allostery" and job.progress_pct >= 85

        try:
            from optobind_ai.web.server import _stage_from_log_line
            stage, pct = _stage_from_log_line("MODULE 3bis : Validation Différentielle Allostérique", "validation", 75)
            assert stage == "allostery" and pct >= 85
        except ImportError:
            pass

    def test_boltz2_yaml_thermodynamics_parsing_and_consensus(self, tmp_path):
        """Vérifie Boltz-2 : YAML (3 modes), conversion ΔG/Kd, parsing JSON, consensus et export 69 colonnes."""
        import csv
        import json
        import logging
        import yaml
        from optobind_ai.colab_worker import JobRecord
        from optobind_ai.modules.boltz2 import (
            build_boltz2_yaml,
            compute_boltz2_consensus_score,
            convert_boltz2_affinity,
            parse_boltz2_outputs,
            run_boltz2_orthogonal_validation,
        )
        from optobind_ai.modules.reporting import build_report
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        # 1. Conversions thermodynamiques exactes (298.15 K : RT ln 10 = 1.364 kcal/mol)
        c_1um = convert_boltz2_affinity(0.0)
        assert c_1um["pic50"] == 6.0
        assert abs(c_1um["delta_g_kcal"] - (-8.18)) < 0.02
        assert abs(c_1um["kd_um"] - 1.0) < 1e-4

        c_1nm = convert_boltz2_affinity(-3.0)
        assert c_1nm["pic50"] == 9.0
        assert abs(c_1nm["delta_g_kcal"] - (-12.28)) < 0.02
        assert abs(c_1nm["kd_um"] - 0.001) < 1e-5

        # 2. Génération YAML officielle (site Zn2+ + DFHBI-1T)
        zn_pdb = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        dfhbi = Path("inputs/ligands/DFHBI-1T.sdf")
        y_path, binder_id = build_boltz2_yaml("MKEAEKLAKELK", zn_pdb, dfhbi, tmp_path / "b2_zn.yaml")
        assert binder_id == "B"
        spec = yaml.safe_load(y_path.read_text(encoding="utf-8"))
        assert spec["version"] == 1
        assert spec["sequences"][0]["protein"]["msa"] == "empty"
        assert "smiles" in spec["sequences"][1]["ligand"]
        assert spec["sequences"][2]["ligand"]["ccd"] == "ZN"
        assert spec["properties"] == [{"affinity": {"binder": "B"}}]

        # 3. Mode protein_binder pur (sans ligand organique) -> pas de bloc properties.affinity
        pb_pdb = tmp_path / "pb_pure.pdb"
        pb_pdb.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=protein_binder, source=TEST)\n"
            "REMARK   OPTOBIND BIOSENSOR: false\n"
            "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\n"
            "ATOM      2  CA  GLY A   2       3.800   0.000   0.000  1.00 20.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        y_pb, pb_binder = build_boltz2_yaml("MKEAEK", pb_pdb, dfhbi, tmp_path / "b2_pb.yaml")
        assert pb_binder is None
        spec_pb = yaml.safe_load(y_pb.read_text(encoding="utf-8"))
        assert "properties" not in spec_pb
        assert len(spec_pb["sequences"]) == 2

        # 4. Parsing exact des sorties Boltz-2 (confidence + affinity + cif)
        job_name = "r1_scaffold_000_seq_01"
        pred_dir = tmp_path / "b2_out" / "boltz_results__boltz2_inputs" / "predictions" / job_name
        pred_dir.mkdir(parents=True)
        (pred_dir / f"{job_name}_model_0.cif").write_text("data_test\n#\n", encoding="utf-8")
        (pred_dir / f"confidence_{job_name}_model_0.json").write_text(
            json.dumps({"complex_plddt": 0.912, "ligand_iptm": 0.875, "ptm": 0.89}),
            encoding="utf-8",
        )
        (pred_dir / f"affinity_{job_name}.json").write_text(
            json.dumps({"affinity_probability_binary": 0.91, "affinity_pred_value": -1.5}),
            encoding="utf-8",
        )
        parsed = parse_boltz2_outputs(tmp_path / "b2_out", job_name)
        assert parsed["boltz2_plddt"] == 91.2
        assert parsed["boltz2_iptm"] == 0.875
        assert parsed["boltz2_bind_prob"] == 0.91
        assert abs(parsed["boltz2_delta_g_kcal"] - (-10.23)) < 0.02
        assert parsed["structure_path"] is not None

        # 5. Score consensus orthogonal + dry-run + export CSV 69 colonnes + stage tracking
        s_good = compute_boltz2_consensus_score(
            chai_rmsd=0.7, boltz2_plddt=92.0, boltz2_iptm=0.88, bind_prob=0.92, delta_g_kcal=-10.5
        )
        s_bad = compute_boltz2_consensus_score(
            chai_rmsd=4.2, boltz2_plddt=55.0, boltz2_iptm=0.20, bind_prob=0.10, delta_g_kcal=-4.8
        )
        assert s_good >= 85.0 and s_bad <= 15.0

        logger = logging.getLogger("test_b2")
        scaf = Scaffold(index=0, pdb_path=tmp_path / "scaf.pdb", run_id="r1", n_residues=80)
        seq = DesignedSequence(index=1, scaffold=scaf, sequence="A" * 80, fasta_path=tmp_path / "s1.fasta")
        vr = ValidationResult(sequence=seq, pdb_path=tmp_path / "pred.pdb", plddt_mean=93.0, iptm=0.84, passed=True)
        vr.compute_composite_score()

        run_boltz2_orthogonal_validation([vr], dfhbi, zn_pdb, tmp_path / "pdbs", True, DEFAULT_CONFIG, logger)
        assert vr.boltz2_consensus_score is not None and vr.boltz2_delta_g_kcal is not None and vr.boltz2_kd_um is not None

        rep_csv = build_report([scaf], [seq], [vr], tmp_path / "report.csv", "r1", DEFAULT_CONFIG, logger)
        with rep_csv.open("r", encoding="utf-8-sig") as fh:
            reader = csv.DictReader(fh)
            assert len(reader.fieldnames or []) == 74
            rows = list(reader)
        assert rows[0]["boltz2_delta_g_kcal"] != "N/A"
        assert rows[0]["boltz2_consensus_score"] != "N/A"
        assert rows[0]["boltz2_ligand_shift_a"] != "N/A"

        job = JobRecord("test_b2_stage")
        job.append_log("MODULE 3ter : Boltz-2 (Consensus Orthogonal & Affinité ΔG/Kd)")
        assert job.stage == "boltz2" and job.progress_pct >= 90

    def test_chai_multiworker_vram_scaling_and_group_sharding(self):
        """Vérifie le scaling VRAM A100-80GB/40GB/L4 et le sharding groupé pour mémoïsation ESM-2."""
        from optobind_ai.modules.validation import (
            _detect_optimal_chai_workers,
            _shard_tasks_for_workers,
        )

        # A100-80GB (<=250 AA) -> 4w ; (251-350 AA) -> 3w ; (351-600 AA) -> 2w ; (>600 AA) -> 1w
        assert _detect_optimal_chai_workers(9, 100, use_cuda=True, vram_gb_override=79.2) == 4
        assert _detect_optimal_chai_workers(9, 300, use_cuda=True, vram_gb_override=79.2) == 3
        assert _detect_optimal_chai_workers(9, 500, use_cuda=True, vram_gb_override=79.2) == 2
        assert _detect_optimal_chai_workers(9, 700, use_cuda=True, vram_gb_override=79.2) == 1
        assert _detect_optimal_chai_workers(9, 100, use_cuda=True, vram_gb_override=40.0) == 2
        assert _detect_optimal_chai_workers(9, 450, use_cuda=True, vram_gb_override=40.0) == 1
        assert _detect_optimal_chai_workers(9, 100, use_cuda=True, vram_gb_override=22.5) == 1
        assert _detect_optimal_chai_workers(2, 100, use_cuda=True, vram_gb_override=79.2) == 2

        # Sharding groupé Allostérie : Apo et OffTarget d'un même candidat restent sur le même worker
        tasks = [
            {"name": "c1__apo", "group": "c1"}, {"name": "c1__off", "group": "c1"},
            {"name": "c2__apo", "group": "c2"}, {"name": "c2__off", "group": "c2"},
            {"name": "c3__apo", "group": "c3"}, {"name": "c3__off", "group": "c3"},
        ]
        shards = _shard_tasks_for_workers(tasks, 3, group_key="group")
        assert len(shards) == 3
        for sh in shards:
            assert len(sh) == 2
            assert len({t["group"] for t in sh}) == 1

    def test_iterative_refinement_smart_lock_mask_and_dry_run(self, tmp_path):
        """Vérifie le masque Smart Lock (motif verrouillé, BUNS/Liab/pLDDT faible ouverts) et la boucle dry-run."""
        import logging
        from optobind_ai.colab_worker import JobRecord
        from optobind_ai.modules.refinement import (
            build_refinement_fixed_positions,
            run_iterative_refinement,
        )
        from optobind_ai.modules.scaffolding import _write_dummy_pdb
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_refine")
        pred_pdb = tmp_path / "pred.pdb"
        _write_dummy_pdb(pred_pdb, 40, bfactor=92.0)

        scaf = Scaffold(index=0, pdb_path=pred_pdb, run_id="r_ref", n_residues=40)
        seq = DesignedSequence(index=1, scaffold=scaf, sequence="A" * 40, fasta_path=tmp_path / "s1.fasta")
        vr = ValidationResult(
            sequence=seq, pdb_path=pred_pdb, plddt_mean=86.0, rmsd=2.4, motif_rmsd=1.8,
            n_buns=2, buns_details="HIS12:ND1, LIG1:O1",
            ramachandran_details="GLY25",
            liabilities_details="DP(pos:30:acid_cleavage)",
            passed=False,
        )
        vr.compute_composite_score()

        motif = [5, 10, 15]
        fixed, redesign = build_refinement_fixed_positions(
            vr, motif, lock_plddt_threshold=85.0, min_redesign_frac=0.20, max_redesign_frac=0.50, logger=logger
        )
        # Motif strictement verrouillé ; BUNS(12), Rama(25), Liability(30,31) ouverts
        assert all(m in fixed for m in motif)
        assert {12, 25, 30, 31}.issubset(set(redesign))
        assert set(fixed).isdisjoint(set(redesign))
        assert len(fixed) + len(redesign) == 40
        assert 7 <= len(redesign) <= 20

        # Exécution dry-run complète de run_iterative_refinement
        tgt = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig = Path("inputs/ligands/DFHBI-1T.sdf")
        cfg = {
            **DEFAULT_CONFIG,
            "refinement": {
                **DEFAULT_CONFIG["refinement"],
                "enabled": True, "cycles": 1, "top_k": 1, "target_min_pass": 2, "num_seq_per_parent": 4,
            },
        }
        scafs_out, seqs_out, vals_out = run_iterative_refinement(
            validation_results=[vr], scaffolds=[scaf], sequences=[seq],
            target_pdb=tgt, ligand_file=lig,
            pdbs_dir=tmp_path / "pdbs", fasta_dir=tmp_path / "fasta",
            resolved_contigs="auto", run_id="r_ref", dry_run=True, cfg=cfg, logger=logger,
        )
        assert len(scafs_out) == 2 and scafs_out[-1].index == 101
        assert scafs_out[-1].metadata.get("motif_reference_pdb") == str(scaf.pdb_path)
        assert len(seqs_out) > len([seq])
        assert len(vals_out) > len([vr])

        job = JobRecord("test_ref_stage")
        job.append_log("MODULE 3-Refine : Affinement Itératif (Auto-Refine)")
        job.append_log("Smart Pre-Filter Universel (CPU) : 27 séquences → 4 qualifiées")
        assert job.stage == "refinement" and job.progress_pct >= 80

        # Non-duplication ZN sur un pred.pdb Chai-1 (resname LIG, element ZN en cols 77-78)
        from optobind_ai.modules.boltz2 import _build_boltz2_env
        from optobind_ai.modules.sequencing import _prepare_scaffold_for_ligandmpnn

        chai_like = tmp_path / "chai_pred.pdb"
        chai_like.write_text(
            "ATOM      1  CA  HIS A   1       0.000   0.000   0.000  1.00 90.00           C\n"
            "HETATM    2  ZN  LIG C   1       2.000   0.000   0.000  1.00 90.00          ZN\n"
            "END\n",
            encoding="utf-8",
        )
        tgt_zn = tmp_path / "tgt_zn.pdb"
        tgt_zn.write_text(
            "ATOM      1  CA  HIS A   1       0.000   0.000   0.000  1.00 90.00           C\n"
            "HETATM    2  ZN   ZN A 100       2.000   0.000   0.000  1.00 90.00          ZN\n"
            "END\n",
            encoding="utf-8",
        )
        sc_chai = Scaffold(index=101, pdb_path=chai_like, run_id="r_ref", n_residues=1)
        out_p = _prepare_scaffold_for_ligandmpnn(sc_chai, tgt_zn, tmp_path / "mpnn_tmp", logger)
        assert out_p == chai_like
        assert _build_boltz2_env().get("TRITON_DEFAULT_FP_FUSION") == "1"

    def test_orthogonal_shifts_tict_switch_and_multistate_refinement(self, tmp_path):
        """Vérifie LigΔ/MetΔ Boltz-2, ΔPhoto TICT, fermeture poche et cycle multi-états ON/OFF."""
        import logging
        from optobind_ai.modules.boltz2 import (
            compute_boltz2_consensus_score,
            compute_cross_model_ligand_metal_shifts,
        )
        from optobind_ai.modules.refinement import (
            build_multistate_switch_fixed_positions,
            build_refinement_fixed_positions,
            run_multistate_switch_refinement,
        )
        from optobind_ai.modules.scaffolding import _write_dummy_pdb
        from optobind_ai.modules.validation import compute_allosteric_switch_score
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_multistate")

        # 1. Cross-model ligand & metal shifts (Chai-1 vs Boltz-2) + pénalité anti-faux-positif
        p1 = tmp_path / "c1.pdb"
        p2 = tmp_path / "b2.pdb"
        _write_dummy_pdb(p1, 20, bfactor=92.0)
        base_txt = p1.read_text(encoding="utf-8").replace("END\n", "")
        p1.write_text(
            base_txt
            + "HETATM  900  C1  LIG B   1       5.000   5.000   5.000  1.00 90.00           C\n"
            + "HETATM  901  ZN  LIG C   1       1.000   1.000   1.000  1.00 90.00          ZN\nEND\n",
            encoding="utf-8",
        )
        # Boltz-2 avec ligand déplacé de 5.0 Å et Zn déplacé de 0.5 Å
        p2.write_text(
            base_txt
            + "HETATM  900  C1  LIG B   1      10.000   5.000   5.000  1.00 90.00           C\n"
            + "HETATM  901  ZN  LIG C   1       1.500   1.000   1.000  1.00 90.00          ZN\nEND\n",
            encoding="utf-8",
        )
        prmsd, lshift, mshift = compute_cross_model_ligand_metal_shifts(p1, p2)
        assert prmsd is not None and prmsd < 0.05
        assert lshift is not None and abs(lshift - 5.0) < 0.05
        assert mshift is not None and abs(mshift - 0.5) < 0.05

        s_true = compute_boltz2_consensus_score(
            chai_rmsd=1.2, boltz2_plddt=90.0, boltz2_iptm=0.85, bind_prob=0.80,
            delta_g_kcal=-9.0, ligand_shift_a=0.8, metal_shift_a=0.6,
        )
        s_halluc = compute_boltz2_consensus_score(
            chai_rmsd=1.2, boltz2_plddt=90.0, boltz2_iptm=0.85, bind_prob=0.80,
            delta_g_kcal=-9.0, ligand_shift_a=9.5, metal_shift_a=6.0,
        )
        assert s_true > s_halluc + 30.0

        # 2. Score Switch intégrant ΔPhotophysics (TICT)
        sw_no_tict = compute_allosteric_switch_score(
            delta_burial_pct=4.5, delta_iptm_on_off=0.02, holo_apo_pocket_rmsd=0.47, selectivity_margin=0.0
        )
        sw_with_tict = compute_allosteric_switch_score(
            delta_burial_pct=4.5, delta_iptm_on_off=0.02, holo_apo_pocket_rmsd=0.47,
            selectivity_margin=0.0, delta_photophysics=29.6,
        )
        assert sw_with_tict > sw_no_tict + 15.0

        # 3. Pocket-closing & Multi-State Switch mask + dry-run cycle 2
        scaf = Scaffold(index=0, pdb_path=p1, run_id="r_sw", n_residues=20)
        seq = DesignedSequence(index=1, scaffold=scaf, sequence="A" * 20, fasta_path=tmp_path / "s1.fasta")
        vr = ValidationResult(
            sequence=seq, pdb_path=p1, plddt_mean=88.0, rmsd=1.2, motif_rmsd=0.7,
            photophysics_score=40.0, ligand_burial_pct=60.0, allosteric_switch_score=12.0,
            passed=True,
        )
        vr.compute_composite_score()
        fixed_p, open_p = build_refinement_fixed_positions(
            vr, [1, 2, 3], unlock_weak_pocket=True, min_redesign_frac=0.15, max_redesign_frac=0.50
        )
        assert {1, 2, 3}.issubset(set(fixed_p)) and len(open_p) >= 3

        fixed_sw, open_sw = build_multistate_switch_fixed_positions(vr, [1, 2, 3], apo_pdb=p1)
        assert {1, 2, 3}.issubset(set(fixed_sw)) and len(open_sw) >= 3

        tgt = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig = Path("inputs/ligands/DFHBI-1T.sdf")
        cfg = {
            **DEFAULT_CONFIG,
            "refinement": {
                **DEFAULT_CONFIG["refinement"],
                "enabled": True, "multistate_switch": True, "target_min_switch": 40.0,
                "switch_top_k": 1, "num_seq_per_parent": 4, "switch_top_k_per_scaffold": 1,
            },
        }
        sc_out, seq_out, val_out = run_multistate_switch_refinement(
            validation_results=[vr], scaffolds=[scaf], sequences=[seq],
            target_pdb=tgt, ligand_file=lig,
            pdbs_dir=tmp_path / "pdbs", fasta_dir=tmp_path / "fasta",
            resolved_contigs="auto", run_id="r_sw", dry_run=True, cfg=cfg, logger=logger,
        )
        assert any(s.index == 201 for s in sc_out)
        assert len(val_out) > 1
        assert val_out[-1].allosteric_switch_score is not None

        # 4. Auto-réparation cache BoltzGen (purge mols.zip corrompu) + ouverture Cys orphelines Auto-Refine
        from optobind_ai.modules.generators import _resolve_safe_boltzgen_cache
        from optobind_ai.modules.refinement import _parse_defect_residue_indices
        bg_c = tmp_path / "bg_cache"
        bad_zip = bg_c / "snapshots" / "abc" / "mols.zip"
        bad_zip.parent.mkdir(parents=True, exist_ok=True)
        bad_zip.write_text("not a zip file (broken symlink)", encoding="utf-8")
        resolved = _resolve_safe_boltzgen_cache({"boltzgen_cache": str(bg_c)}, logger)
        assert resolved == str(bg_c) and not bad_zip.exists()

        vr_cys = ValidationResult(
            sequence=seq, pdb_path=p1, plddt_mean=95.0, n_unpaired_cys=2,
            unpaired_details="C11(bur:4Å²), C18(bur:3Å²)",
        )
        assert {11, 18}.issubset(_parse_defect_residue_indices(vr_cys, 20))

        # 5. Exemption liabilities sur motif verrouillé (ex. boucle EF-hand DKDGDGTITTKE)
        from optobind_ai.modules.biophysics import analyze_sequence_liabilities
        ef_seq = "MELAVRDKDGDGTITTKEKELDPA"
        raw_liab = analyze_sequence_liabilities(ef_seq)
        assert raw_liab["n_liabilities"] == 3  # 2x DG + 1x DP
        exempt_liab = analyze_sequence_liabilities(ef_seq, exempt_positions=set(range(7, 19)))
        assert exempt_liab["n_liabilities"] == 1  # Seul DP hors motif reste pénalisé
        assert len(exempt_liab["exempted"]) == 2

    def test_boltzgen_adaptive_3d_fluorophore_locking(self, tmp_path: Path):
        """Vérifie le verrouillage 3D conjoint motif+cible+fluorophore adaptatif (tous modes + tout fluo)."""
        import gemmi
        import yaml
        from rdkit import Chem
        from optobind_ai.modules.boltz2 import compute_boltz2_consensus_score
        from optobind_ai.modules.generators import build_boltzgen_yaml

        # 0. Vérifier DFHO_fluorogen.sdf (si présent localement) et DFHBI-1T.sdf (suivi Git)
        dfho_sdf = Path("inputs/ligands/DFHO_fluorogen.sdf")
        dfhbi_sdf = Path("inputs/ligands/DFHBI-1T.sdf")
        if dfho_sdf.is_file():
            m_dfho = Chem.RemoveHs(Chem.SDMolSupplier(str(dfho_sdf), removeHs=False)[0])
            assert m_dfho.GetNumAtoms() == 20
            assert len(Chem.FindMolChiralCenters(m_dfho)) == 0
            alt_fluo_sdf = dfho_sdf
            alt_heavy = 20
        else:
            alt_fluo_sdf = dfhbi_sdf
            alt_heavy = 22

        # 1. Mode metal_site avec swap de fluorophore à la volée (target Zn2+ 1A1L -> DFHO / DFHBI-1T)
        tgt_metal = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        yml_m, proto_m = build_boltzgen_yaml(
            target_pdb=tgt_metal,
            ligand_file=alt_fluo_sdf,
            backbone_len=(105, 130),
            output_yaml=tmp_path / "metal_dfho.yaml",
            cfg={"boltzgen_3d_motif": True, "boltzgen_lock_fluorophore": True, "boltzgen_allosteric_distance": 6.8},
        )
        assert proto_m == "protein-small_molecule"
        spec_m = yaml.safe_load(yml_m.read_text(encoding="utf-8"))
        fblk = spec_m["entities"][0]["file"]
        assert fblk["structure_groups"] == "all"
        inc_ids = {c["chain"]["id"]: c["chain"] for c in fblk["include"]}
        assert "A" in inc_ids and "M" in inc_ids and "L" in inc_ids
        assert "smiles" in inc_ids["L"]
        # Vérifier le mmCIF généré (_entity_poly_seq + LIG1 avec les atomes lourds exacts)
        cif_m = tmp_path / fblk["path"]
        blk_m = gemmi.cif.read_file(str(cif_m)).sole_block()
        assert len(list(blk_m.find(["_entity_poly_seq.entity_id", "_entity_poly_seq.num", "_entity_poly_seq.mon_id"]))) >= 4
        st_m = gemmi.make_structure_from_block(blk_m)
        sub_m = {sc.subchain_id(): [r for r in sc] for sc in st_m[0].subchains()}
        assert sub_m["L"][0].name == "LIG1"
        assert len(sub_m["L"][0]) == alt_heavy

        # 2. Mode ligand_pocket + biosenseur (2 ligands verrouillés 3D : T=LIG1 cible + L=LIG2 fluo)
        lp_pdb = tmp_path / "pocket_bio.pdb"
        lp_pdb.write_text(
            "REMARK   1 OPTOBIND TARGET BUILDER | mode=ligand_pocket\n"
            "REMARK   2 OPTOBIND BIOSENSOR: true\n"
            "REMARK   3 OPTOBIND TARGET_LIGAND_SMILES: c1ccc(O)cc1\n"
            "REMARK   4 OPTOBIND CONTIGS: 20-30,A1-2,60-80\n"
            "ATOM      1  CA  PHE A   1       0.000   0.000   0.000  1.00 20.00           C\n"
            "ATOM      2  CA  TYR A   2       3.800   0.000   0.000  1.00 20.00           C\n"
            "TER\n"
            "END\n",
            encoding="utf-8",
        )
        yml_lp, proto_lp = build_boltzgen_yaml(
            target_pdb=lp_pdb,
            ligand_file=dfhbi_sdf,
            backbone_len=(105, 130),
            output_yaml=tmp_path / "lp_bio.yaml",
            cfg={"boltzgen_3d_motif": True, "boltzgen_lock_fluorophore": True},
        )
        assert proto_lp == "protein-small_molecule"
        spec_lp = yaml.safe_load(yml_lp.read_text(encoding="utf-8"))
        fblk_lp = spec_lp["entities"][0]["file"]
        inc_lp = {c["chain"]["id"]: c["chain"] for c in fblk_lp["include"]}
        assert "T" in inc_lp and "L" in inc_lp
        st_lp = gemmi.make_structure_from_block(gemmi.cif.read_file(str(tmp_path / fblk_lp["path"])).sole_block())
        sub_lp = {sc.subchain_id(): [r for r in sc] for sc in st_lp[0].subchains()}
        assert sub_lp["T"][0].name == "LIG1" and sub_lp["L"][0].name == "LIG2"

        # 3. Mode protein_binder + biosenseur (cible A + hotspots + L=LIG1 verrouillé à l'interface)
        pb_pdb = tmp_path / "pb_bio.pdb"
        pb_pdb.write_text(
            "REMARK   1 OPTOBIND TARGET BUILDER | mode=protein_binder\n"
            "REMARK   2 OPTOBIND BIOSENSOR: true\n"
            "REMARK   3 OPTOBIND HOTSPOTS: A10,A11\n"
            "ATOM      1  CA  ALA A  10       0.000   0.000   0.000  1.00 20.00           C\n"
            "ATOM      2  CA  VAL A  11       3.800   0.000   0.000  1.00 20.00           C\n"
            "ATOM      3  CA  LEU A  12       7.600   0.000   0.000  1.00 20.00           C\n"
            "TER\n"
            "END\n",
            encoding="utf-8",
        )
        yml_pb, proto_pb = build_boltzgen_yaml(
            target_pdb=pb_pdb,
            ligand_file=alt_fluo_sdf,
            backbone_len=(90, 110),
            output_yaml=tmp_path / "pb_bio.yaml",
            cfg={"boltzgen_3d_motif": True, "boltzgen_lock_fluorophore": True},
        )
        assert proto_pb == "protein-small_molecule"
        spec_pb = yaml.safe_load(yml_pb.read_text(encoding="utf-8"))
        fblk_pb = spec_pb["entities"][1]["file"]
        assert fblk_pb["structure_groups"] == "all"
        btypes = {b["chain"]["id"]: b["chain"]["binding"] for b in fblk_pb["binding_types"]}
        assert btypes["A"] == "1,2" and btypes["L"] == "all"

        # 4. Garde-fou anti-illusion Boltz-2 : P(bind) < 0.50 pénalise le score consensus
        s_strong = compute_boltz2_consensus_score(chai_rmsd=0.6, boltz2_plddt=94.0, boltz2_iptm=0.92, bind_prob=0.85, delta_g_kcal=-9.0, ligand_shift_a=1.0, metal_shift_a=0.8)
        s_weak = compute_boltz2_consensus_score(chai_rmsd=0.6, boltz2_plddt=94.0, boltz2_iptm=0.92, bind_prob=0.25, delta_g_kcal=-6.9, ligand_shift_a=1.0, metal_shift_a=0.8)
        assert s_weak < s_strong - 15.0

        # 5. Vérifier que M/L sont AVANT A dans motif3d.cif & include: (invariance `fuse: A`)
        inc_order = [c["chain"]["id"] for c in fblk["include"]]
        assert inc_order[-1] == "A" and inc_order.index("M") < inc_order.index("A")
        sub_order = [sc.subchain_id() for sc in st_m[0].subchains()]
        assert sub_order[-1] == "A"

        # 6. Vérifier le gate anti-illusion post-validation (rétrograde Metal=0 / MetΔ>3 / Pbind<0.45 / Met-Lig>10.5)
        import logging
        from optobind_ai.modules.validation import apply_post_validation_biosensor_gate
        from optobind_ai.modules.biophysics import smart_pre_filter_sequences
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence, ValidationResult

        sc_g = Scaffold(index=0, pdb_path=tgt_metal, run_id="g", n_residues=20)
        sq_g = DesignedSequence(index=1, scaffold=sc_g, sequence="MKEAEKLAKELKAEIEKLAE", fasta_path=tmp_path / "g.fa", mpnn_score=0.5)
        vr_bad = ValidationResult(
            sequence=sq_g, pdb_path=tgt_metal, plddt_mean=95.0, rmsd=1.0, motif_rmsd=0.2,
            n_metal_coord=0, boltz2_metal_shift_a=18.0, boltz2_bind_prob=0.33, target_reporter_dist_a=13.5, passed=True,
        )
        dem = apply_post_validation_biosensor_gate([vr_bad], tgt_metal, {}, logging.getLogger("t"))
        assert dem == 1 and vr_bad.passed is False
        assert "Metal=0" in vr_bad.metadata.get("biosensor_gate_reasons", "")

        # 7. Filet de sécurité Pré-filtre : repêche Top-1 d'un scaffold à 1 liability si 0 survivant strict
        sq_l1 = DesignedSequence(index=1, scaffold=sc_g, sequence="MKEAEKDGAELKAEIEKLAE", fasta_path=tmp_path / "l1.fa", mpnn_score=0.55)
        sq_l1.metadata["mpnn_model"] = "ligandmpnn"
        kept_r, _ = smart_pre_filter_sequences(
            [sq_l1], tgt_metal,
            {"pre_filter": {"enabled": True, "max_liabilities": 0, "filter_cysteines": False, "avoid_neutral_pi": False, "top_k_per_scaffold": 2}},
        )
        assert len(kept_r) == 1 and kept_r[0] is sq_l1

    def test_apo_offtarget_active_smiles_dedup_and_switch_cap(self, tmp_path):
        """
        Vérifie les 3 correctifs issus de l'audit atomique 3D :
          1. Chai-1 Apo / Off-Target / Boltz-2 utilisent toujours le fluorophore actif
             du run (ligand_smiles) plutôt qu'un vieux REMARK OPTOBIND REPORTER_SDF.
          2. smart_pre_filter_sequences élimine les doublons exacts (intra-batch et existing_sequences).
          3. build_multistate_switch_fixed_positions borne le taux de ré-design sur parent fragile (pLDDT < 75).
        """
        from optobind_ai.modules.validation import _write_apo_chai_fasta, _write_competitor_chai_fasta
        from optobind_ai.modules.biophysics import smart_pre_filter_sequences
        from optobind_ai.modules.refinement import build_multistate_switch_fixed_positions
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence, ValidationResult

        # 1. PDB cible avec ancien REMARK pointant vers DFHBI-1T.sdf, alors que le run utilise DFHO
        dfho_smi = "CN1C(=O)/C(=C/c2cc(F)c(O)c(F)c2)N=C1/C=N/O"
        old_rep_sdf = Path("inputs/ligands/DFHBI-1T.sdf")
        tgt = tmp_path / "metal_stale_remark.pdb"
        tgt.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=metal_site, source=2CBA)\n"
            "REMARK   OPTOBIND BIOSENSOR: true\n"
            f"REMARK   OPTOBIND REPORTER_SDF: {old_rep_sdf.as_posix()}\n"
            "ATOM      1  CA  HIS A   1       0.000   0.000   0.000  1.00 20.00           C\n"
            "HETATM    2 ZN    ZN A 100       2.000   0.000   0.000  1.00 20.00          ZN\n"
            "END\n",
            encoding="utf-8",
        )
        apo_fa = tmp_path / "apo.fasta"
        off_fa = tmp_path / "off.fasta"
        assert _write_apo_chai_fasta(apo_fa, "MKEAEKLAKELKAEIEKLAE", dfho_smi, tgt) is True
        _write_competitor_chai_fasta(off_fa, "MKEAEKLAKELKAEIEKLAE", dfho_smi, tgt, {"name": "Mg2+", "smiles": "[Mg+2]"})
        assert dfho_smi in apo_fa.read_text(encoding="utf-8")
        assert dfho_smi in off_fa.read_text(encoding="utf-8")
        assert "CC(F)(F)F" not in apo_fa.read_text(encoding="utf-8")
        assert "CC(F)(F)F" not in off_fa.read_text(encoding="utf-8")

        # 2. Déduplication exacte intra-batch + existing_sequences dans smart_pre_filter_sequences
        sc = Scaffold(index=1, pdb_path=tgt, run_id="d", n_residues=30)
        seq_a = "MKEAEKLAKELKAEIEKLAEELKAEIKKLAE"
        seq_b = "MKEAEKLAKELKAEVEKLAEELKAEIKKLAE"
        seq_old = "MKEAEKLAKELKAELEKLAEELKAEIKKLAE"
        s1 = DesignedSequence(index=1, scaffold=sc, sequence=seq_a, fasta_path=tmp_path / "1.fa", mpnn_score=0.45)
        s2 = DesignedSequence(index=2, scaffold=sc, sequence=seq_a, fasta_path=tmp_path / "2.fa", mpnn_score=0.52)
        s3 = DesignedSequence(index=3, scaffold=sc, sequence=seq_b, fasta_path=tmp_path / "3.fa", mpnn_score=0.48)
        s4 = DesignedSequence(index=4, scaffold=sc, sequence=seq_old, fasta_path=tmp_path / "4.fa", mpnn_score=0.60)
        for sx in (s1, s2, s3, s4):
            sx.metadata["mpnn_model"] = "ligandmpnn"
        kept, rej = smart_pre_filter_sequences(
            [s1, s2, s3, s4], tgt,
            {"pre_filter": {"enabled": True, "max_liabilities": 0, "filter_cysteines": False, "avoid_neutral_pi": False, "top_k_per_scaffold": 5, "existing_sequences": {seq_old}}},
        )
        assert [s.index for s in kept] == [2, 3]
        assert sum(1 for _, r in rej if "Doublon" in r) == 2

        # 3. Cap adaptatif du taux d'ouverture Multi-State Switch sur parent fragile (pLDDT < 75)
        long_seq = "A" * 100
        sq_f = DesignedSequence(index=1, scaffold=sc, sequence=long_seq, fasta_path=tmp_path / "f.fa", mpnn_score=0.5)
        vr_fragile = ValidationResult(sequence=sq_f, pdb_path=tgt, plddt_mean=69.0, rmsd=2.2, motif_rmsd=1.0)
        fixed_p, open_p = build_multistate_switch_fixed_positions(vr_fragile, [1, 2, 3], apo_pdb=None)
        assert len(open_p) <= 15
        assert len(fixed_p) + len(open_p) == 100

    def test_universal_switch_trigger_and_core_facing_reporter_placement(self, tmp_path):
        """
        Vérifie les améliorations universelles (tout biosenseur, toute cible, tout fluorophore) :
          1. Module 3bis-Switch ne se saute PAS sur un candidat mou (pLDDT < 88) ou à ΔPhoto inversé (< 0),
             mais se saute bien quand un champion robuste (pLDDT >= 88, ΔPhoto >= 0, Switch >= 35) existe.
          2. _place_allosteric_reporter avec core_dir place tout fluorophore côté cœur protéique
             (paroi partagée sans clash) au lieu de l'expulser dans le solvant opposé.
        """
        import logging
        import numpy as np
        from optobind_ai.modules.pdb_builder import _place_allosteric_reporter
        from optobind_ai.modules.refinement import run_multistate_switch_refinement
        from optobind_ai.utils.io_helpers import Scaffold, DesignedSequence, ValidationResult

        # 1. Placement sphérique orienté cœur (core_dir = +X) vs obstacle à l'origine
        rep_atoms = [
            {"atom_name": f"C{i}", "element": "C", "coord": np.array([float(i) * 1.2, 0.0, 0.0])}
            for i in range(5)
        ]
        anchor = np.array([0.0, 0.0, 0.0])
        # Motif en forme d'arc dont les terminaisons pointent vers +X (cœur futur)
        obstacles = np.array([
            [0.0, 0.0, 0.0],
            [2.0, 2.2, 0.0],
            [2.0, -2.2, 0.0],
            [3.2, 3.0, 0.0],
            [3.2, -3.0, 0.0],
        ], dtype=np.float64)
        placed = _place_allosteric_reporter(
            rep_atoms,
            anchor_coord=anchor,
            obstacle_coords=obstacles,
            target_distance=6.8,
            min_clearance=3.4,
            core_dir=np.array([1.0, 0.0, 0.0]),
        )
        assert len(placed) == 5
        p_xyz = np.array([a["coord"] for a in placed])
        min_clear = float(np.min(np.linalg.norm(p_xyz[:, None, :] - obstacles[None, :, :], axis=-1)))
        com = np.mean(p_xyz, axis=0)
        assert min_clear >= 3.35
        assert com[0] > 0.0  # placé côté cœur (+X) plutôt que projeté en -X dans le solvant

        # 2. Switch skip gate : un candidat mou (pLDDT=84, ΔPhoto=-26, Switch=42) ne doit PAS sauter le cycle Switch
        pdb_stub = tmp_path / "stub.pdb"
        pdb_stub.write_text(
            "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 92.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        sc_a = Scaffold(index=1, pdb_path=pdb_stub, run_id="u", n_residues=20)
        sq_a = DesignedSequence(index=1, scaffold=sc_a, sequence="MKEAEKLAKELKAEIEKLAE", fasta_path=tmp_path / "a.fa", mpnn_score=0.5)
        sq_b = DesignedSequence(index=2, scaffold=sc_a, sequence="MKEAEKLAKELKAEVEKLAE", fasta_path=tmp_path / "b.fa", mpnn_score=0.5)
        vr_floppy = ValidationResult(
            sequence=sq_a, pdb_path=pdb_stub, plddt_mean=84.0, rmsd=2.9, motif_rmsd=0.3,
            allosteric_switch_score=42.0, delta_photophysics_on_off=-26.0, composite_score=60.0,
        )
        vr_solid_good_switch = ValidationResult(
            sequence=sq_b, pdb_path=pdb_stub, plddt_mean=93.0, rmsd=1.0, motif_rmsd=0.2,
            allosteric_switch_score=41.0, delta_photophysics_on_off=+18.0, composite_score=85.0,
        )
        cfg_sw = {
            "refinement": {"enabled": True, "multistate_switch": True, "target_min_switch": 35.0, "switch_skip_min_plddt": 88.0},
            "allostery": {"enabled": True},
        }
        # Avec un champion robuste + ΔPhoto >= 0 → skip immédiat (aucun nouveau scaffold créé)
        sc_out, _, _ = run_multistate_switch_refinement(
            validation_results=[vr_floppy, vr_solid_good_switch],
            scaffolds=[sc_a], sequences=[sq_a, sq_b],
            target_pdb=pdb_stub, ligand_file=Path("inputs/ligands/DFHO_fluorogen.sdf"),
            pdbs_dir=tmp_path / "pdbs", fasta_dir=tmp_path / "fasta",
            resolved_contigs="1-20", run_id="u", dry_run=True, cfg=cfg_sw, logger=logging.getLogger("t"),
        )
        assert len(sc_out) == 1
        # Avec UNIQUEMENT le candidat mou/inversé → NE saute PAS le Switch (crée scaffold_201 en dry_run)
        sc_out2, _, _ = run_multistate_switch_refinement(
            validation_results=[vr_floppy],
            scaffolds=[sc_a], sequences=[sq_a],
            target_pdb=pdb_stub, ligand_file=Path("inputs/ligands/DFHO_fluorogen.sdf"),
            pdbs_dir=tmp_path / "pdbs2", fasta_dir=tmp_path / "fasta2",
            resolved_contigs="1-20", run_id="u", dry_run=True, cfg=cfg_sw, logger=logging.getLogger("t"),
        )
        assert len(sc_out2) == 2 and sc_out2[-1].index == 201

    def test_score_scaffold_pocket_burial_core_vs_surface(self, tmp_path):
        """
        Vérifie le scoring géométrique 3D post-BoltzGen (score_scaffold_pocket_burial) :
          - Un fluorophore enfermé dans une vraie cavité 3D (6/6 axes, r/Rg ≈ 0, contacts >= 12)
            doit scorer nettement plus haut (>= 80/100) qu'un fluorophore posé en surface (<= 35/100).
        """
        import math
        from optobind_ai.modules.generators import score_scaffold_pocket_burial

        def _make_scaffold(path: Path, lig_offset: tuple[float, float, float]) -> None:
            lines: list[str] = []
            serial = 1
            res_id = 1
            # Coquille protéique sphérique (rayon 4.2 Å + couche externe 8.5 Å) centrée à l'origine
            golden = math.pi * (3.0 - math.sqrt(5.0))
            for radius, n_pts in ((4.2, 20), (8.5, 24)):
                for k in range(n_pts):
                    y = 1.0 - (k / float(n_pts - 1)) * 2.0
                    r = math.sqrt(max(0.0, 1.0 - y * y))
                    th = golden * k
                    x = math.cos(th) * r * radius
                    z = math.sin(th) * r * radius
                    lines.append(
                        f"ATOM  {serial:5d}  CA  ALA A{res_id:4d}    {x:8.3f}{y * radius:8.3f}{z:8.3f}  1.00 20.00           C\n"
                    )
                    serial += 1
                    res_id += 1
            # Ion métallique à 6.5 Å du centre + 3 oxygènes coordinateurs intactes (2.3 Å)
            for idx_d, (dx, dy, dz) in enumerate(((2.3, 0.0, 0.0), (0.0, 2.3, 0.0), (0.0, -2.3, 0.0)), 1):
                lines.append(
                    f"ATOM  {serial:5d}  OD1 ASP A{res_id:4d}    {6.5 + dx:8.3f}{dy:8.3f}{dz:8.3f}  1.00 20.00           O\n"
                )
                serial += 1
                res_id += 1
            lines.append(f"HETATM{serial:5d} CA    CA M   1       6.500   0.000   0.000  1.00 20.00          CA\n")
            serial += 1
            # Fluorophore 5 atomes centré sur lig_offset
            ox, oy, oz = lig_offset
            for i in range(5):
                lines.append(
                    f"HETATM{serial:5d}  C{i+1:<2d} LIG L   1    {ox + (i - 2) * 0.6:8.3f}{oy:8.3f}{oz:8.3f}  1.00 20.00           C\n"
                )
                serial += 1
            lines.append("END\n")
            path.write_text("".join(lines), encoding="utf-8")

        buried_pdb = tmp_path / "buried.pdb"
        surface_pdb = tmp_path / "surface.pdb"
        _make_scaffold(buried_pdb, (0.0, 0.0, 0.0))
        _make_scaffold(surface_pdb, (0.0, 0.0, 12.2))

        b_res = score_scaffold_pocket_burial(buried_pdb)
        s_res = score_scaffold_pocket_burial(surface_pdb)

        assert b_res["has_ligand"] is True and s_res["has_ligand"] is True
        assert b_res["enclosure_axes"] == 6
        assert b_res["contacts"] >= 14
        assert b_res["pocket_burial_score"] >= 75.0
        assert s_res["pocket_burial_score"] <= 35.0
        assert b_res["pocket_burial_score"] > s_res["pocket_burial_score"] + 45.0

        # Vérifier aussi qu'une cavité enfouie avec clashs (< 1.8 Å) est sévèrement pénalisée
        clash_pdb = tmp_path / "clashing.pdb"
        clash_pdb.write_text(
            buried_pdb.read_text(encoding="utf-8").replace(
                "END\n",
                "ATOM     99  CB  ALA A  99       0.000   0.000   0.200  1.00 20.00           C\nEND\n",
            ),
            encoding="utf-8",
        )
        c_res = score_scaffold_pocket_burial(clash_pdb)
        assert c_res["n_clashes"] >= 3
        assert c_res["pocket_burial_score"] < b_res["pocket_burial_score"] - 40.0

    def test_anti_illusion_gate_no_untested_pass_and_switch_distance_guard(self, tmp_path):
        """
        Vérifie la fermeture hermétique des 2 failles détectées sur le run A100 :
          1. Allostérie ON/OFF et Boltz-2 priorisent les PASS géométriquement couplés
             (métal intact + cible↔fluo <= 10.5 Å) et couvrent tous les PASS viables au-delà de top_k.
          2. apply_post_validation_biosensor_gate interdit qu'un candidat non testé
             (Boltz2=N/A ou Switch=N/A quand le module a tourné), tordu (Photo < 35) ou inversé (ΔPhoto < -5)
             conserve PASS, tout en préservant les vrais biosenseurs validés et les binders non-biosenseurs.
          3. run_multistate_switch_refinement refuse qu'un leurre découplé (Met-Lig=27.6 Å) ou
             à fluorophore éteint (Photo < 35) court-circuite le cycle Multi-State Switch.
        """
        import logging
        from optobind_ai.modules.boltz2 import run_boltz2_orthogonal_validation
        from optobind_ai.modules.refinement import run_multistate_switch_refinement
        from optobind_ai.modules.validation import (
            apply_post_validation_biosensor_gate,
            run_differential_allostery_validation,
        )
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_anti_illusion")
        tgt_bio = tmp_path / "metal_bio.pdb"
        tgt_bio.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=metal_site, source=1CLL)\n"
            "REMARK   OPTOBIND BIOSENSOR: true\n"
            "ATOM      1  CA  ASP A   1       0.000   0.000   0.000  1.00 92.00           C\n"
            "HETATM    2 CA    CA A 100       2.300   0.000   0.000  1.00 92.00          CA\n"
            "END\n",
            encoding="utf-8",
        )
        tgt_binder = tmp_path / "pure_binder.pdb"
        tgt_binder.write_text(
            "REMARK   OptoBind-AI Automated Target PDB Builder (mode=protein_binder, source=TEST)\n"
            "REMARK   OPTOBIND BIOSENSOR: false\n"
            "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 92.00           C\n"
            "END\n",
            encoding="utf-8",
        )
        lig = Path("inputs/ligands/DFHBI-1T.sdf")

        def _mk(idx: int, score: float, dist: float, metal: int = 6, photo: float = 65.0, passed: bool = True) -> ValidationResult:
            sc = Scaffold(index=idx, pdb_path=tgt_bio, run_id="t", n_residues=20)
            sq = DesignedSequence(
                index=idx, scaffold=sc,
                sequence=f"MKEAEKLAKELKAEIEKL{'A' if idx % 2 == 0 else 'V'}E",
                fasta_path=tmp_path / f"s{idx}.fa", mpnn_score=0.5,
            )
            return ValidationResult(
                sequence=sq, pdb_path=tgt_bio, plddt_mean=93.5, rmsd=0.6, motif_rmsd=0.3,
                n_metal_coord=metal, target_reporter_dist_a=dist, photophysics_score=photo,
                composite_score=score, passed=passed,
            )

        # 1. Un leurre découplé (27.6 Å, score 89) ne doit pas évincer 2 PASS couplés (7.4 Å, 8.9 Å)
        decoy_far = _mk(1, score=89.0, dist=27.6)
        coupled_a = _mk(2, score=77.8, dist=7.4)
        coupled_b = _mk(3, score=75.7, dist=8.9)
        coupled_c = _mk(4, score=74.0, dist=6.8)
        cfg_sel = {
            **DEFAULT_CONFIG,
            "allostery": {**DEFAULT_CONFIG["allostery"], "top_k": 2, "include_all_passed": True, "max_passed_eval": 6},
            "boltz2": {**DEFAULT_CONFIG["boltz2"], "top_k": 2, "include_all_passed": True, "max_passed_eval": 6},
        }
        run_differential_allostery_validation(
            [decoy_far, coupled_a, coupled_b, coupled_c], lig, tgt_bio, tmp_path / "allo", True, cfg_sel, logger
        )
        # Les 3 PASS couplés doivent tous être testés (et même au-delà de top_k=2), pas le leurre à 27.6 Å
        assert coupled_a.allosteric_switch_score is not None
        assert coupled_b.allosteric_switch_score is not None
        assert coupled_c.allosteric_switch_score is not None
        assert decoy_far.allosteric_switch_score is None

        run_boltz2_orthogonal_validation(
            [decoy_far, coupled_a, coupled_b, coupled_c], lig, tgt_bio, tmp_path / "b2", True, cfg_sel, logger
        )
        assert coupled_a.boltz2_consensus_score is not None
        assert coupled_b.boltz2_consensus_score is not None
        assert coupled_c.boltz2_consensus_score is not None
        assert decoy_far.boltz2_consensus_score is None

        # 2. Gate Anti-Illusion : bloque N/A (Boltz2/Allo), fluo tordu (Photo<35), switch faible/inversé ; préserve vrai biosenseur
        true_bio = _mk(10, score=84.0, dist=7.2, photo=68.0)
        true_bio.allosteric_switch_score = 42.0
        true_bio.delta_photophysics_on_off = +24.0
        true_bio.boltz2_plddt = 94.0
        true_bio.boltz2_consensus_score = 78.0
        true_bio.boltz2_ligand_shift_a = 1.8
        true_bio.boltz2_metal_shift_a = 0.5
        true_bio.boltz2_bind_prob = 0.72

        untested_pass = _mk(11, score=77.8, dist=7.5, photo=62.0)  # Boltz2=N/A & Switch=N/A
        twisted_pass = _mk(12, score=76.0, dist=7.5, photo=23.0)   # DFHO tordu (éteint)
        twisted_pass.allosteric_switch_score = 38.0
        twisted_pass.delta_photophysics_on_off = +10.0
        twisted_pass.boltz2_plddt = 93.0
        twisted_pass.boltz2_consensus_score = 72.0
        twisted_pass.boltz2_ligand_shift_a = 1.9
        twisted_pass.boltz2_metal_shift_a = 0.4
        twisted_pass.boltz2_bind_prob = 0.70

        inverted_pass = _mk(13, score=80.0, dist=8.0, photo=55.0)  # Switch inversé ΔPhoto=-45
        inverted_pass.allosteric_switch_score = 22.0
        inverted_pass.delta_photophysics_on_off = -45.0
        inverted_pass.boltz2_plddt = 93.0
        inverted_pass.boltz2_consensus_score = 70.0
        inverted_pass.boltz2_ligand_shift_a = 2.0
        inverted_pass.boltz2_metal_shift_a = 0.5
        inverted_pass.boltz2_bind_prob = 0.65

        n_dem = apply_post_validation_biosensor_gate(
            [true_bio, untested_pass, twisted_pass, inverted_pass], tgt_bio, DEFAULT_CONFIG, logger
        )
        assert n_dem == 3
        assert true_bio.passed is True
        assert untested_pass.passed is False
        assert "Boltz2=N/A" in untested_pass.metadata["biosensor_gate_reasons"]
        assert "Allostérie ON/OFF=N/A" in untested_pass.metadata["biosensor_gate_reasons"]
        assert twisted_pass.passed is False and "Photo=" in twisted_pass.metadata["biosensor_gate_reasons"]
        assert inverted_pass.passed is False and "ΔPhoto=" in inverted_pass.metadata["biosensor_gate_reasons"]

        # Un binder pur (OPTOBIND BIOSENSOR: false) validé Boltz-2 sans Switch/Photo doit rester PASS
        pure_b = _mk(14, score=82.0, dist=0.0, metal=0, photo=0.0)
        pure_b.target_reporter_dist_a = None
        pure_b.photophysics_score = None
        pure_b.boltz2_plddt = 92.0
        pure_b.boltz2_consensus_score = 74.0
        pure_b.boltz2_bind_prob = 0.75
        assert apply_post_validation_biosensor_gate([pure_b], tgt_binder, DEFAULT_CONFIG, logger) == 0
        assert pure_b.passed is True

        # 3. Switch Skip Gate : un leurre à 27.6 Å avec Switch=38 et ΔPhoto=+42.5 NE DOIT PAS sauter Module 3bis-Switch
        far_sw = _mk(20, score=88.9, dist=27.6, photo=59.2)
        far_sw.allosteric_switch_score = 38.0
        far_sw.delta_photophysics_on_off = +42.5
        coupled_dim = _mk(21, score=77.0, dist=7.4, photo=23.0)
        coupled_dim.allosteric_switch_score = 40.0
        coupled_dim.delta_photophysics_on_off = +15.0

        cfg_sw = {
            **DEFAULT_CONFIG,
            "refinement": {**DEFAULT_CONFIG["refinement"], "enabled": True, "multistate_switch": True, "target_min_switch": 35.0},
            "allostery": {**DEFAULT_CONFIG["allostery"], "enabled": True},
        }
        sc_sw, _, _ = run_multistate_switch_refinement(
            validation_results=[far_sw, coupled_dim],
            scaffolds=[far_sw.sequence.scaffold, coupled_dim.sequence.scaffold],
            sequences=[far_sw.sequence, coupled_dim.sequence],
            target_pdb=tgt_bio, ligand_file=lig,
            pdbs_dir=tmp_path / "sw_pdbs", fasta_dir=tmp_path / "sw_fa",
            resolved_contigs="1-20", run_id="sw", dry_run=True, cfg=cfg_sw, logger=logger,
        )
        # Switch DOIT s'être déclenché (nouveaux scaffolds 201+) et avoir choisi coupled_dim en Parent #1 avant far_sw !
        assert len(sc_sw) > 2
        assert sc_sw[2].metadata.get("refined_from") == coupled_dim.sequence.name

    def test_max_clashes_gate_and_boltzgen_vram_autoscaling_anti_oom(self, tmp_path):
        """
        Vérifie :
          1. Le seuil éliminatoire ``max_clashes`` dans ValidationResult.validate() (1 toléré par défaut, >=2 FAIL, 0 strict).
          2. L'auto-scaling VRAM multi-GPU BoltzGen (T4 / L4 / A100-40 / A100-80 / grande protéine > 250 AA / CPU).
          3. Le garde-fou anti-OOM automatique dans run_boltzgen() : si le batch parallèle OOM,
             bascule automatiquement en mode sûr (1 worker, --diffusion_batch_size 1) sans faire planter le run.
        """
        import logging
        import os
        import stat
        import sys
        from optobind_ai.modules.generators import (
            detect_optimal_boltzgen_parallelism,
            run_boltzgen,
        )
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        # 1. ValidationResult.validate() : max_clashes
        sc = Scaffold(index=0, pdb_path=tmp_path / "s.pdb", run_id="c", n_residues=30)
        sq = DesignedSequence(index=1, scaffold=sc, sequence="A" * 30, fasta_path=tmp_path / "s.fa")
        for clashes, max_c, expected in [
            (0, 1, True),
            (1, 1, True),
            (2, 1, False),
            (1, 0, False),
            (3, None, True),
        ]:
            vr = ValidationResult(
                sequence=sq, pdb_path=tmp_path / "p.pdb",
                plddt_mean=93.5, rmsd=0.6, motif_rmsd=0.3,
                n_clashes=clashes, n_unpaired_cys=0, n_liabilities=0,
                hydrophobic_sasa_pct=15.0, coil_pct=20.0,
                ramachandran_outliers_pct=0.0, delta_sasa=600.0, hbond_density=0.5,
            )
            vr.validate(max_clashes=max_c)
            assert vr.passed is expected

        # 2. Auto-scaling VRAM multi-GPU BoltzGen (T4 / L4 / A100-40 / A100-80 / >250 AA / CPU)
        assert detect_optimal_boltzgen_parallelism(32, 150, min_seq_len=120, free_vram_gb_override=14.8) == (1, 2)  # T4
        assert detect_optimal_boltzgen_parallelism(32, 150, min_seq_len=120, free_vram_gb_override=22.0) == (2, 2)  # L4
        assert detect_optimal_boltzgen_parallelism(32, 150, min_seq_len=120, free_vram_gb_override=39.0) == (4, 3)  # A100-40 (4w × b=3, évite contention startup 6w)
        w80, b80 = detect_optimal_boltzgen_parallelism(48, 150, min_seq_len=120, free_vram_gb_override=78.0)        # A100-80 / H100
        assert w80 == 6 and b80 == 4
        # Garde-fou longueur > 250 AA et > 400 AA sur A100-40
        w_big, b_big = detect_optimal_boltzgen_parallelism(20, 300, min_seq_len=260, free_vram_gb_override=39.0)
        assert w_big == 2 and b_big <= 2
        w_huge, b_huge = detect_optimal_boltzgen_parallelism(20, 450, min_seq_len=420, free_vram_gb_override=39.0)
        assert w_huge == 2 and b_huge == 1
        # CPU -> (1, 1)
        assert detect_optimal_boltzgen_parallelism(32, 150, use_cuda=False) == (1, 1)

        # 3. Test end-to-end du repli anti-OOM sur un faux exécutable boltzgen (POSIX / WSL)
        if os.name != "nt":
            fake_bg = tmp_path / "fake_boltzgen.py"
            fake_bg.write_text(
                f"#!{sys.executable}\n"
                "import pathlib, sys\n"
                "args = sys.argv[1:]\n"
                "out_dir = pathlib.Path(args[args.index('--output') + 1])\n"
                "n_des = int(args[args.index('--num_designs') + 1])\n"
                "bsize = int(args[args.index('--diffusion_batch_size') + 1]) if '--diffusion_batch_size' in args else 1\n"
                "if bsize > 1:\n"
                "    print('torch.OutOfMemoryError: CUDA out of memory.', flush=True)\n"
                "    sys.exit(1)\n"
                "d = out_dir / 'intermediate_designs'\n"
                "d.mkdir(parents=True, exist_ok=True)\n"
                "for i in range(n_des):\n"
                "    (d / f'design_{i:02d}.pdb').write_text(\n"
                "        'ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\\n'\n"
                "        'ATOM      2  CA  GLY A   2       3.800   0.000   0.000  1.00 20.00           C\\n'\n"
                "        'END\\n', encoding='utf-8')\n"
                "print('Design finished.', flush=True)\n",
                encoding="utf-8",
            )
            fake_bg.chmod(fake_bg.stat().st_mode | stat.S_IEXEC)
            tgt = Path("inputs/targets/zn2+_1a1l_auto.pdb")
            lig = Path("inputs/ligands/DFHBI-1T.sdf")
            scaffolds = run_boltzgen(
                target_pdb=tgt,
                ligand_file=lig,
                output_dir=tmp_path / "out_bg",
                n_variants=2,
                backbone_len=(120, 150),
                run_id="oom_test",
                cfg={
                    "boltzgen_bin": str(fake_bg),
                    "boltzgen_workers": 2,
                    "boltzgen_diffusion_batch_size": 2,
                    "boltzgen_oversample_factor": 1.0,
                    "boltzgen_steps": ["design"],
                    "use_cuda": True,
                },
                logger=logging.getLogger("test_oom"),
            )
            assert len(scaffolds) == 2
            assert all(s.pdb_path.is_file() for s in scaffolds)

    def test_multistate_negative_design_photophysics_bias_and_boltz2_maturation(self, tmp_path):
        """
        Vérifie les améliorations majeures #1 et #2 (100 % universelles) :
          1. Design négatif multi-états (compute_negative_design_bias_from_logprobs) :
             pénalise les AA favorisés en Apo / Off-Target, exclut motif & omit_aa, borne à ±max_bias.
          2. Biais photophysique 3D (build_photophysics_pocket_bias) :
             détecte automatiquement l'étau π-π face au plan SVD du chromophore et les ancres H-bond face aux O/N.
          3. Maturation d'affinité & photophysique guidée par Boltz-2 (Module 3quater, run_boltz2_pocket_maturation) :
             - saute si les champions sont déjà élites (P(bind)>=0.55, Photo>=50, LigΔ<=3.5),
             - sinon génère scaffold_301, ouvre uniquement la coquille fluo, crible en Boltz-2 et promeut en Chai-1 + Allostérie.
        """
        import logging
        import numpy as np
        from optobind_ai.colab_worker import JobRecord
        from optobind_ai.modules.refinement import (
            build_photophysics_pocket_bias,
            build_pocket_maturation_fixed_positions,
            compute_negative_design_bias_from_logprobs,
            merge_aa_biases,
            run_boltz2_pocket_maturation,
        )
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_maturation")
        alphabet = "ACDEFGHIKLMNPQRSTVWYX"

        # 1. Design négatif multi-états : pos 2 (mutable) favorise fortement 'A' en Apo et 'L' en Off-Target
        apo_lp = np.full((5, 21), -3.5, dtype=np.float64)
        apo_lp[1, alphabet.index("A")] = -0.1   # très favorable en Apo -> doit être pénalisé (< 0)
        apo_lp[1, alphabet.index("W")] = -7.0   # défavorable en Apo -> doit être encouragé (> 0)
        off_lp = np.full((5, 21), -3.5, dtype=np.float64)
        off_lp[1, alphabet.index("L")] = -0.1   # très favorable en Off-Target -> pénalisé (< 0)
        res_names = {i: f"A{i + 1}" for i in range(5)}

        neg_bias = compute_negative_design_bias_from_logprobs(
            apo_score_data={"log_probs": apo_lp, "residue_names": res_names, "alphabet": alphabet},
            offtarget_score_data={"log_probs": off_lp, "residue_names": res_names, "alphabet": alphabet},
            redesign_positions=[2, 4],
            alpha_apo=0.50,
            beta_offtarget=0.30,
            max_abs_bias=2.0,
            omit_aa="C",
        )
        assert "A2" in neg_bias and "A1" not in neg_bias and "A3" not in neg_bias
        assert "C" not in neg_bias["A2"]
        assert neg_bias["A2"]["A"] < -1.0
        assert neg_bias["A2"]["W"] > 1.0
        assert neg_bias["A2"]["L"] < -0.5
        assert all(-2.0 <= v <= 2.0 for v in neg_bias["A2"].values())

        # 2. Biais photophysique 3D : chromophore plan dans XY + phénolate O en (2.8, 0, 0)
        complex_pdb = tmp_path / "flr_complex.pdb"
        lines = [
            # Res 1 : face au plan π (z = +3.8 Å) -> doit déclencher étau π-π (W/Y/F > 0, G < 0)
            "ATOM      1  CA  ALA A   1       0.000   0.000   4.200  1.00 92.00           C\n",
            "ATOM      2  CB  ALA A   1       0.000   0.000   3.600  1.00 92.00           C\n",
            # Res 2 : dans le plan XY face à l'oxygène O1 (x=2.8) -> doit déclencher H-bond (R/H/Q > 0)
            "ATOM      3  CA  ALA A   2       6.000   0.000   0.200  1.00 92.00           C\n",
            "ATOM      4  CB  ALA A   2       5.600   0.000   0.100  1.00 92.00           C\n",
            # Res 3 : loin (x=25) -> aucun biais
            "ATOM      5  CA  ALA A   3      25.000   0.000   0.000  1.00 92.00           C\n",
            # Chromophore plan dans le plan Z=0 (5 atomes C + 1 oxygène phénolate O1)
            "HETATM    6  C1  LIG L   1      -1.400   0.000   0.000  1.00 20.00           C\n",
            "HETATM    7  C2  LIG L   1       0.000   1.200   0.000  1.00 20.00           C\n",
            "HETATM    8  C3  LIG L   1       0.000  -1.200   0.000  1.00 20.00           C\n",
            "HETATM    9  C4  LIG L   1       1.400   0.000   0.000  1.00 20.00           C\n",
            "HETATM   10  O1  LIG L   1       2.800   0.000   0.000  1.00 20.00           O\n",
            "END\n",
        ]
        complex_pdb.write_text("".join(lines), encoding="utf-8")

        photo_bias, p_stats = build_photophysics_pocket_bias(complex_pdb, [1, 2, 3], omit_aa="C")
        assert 1 in p_stats["pi_stack_positions"]
        assert 2 in p_stats["hbond_positions"]
        assert "A3" not in photo_bias
        assert photo_bias["A1"]["W"] > 0.5 and photo_bias["A1"]["G"] < -0.3
        assert photo_bias["A2"]["R"] > 0.5 and photo_bias["A2"]["H"] > 0.5

        merged = merge_aa_biases(neg_bias, photo_bias, max_abs_bias=2.5)
        assert "A1" in merged and "A2" in merged
        assert all(-2.5 <= v <= 2.5 for d in merged.values() for v in d.values())

        fixed_m, open_m = build_pocket_maturation_fixed_positions(
            complex_pdb, n_res=3, motif_positions=[3], shell_cutoff=5.5, min_open=1, max_open=2
        )
        assert 3 in fixed_m and set(open_m) == {1, 2}

        # 3. Module 3quater (run_boltz2_pocket_maturation) en dry-run : skip si élites, sinon maturation + promotion
        tgt = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig = Path("inputs/ligands/DFHBI-1T.sdf")
        sc_m = Scaffold(index=101, pdb_path=complex_pdb, run_id="mat", n_residues=30)
        sq_m = DesignedSequence(index=8, scaffold=sc_m, sequence="A" * 30, fasta_path=tmp_path / "m8.fa", mpnn_score=0.45)

        # Cas A : quasi-champion consensus (P(bind)=0.44, Photo=22) -> DOIT déclencher Module 3quater
        vr_near = ValidationResult(
            sequence=sq_m, pdb_path=complex_pdb, plddt_mean=95.0, rmsd=0.4, motif_rmsd=0.2,
            n_metal_coord=4, target_reporter_dist_a=7.5, photophysics_score=22.0,
            boltz2_plddt=94.0, boltz2_iptm=0.82, boltz2_chai_rmsd=0.4,
            boltz2_ligand_shift_a=2.5, boltz2_metal_shift_a=0.4, boltz2_bind_prob=0.44,
            boltz2_delta_g_kcal=-7.2, boltz2_kd_um=4.8, boltz2_consensus_score=67.0,
            composite_score=86.0, passed=True,
        )
        cfg_mat = {
            **DEFAULT_CONFIG,
            "refinement": {
                **DEFAULT_CONFIG["refinement"],
                "enabled": True, "boltz2_maturation": True, "maturation_top_k": 1,
                "maturation_num_seq_per_parent": 4, "maturation_batch_per_parent": 2,
                "maturation_promote_top_k": 1, "target_min_pass": 1,
            },
        }
        sc_out, seq_out, val_out = run_boltz2_pocket_maturation(
            validation_results=[vr_near], scaffolds=[sc_m], sequences=[sq_m],
            target_pdb=tgt, ligand_file=lig,
            pdbs_dir=tmp_path / "mat_pdbs", fasta_dir=tmp_path / "mat_fa",
            resolved_contigs="auto", run_id="mat", dry_run=True, cfg=cfg_mat, logger=logger,
        )
        assert len(sc_out) == 2 and sc_out[-1].index == 301
        assert sc_out[-1].metadata.get("refinement_mode") == "boltz2_maturation"
        assert sc_out[-1].metadata.get("use_side_chain_context") is True
        assert len(val_out) == 2
        promoted = val_out[-1]
        assert promoted.boltz2_consensus_score is not None
        assert promoted.allosteric_switch_score is not None

        # Cas B : déjà élite (P(bind)=0.82, Photo=75, LigΔ=1.8) -> DOIT sauter 3quater
        vr_elite = ValidationResult(
            sequence=sq_m, pdb_path=complex_pdb, plddt_mean=95.0, rmsd=0.4, motif_rmsd=0.2,
            n_metal_coord=4, target_reporter_dist_a=7.2, photophysics_score=75.0,
            boltz2_plddt=95.0, boltz2_iptm=0.88, boltz2_chai_rmsd=0.4,
            boltz2_ligand_shift_a=1.8, boltz2_metal_shift_a=0.4, boltz2_bind_prob=0.82,
            boltz2_delta_g_kcal=-9.6, boltz2_kd_um=0.09, boltz2_consensus_score=88.0,
            composite_score=91.0, passed=True,
        )
        sc_skip, _, val_skip = run_boltz2_pocket_maturation(
            validation_results=[vr_elite], scaffolds=[sc_m], sequences=[sq_m],
            target_pdb=tgt, ligand_file=lig,
            pdbs_dir=tmp_path / "mat_pdbs2", fasta_dir=tmp_path / "mat_fa2",
            resolved_contigs="auto", run_id="mat2", dry_run=True, cfg=cfg_mat, logger=logger,
        )
        assert len(sc_skip) == 1 and len(val_skip) == 1

        # Stage tracker Studio/Colab
        job = JobRecord("test_3q")
        job.append_log("MODULE 3quater : Maturation Poche guidée par Boltz-2")
        assert job.stage == "boltz2" and job.progress_pct >= 93

    def test_chai_funnel_boltz2_multiworker_and_sap_soluble_polish(self, tmp_path):
        """
        Vérifie les 3 améliorations (#1, #2, #3) sans aucune régression :
          1. Entonnoir Chai-1 Express -> HQ (select_chai_funnel_survivors : couplage + diversité scaffolds).
          2. Auto-scaling VRAM multi-workers Boltz-2 (T4/L4/A100-40/A100-80/>250AA/CPU) + repli anti-OOM réel.
          3. Score 3D SAP (patch hydrophobe collant vs surface soluble), gate max_sap_score,
             et polissage de surface SolubleMPNN (verrouille motif + poche <= 7.5 Å, ouvre hotspots SAP).
        """
        import json
        import logging
        import os
        import stat
        import sys
        from optobind_ai.modules.biophysics import analyze_spatial_aggregation_propensity
        from optobind_ai.modules.boltz2 import (
            detect_optimal_boltz2_parallelism,
            run_boltz2_orthogonal_validation,
        )
        from optobind_ai.modules.refinement import (
            build_surface_polish_fixed_positions,
            run_surface_soluble_polish,
        )
        from optobind_ai.modules.validation import select_chai_funnel_survivors
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_123")
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig = Path("inputs/ligands/DFHBI-1T.sdf")

        # ── 1. Entonnoir Chai-1 Express -> HQ ────────────────────────────────
        def _mk_exp(sc_i: int, sq_i: int, score: float, dist: float, plddt: float = 90.0) -> ValidationResult:
            sc = Scaffold(index=sc_i, pdb_path=tgt_zn, run_id="f", n_residues=30)
            sq = DesignedSequence(index=sq_i, scaffold=sc, sequence="A" * 30, fasta_path=tmp_path / f"f{sc_i}_{sq_i}.fa")
            return ValidationResult(
                sequence=sq, pdb_path=tgt_zn, plddt_mean=plddt, rmsd=0.8, motif_rmsd=0.3,
                n_metal_coord=4, target_reporter_dist_a=dist, composite_score=score,
            )

        e_far = _mk_exp(1, 1, score=89.0, dist=26.0)    # leurre découplé
        e_s2a = _mk_exp(2, 1, score=82.0, dist=7.5)     # scaffold 2 meilleur
        e_s2b = _mk_exp(2, 2, score=81.0, dist=7.8)     # scaffold 2 second
        e_s3a = _mk_exp(3, 1, score=76.0, dist=11.5)    # scaffold 3 (marge souple Express <= 12.5 Å)
        surv = select_chai_funnel_survivors([e_far, e_s2a, e_s2b, e_s3a], top_k=2, target_pdb=tgt_zn, cfg=DEFAULT_CONFIG)
        assert [v.sequence.scaffold.index for v in surv] == [2, 3]  # diversité + pas le leurre 26 Å !

        # ── 2. Boltz-2 multi-workers auto-VRAM + repli anti-OOM réel ─────────
        assert detect_optimal_boltz2_parallelism(12, 150, free_vram_gb_override=15.0) == 1  # T4
        assert detect_optimal_boltz2_parallelism(12, 150, free_vram_gb_override=22.0) == 2  # L4
        assert detect_optimal_boltz2_parallelism(12, 150, free_vram_gb_override=39.0) == 4  # A100-40
        assert detect_optimal_boltz2_parallelism(12, 150, free_vram_gb_override=78.0) == 6  # A100-80 / H100
        assert detect_optimal_boltz2_parallelism(12, 300, free_vram_gb_override=78.0) == 3  # >250 AA
        assert detect_optimal_boltz2_parallelism(12, 450, free_vram_gb_override=78.0) == 1  # >400 AA
        assert detect_optimal_boltz2_parallelism(12, 150, use_cuda=False) == 1

        if os.name != "nt":
            fake_boltz = tmp_path / "fake_boltz.py"
            fake_boltz.write_text(
                f"#!{sys.executable}\n"
                "import json, pathlib, sys\n"
                "args = sys.argv[1:]\n"
                "in_dir = pathlib.Path(args[1])\n"
                "out_dir = pathlib.Path(args[args.index('--out_dir') + 1])\n"
                "if out_dir.name == 'par_w01':\n"
                "    print('torch.OutOfMemoryError: CUDA out of memory.', flush=True)\n"
                "    sys.exit(1)\n"
                "for yf in sorted(in_dir.glob('*.yaml')):\n"
                "    jname = yf.stem\n"
                "    pdir = out_dir / 'boltz_results_in' / 'predictions' / jname\n"
                "    pdir.mkdir(parents=True, exist_ok=True)\n"
                "    (pdir / f'{jname}_model_0.pdb').write_text('ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 92.00           C\\nEND\\n')\n"
                "    (pdir / f'confidence_{jname}_model_0.json').write_text(json.dumps({'complex_plddt': 0.93, 'ligand_iptm': 0.85, 'ptm': 0.90}))\n"
                "    (pdir / f'affinity_{jname}.json').write_text(json.dumps({'affinity_probability_binary': 0.84, 'affinity_pred_value': -1.2}))\n"
                "print('100% done', flush=True)\n",
                encoding="utf-8",
            )
            fake_boltz.chmod(fake_boltz.stat().st_mode | stat.S_IEXEC)
            cands_b2 = [_mk_exp(i, 1, score=85.0 - i, dist=7.5) for i in range(4)]
            for c in cands_b2:
                c.passed = True
            b2_cfg = {
                **DEFAULT_CONFIG,
                "boltz2": {
                    **DEFAULT_CONFIG["boltz2"],
                    "boltz_bin": str(fake_boltz),
                    "workers": 2,
                    "top_k": 4,
                    "include_all_passed": True,
                },
            }
            run_boltz2_orthogonal_validation(cands_b2, lig, tgt_zn, tmp_path / "b2_oom", False, b2_cfg, logger)
            # Tous les 4 candidats (y compris ceux du worker par_w01 OOM repêchés par oom_fallback) doivent avoir Boltz-2 !
            assert all(c.boltz2_bind_prob == 0.84 for c in cands_b2)
            assert all(c.boltz2_consensus_score is not None for c in cands_b2)

        # ── 3. Score 3D SAP + max_sap_score + Polissage SolubleMPNN ──────────
        def _write_patch_pdb(path: Path, resnames: list[str], with_lig: bool = False) -> None:
            lines: list[str] = []
            serial = 1
            for i, rn in enumerate(resnames, 1):
                x = (i - 1) * 3.8
                for an, el, dx, dy, dz in (
                    ("N", "N", -0.5, 0.0, 0.0),
                    ("CA", "C", 0.0, 0.0, 0.0),
                    ("C", "C", 0.6, 0.0, 0.0),
                    ("O", "O", 0.6, 1.1, 0.0),
                    ("CB", "C", 0.0, -1.4, 0.0),
                    ("CG", "C", 0.0, -2.5, 0.5),
                    ("CD1", "C", 0.8, -3.3, 0.8),
                    ("CD2", "C", -0.8, -3.3, 0.8),
                ):
                    lines.append(
                        f"ATOM  {serial:5d}  {an:<3s} {rn:>3s} A{i:4d}    {x + dx:8.3f}{dy:8.3f}{dz:8.3f}  1.00 92.00           {el:>2s}\n"
                    )
                    serial += 1
            if with_lig:
                # Fluorophore placé près du résidu 1 (x=0), loin des résidus 4–5 (x=11.4–15.2)
                for k in range(5):
                    lines.append(
                        f"HETATM{serial:5d}  C{k+1:<2d} LIG L   1    {0.0 + k * 0.5:8.3f}{3.2:8.3f}{0.0:8.3f}  1.00 20.00           C\n"
                    )
                    serial += 1
            lines.append("END\n")
            path.write_text("".join(lines), encoding="utf-8")

        pdb_sticky = tmp_path / "sticky_patch.pdb"
        pdb_soluble = tmp_path / "soluble_surface.pdb"
        _write_patch_pdb(pdb_sticky, ["PHE", "ILE", "LEU", "PHE", "ILE"], with_lig=True)
        _write_patch_pdb(pdb_soluble, ["GLU", "ARG", "ASP", "LYS", "GLU"], with_lig=False)

        sap_sticky = analyze_spatial_aggregation_propensity(pdb_sticky)
        sap_sol = analyze_spatial_aggregation_propensity(pdb_soluble)
        assert sap_sticky["sap_max"] > 0.50 and sap_sticky["n_sap_hotspots"] >= 3
        assert sap_sol["sap_max"] == 0.0 and sap_sol["n_sap_hotspots"] == 0

        # Gate max_sap_score dans ValidationResult.validate()
        sc_p = Scaffold(index=10, pdb_path=pdb_sticky, run_id="sap", n_residues=5)
        sq_p = DesignedSequence(index=1, scaffold=sc_p, sequence="FILFI", fasta_path=tmp_path / "sap.fa")
        vr_sap = ValidationResult(
            sequence=sq_p, pdb_path=pdb_sticky, plddt_mean=94.0, rmsd=0.6, motif_rmsd=0.3,
            n_clashes=0, n_unpaired_cys=0, n_liabilities=0, hydrophobic_sasa_pct=20.0,
            coil_pct=15.0, ramachandran_outliers_pct=0.0, delta_sasa=500.0, hbond_density=0.5,
            sap_max=0.85, sap_hotspots="PHE4(0.85), ILE5(0.72)",
        )
        vr_sap.validate(max_sap_score=0.70)
        assert vr_sap.passed is False
        vr_sap.sap_max = 0.30
        vr_sap.validate(max_sap_score=0.70)
        assert vr_sap.passed is True

        # Polissage SolubleMPNN : protège motif (pos 2) ET poche fluo <= 7.5 Å (pos 1, 2), ouvre les hotspots SAP lointains (pos 4, 5)
        fixed_p, open_p = build_surface_polish_fixed_positions(vr_sap, motif_positions=[2], pocket_guard_dist=7.5)
        assert 1 in fixed_p and 2 in fixed_p
        assert len(open_p) >= 1 and all(p >= 3 for p in open_p)

        # Exécution complète dry_run de run_surface_soluble_polish
        vr_sap.sap_max = 0.60
        sc_pol, seq_pol, val_pol = run_surface_soluble_polish(
            validation_results=[vr_sap], scaffolds=[sc_p], sequences=[sq_p],
            target_pdb=tgt_zn, ligand_file=lig,
            pdbs_dir=tmp_path / "pol_pdbs", fasta_dir=tmp_path / "pol_fa",
            resolved_contigs="1-5", run_id="pol", dry_run=True, cfg=DEFAULT_CONFIG, logger=logger,
        )
        assert len(sc_pol) == 2 and sc_pol[-1].index == 401
        assert len(seq_pol) > 1

    def test_module4_openmm_md_selection_xml_scoring_and_real_relax(self, tmp_path):
        """
        Vérifie Module 4 (Wet-Lab Readiness — OpenMM Relaxation + Mini-MD 310 K Holo vs Apo) :
          1. Sélection adaptative (select_md_candidates) : Top-4 par défaut + couvre tous les PASS jusqu'à 6.
          2. Scoring dynamique (compute_md_stability_score) : distingue un vrai biosenseur piégé Holo /
             relâché Apo (>= 80) d'un complexe qui perd son ligand (<= 30).
          3. Générateur XML universel RDKit -> OpenMM (build_rdkit_ligand_openmm_xml) sur DFHBI-1T.
          4. Exécution dry-run complète + export reports/md_validation.csv + stage tracker 'md'.
          5. Si OpenMM est installé, exécute une VRAIE minimisation + mini-MD GBn2 sur un complexe peptide + DFHBI-1T.
        """
        import csv
        import logging
        from rdkit import Chem
        from optobind_ai.colab_worker import JobRecord
        from optobind_ai.modules.md_relax import (
            build_rdkit_ligand_openmm_xml,
            compute_md_stability_score,
            detect_optimal_md_parallelism,
            is_openmm_available,
            run_openmm_md_validation,
            run_openmm_state_md,
            select_md_candidates,
        )
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_md")
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig_sdf = Path("inputs/ligands/DFHBI-1T.sdf")

        # 1. Sélection adaptative : 5 PASS -> tous les 5 sélectionnés (> Top-4, <= max_eval=6)
        cands = []
        for i in range(7):
            sc = Scaffold(index=i, pdb_path=tgt_zn, run_id="m4", n_residues=30)
            sq = DesignedSequence(index=1, scaffold=sc, sequence="A" * 30, fasta_path=tmp_path / f"m{i}.fa")
            cands.append(
                ValidationResult(
                    sequence=sq, pdb_path=tgt_zn, plddt_mean=93.0 - i, rmsd=0.6, motif_rmsd=0.3,
                    n_metal_coord=4, target_reporter_dist_a=7.5, photophysics_score=65.0,
                    boltz2_consensus_score=80.0 - i * 3, composite_score=85.0 - i,
                    passed=(i < 5),
                )
            )
        sel = select_md_candidates(cands, cfg=DEFAULT_CONFIG, target_pdb=tgt_zn)
        assert len(sel) == 5
        assert all(v.passed for v in sel)

        # 1bis. Auto-scaling adaptatif OpenMM (VRAM × longueur AA)
        assert detect_optimal_md_parallelism(8, 150, free_vram_gb_override=15.0) == 1   # T4
        assert detect_optimal_md_parallelism(8, 150, free_vram_gb_override=22.0) == 2   # L4
        assert detect_optimal_md_parallelism(8, 150, free_vram_gb_override=39.0) == 4   # A100-40 (<=200 AA sans contention CUDA)
        assert detect_optimal_md_parallelism(8, 300, free_vram_gb_override=39.0) == 2   # A100-40 (201-400 AA)
        assert detect_optimal_md_parallelism(8, 300, free_vram_gb_override=78.0) == 3   # A100-80 (201-400 AA)
        assert detect_optimal_md_parallelism(8, 550, free_vram_gb_override=78.0) == 2   # A100-80 (401-700 AA)
        assert detect_optimal_md_parallelism(8, 550, free_vram_gb_override=39.0) == 1   # A100-40 (>400 AA)
        assert detect_optimal_md_parallelism(8, 800, free_vram_gb_override=78.0) == 1   # >700 AA -> 1w partout
        assert detect_optimal_md_parallelism(8, 150, use_cuda=False) == 1               # CPU -> 1w

        # 2. Scoring dynamique MD (0–100)
        s_great = compute_md_stability_score(
            holo_prot_rmsd_a=1.1, holo_lig_rmsd_a=1.2, holo_photo_mean=78.0,
            apo_lig_rmsd_a=4.5, apo_photo_mean=25.0, holo_clashes=0,
        )
        s_bad = compute_md_stability_score(
            holo_prot_rmsd_a=4.2, holo_lig_rmsd_a=6.0, holo_photo_mean=15.0,
            apo_lig_rmsd_a=2.0, apo_photo_mean=50.0, holo_clashes=2,
        )
        assert s_great >= 90.0 and s_bad <= 15.0

        # 3. Générateur XML OpenMM universel depuis SDF (DFHBI-1T)
        mol = Chem.AddHs(Chem.SDMolSupplier(str(lig_sdf), removeHs=False)[0], addCoords=True)
        xml_str, anames = build_rdkit_ligand_openmm_xml(mol, resname="LIG")
        assert "<ForceField>" in xml_str and "<HarmonicBondForce>" in xml_str and "<NonbondedForce" in xml_str
        assert len(anames) == mol.GetNumAtoms() and len(set(anames)) == len(anames)

        # 4. Dry-run complet + md_validation.csv + stage tracker
        rep_dir = tmp_path / "reports"
        run_openmm_md_validation(cands[:2], lig_sdf, tgt_zn, tmp_path / "pdbs", rep_dir, True, DEFAULT_CONFIG, logger)
        assert cands[0].md_stability_score is not None and cands[0].md_holo_lig_rmsd_a is not None
        md_csv = rep_dir / "md_validation.csv"
        assert md_csv.is_file()
        with md_csv.open("r", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
        assert len(rows) == 2 and rows[0]["md_stability_score"] != "N/A"

        job = JobRecord("test_m4")
        job.append_log("MODULE 4 : OpenMM Relaxation & Mini-MD 310 K (Holo/Apo)")
        assert job.stage == "md" and job.progress_pct >= 96

        # 5. Vrai test physique OpenMM (si installé) : minimisation + 0.5 ps MD sur peptide + DFHBI-1T
        if is_openmm_available():
            mini_pdb = tmp_path / "mini_complex.pdb"
            # Petit tripeptide ALA-GLY-ALA + coordonnées 3D de DFHBI-1T à 5 Å
            p_lines = [
                "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 90.00           N\n",
                "ATOM      2  CA  ALA A   1       1.458   0.000   0.000  1.00 90.00           C\n",
                "ATOM      3  C   ALA A   1       2.009   1.420   0.000  1.00 90.00           C\n",
                "ATOM      4  O   ALA A   1       1.251   2.390   0.000  1.00 90.00           O\n",
                "ATOM      5  CB  ALA A   1       1.986  -0.760  -1.217  1.00 90.00           C\n",
                "ATOM      6  N   GLY A   2       3.326   1.530   0.000  1.00 90.00           N\n",
                "ATOM      7  CA  GLY A   2       3.972   2.835   0.000  1.00 90.00           C\n",
                "ATOM      8  C   GLY A   2       5.488   2.752   0.000  1.00 90.00           C\n",
                "ATOM      9  O   GLY A   2       6.106   1.690   0.000  1.00 90.00           O\n",
                "ATOM     10  N   ALA A   3       6.077   3.944   0.000  1.00 90.00           N\n",
                "ATOM     11  CA  ALA A   3       7.520   4.055   0.000  1.00 90.00           C\n",
                "ATOM     12  C   ALA A   3       8.100   2.650   0.000  1.00 90.00           C\n",
                "ATOM     13  O   ALA A   3       7.400   1.640   0.000  1.00 90.00           O\n",
                "ATOM     14  CB  ALA A   3       8.000   4.850   1.210  1.00 90.00           C\n",
                "TER\n",
            ]
            mol_noh = Chem.RemoveHs(Chem.SDMolSupplier(str(lig_sdf), removeHs=False)[0])
            c_lig = mol_noh.GetConformer()
            ser = 15
            for i_a, atom in enumerate(mol_noh.GetAtoms()):
                p = c_lig.GetAtomPosition(i_a)
                el = atom.GetSymbol().upper()
                p_lines.append(
                    f"HETATM{ser:5d}  {el}{i_a+1:<2d} LIG L   1    {p.x + 4.0:8.3f}{p.y + 6.5:8.3f}{p.z:8.3f}  1.00 20.00          {el:>2s}\n"
                )
                ser += 1
            p_lines.append("END\n")
            mini_pdb.write_text("".join(p_lines), encoding="utf-8")

            md_res = run_openmm_state_md(
                src_pdb=mini_pdb,
                out_dir=tmp_path / "real_omm",
                ligand_sdf=lig_sdf,
                md_ns=0.0005,  # 0.5 ps = 250 pas (< 1s sur CPU)
                n_frames=2,
                expected_heavy=mol_noh.GetNumAtoms(),
                logger=logger,
            )
            assert md_res["minimized_pdb"].is_file() and md_res["final_pdb"].is_file()
            assert md_res["clashes_post_min"] == 0
            assert md_res["prot_rmsd_a"] is not None and md_res["lig_rmsd_a"] is not None

    def test_lineage_diversity_consensus_gate_maturation_and_md_ranking(self, tmp_path):
        """
        Vérifie les 2 correctifs prioritaires (P0 #2 & P0 #3) :
          1. Filiation ``root_scaffold_id`` + diversité obligatoire dans Boltz-2, Maturation et MD,
             garantie d'entrée du gagnant Switch ON/OFF en Boltz-2, et porte dure ``RMSD(Chai↔B2) <= 2.5 Å``
             avant Maturation.
          2. Rééquilibrage ``score_maturation_mutant`` (un hit sub-µM / LigΔ=0.33 Å bat un mutant bruyant)
             + intégration de ``MD_Score`` et ``B2_Consensus`` dans ``composite_score``, Protein-Sol Top-3
             et ``report.csv``.
        """
        import csv
        import logging
        from optobind_ai.modules.biophysics import annotate_top_candidates_solubility
        from optobind_ai.modules.boltz2 import run_boltz2_orthogonal_validation
        from optobind_ai.modules.md_relax import select_md_candidates
        from optobind_ai.modules.refinement import run_boltz2_pocket_maturation, score_maturation_mutant
        from optobind_ai.modules.reporting import build_report
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import (
            DesignedSequence,
            Scaffold,
            ValidationResult,
            candidate_ranking_key,
            get_root_scaffold_id,
        )

        logger = logging.getLogger("test_lineage_ranking")
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig_sdf = Path("inputs/ligands/DFHBI-1T.sdf")

        def _mk(scaf_idx: int, root_id: int, seq_idx: int = 1, **kw) -> ValidationResult:
            meta = {"root_scaffold_id": root_id} if root_id != scaf_idx else {}
            sc = Scaffold(index=scaf_idx, pdb_path=tgt_zn, run_id="lin", n_residues=30, metadata=meta)
            sq = DesignedSequence(
                index=seq_idx, scaffold=sc, sequence="A" * 30, fasta_path=tmp_path / f"s{scaf_idx}_{seq_idx}.fa"
            )
            defaults = dict(
                sequence=sq, pdb_path=tgt_zn, plddt_mean=90.0, rmsd=0.9, motif_rmsd=0.4,
                n_metal_coord=4, target_reporter_dist_a=8.0, composite_score=78.0, passed=False,
            )
            defaults.update(kw)
            return ValidationResult(**defaults)

        # 1. Diversité de lignée en Boltz-2 + garantie gagnant Switch ON/OFF
        c_004_a = _mk(103, root_id=4, composite_score=84.0, allosteric_switch_score=5.1)
        c_004_b = _mk(301, root_id=4, composite_score=83.0)
        c_004_c = _mk(401, root_id=4, composite_score=82.0)
        c_002 = _mk(202, root_id=2, composite_score=80.0)
        c_007_sw = _mk(201, root_id=7, composite_score=72.0, allosteric_switch_score=42.5)
        b2_cfg = {**DEFAULT_CONFIG, "boltz2": {**DEFAULT_CONFIG["boltz2"], "top_k": 2, "max_passed_eval": 3}}
        run_boltz2_orthogonal_validation(
            [c_004_a, c_004_b, c_004_c, c_002, c_007_sw], lig_sdf, tgt_zn, tmp_path / "b2", True, b2_cfg, logger
        )
        tested = [c for c in (c_004_a, c_004_b, c_004_c, c_002, c_007_sw) if c.boltz2_consensus_score is not None]
        assert c_004_a in tested and c_002 in tested and c_007_sw in tested
        assert c_004_b not in tested and c_004_c not in tested
        assert len({get_root_scaffold_id(c) for c in tested}) == 3

        # 2. Diversité de lignée en sélection MD (Module 4) : ne prend pas 4 dérivés de scaffold_004
        md_pool = [
            _mk(103, root_id=4, boltz2_consensus_score=74.0, composite_score=82.0),
            _mk(301, root_id=4, seq_idx=2, boltz2_consensus_score=73.0, composite_score=81.0),
            _mk(301, root_id=4, seq_idx=13, boltz2_consensus_score=72.0, composite_score=80.0),
            _mk(201, root_id=7, boltz2_consensus_score=65.0, composite_score=75.0, allosteric_switch_score=42.5),
            _mk(202, root_id=2, boltz2_consensus_score=68.0, composite_score=79.0),
        ]
        md_sel = select_md_candidates(md_pool, cfg={**DEFAULT_CONFIG, "md": {"top_k": 3, "max_eval": 4}}, target_pdb=tgt_zn)
        assert len({get_root_scaffold_id(c) for c in md_sel}) == 3

        # 3. Porte dure RMSD(Chai↔B2) <= 2.5 Å avant Maturation (bloque 6.08 Å)
        bad_fold = _mk(
            401, root_id=4, boltz2_chai_rmsd=6.08, boltz2_ligand_shift_a=1.2,
            boltz2_bind_prob=0.48, boltz2_consensus_score=72.0,
        )
        sc_skip, _, val_skip = run_boltz2_pocket_maturation(
            validation_results=[bad_fold], scaffolds=[bad_fold.sequence.scaffold], sequences=[bad_fold.sequence],
            target_pdb=tgt_zn, ligand_file=lig_sdf, pdbs_dir=tmp_path / "m_pdbs", fasta_dir=tmp_path / "m_fa",
            resolved_contigs="30-30", run_id="lin", dry_run=True,
            cfg={**DEFAULT_CONFIG, "refinement": {**DEFAULT_CONFIG["refinement"], "enabled": True, "boltz2_maturation": True}},
            logger=logger,
        )
        assert len(sc_skip) == 1 and len(val_skip) == 1

        # 4. Promotion 3quater équilibrée : LigΔ=0.33 Å / 573 nM ne se fait plus écraser par un Photo statique seul
        m_seq15 = _mk(
            301, root_id=4, seq_idx=15, boltz2_consensus_score=75.9, boltz2_ligand_shift_a=0.33,
            boltz2_bind_prob=0.50, boltz2_delta_g_kcal=-8.51, photophysics_score=32.0,
        )
        m_seq05 = _mk(
            301, root_id=4, seq_idx=5, boltz2_consensus_score=72.1, boltz2_ligand_shift_a=0.48,
            boltz2_bind_prob=0.48, boltz2_delta_g_kcal=-8.25, photophysics_score=35.0,
        )
        m_seq13 = _mk(
            301, root_id=4, seq_idx=13, boltz2_consensus_score=66.0, boltz2_ligand_shift_a=1.86,
            boltz2_bind_prob=0.48, boltz2_delta_g_kcal=-7.97, photophysics_score=56.3, fluorophore_twist_deg=18.0,
        )
        assert score_maturation_mutant(m_seq15) > score_maturation_mutant(m_seq13)
        assert score_maturation_mutant(m_seq05) > score_maturation_mutant(m_seq13)

        # 5. Intégration MD_Score + B2_Consensus dans composite_score, classement final et report.csv
        v_md_win = _mk(
            301, root_id=4, seq_idx=2, composite_score=76.0, boltz2_consensus_score=71.5,
            boltz2_chai_rmsd=0.8, boltz2_ligand_shift_a=1.43, md_stability_score=68.2,
        )
        v_md_win.refresh_composite_score()
        v_untested = _mk(10, root_id=10, seq_idx=1, composite_score=82.0)
        v_md_fail = _mk(
            103, root_id=4, seq_idx=1, composite_score=79.0, boltz2_consensus_score=68.0,
            boltz2_chai_rmsd=0.9, boltz2_ligand_shift_a=1.8, md_stability_score=25.0,
        )
        v_md_fail.refresh_composite_score()
        v_fold_div = _mk(
            401, root_id=4, seq_idx=2, composite_score=80.0, boltz2_consensus_score=64.0,
            boltz2_chai_rmsd=6.08, boltz2_ligand_shift_a=1.5,
        )
        v_fold_div.refresh_composite_score()

        assert v_md_win.composite_score > v_untested.composite_score > v_md_fail.composite_score
        assert v_fold_div.composite_score < 76.0
        ranked_final = sorted([v_untested, v_md_fail, v_fold_div, v_md_win], key=candidate_ranking_key, reverse=True)
        assert ranked_final[0] is v_md_win

        rep = build_report(
            scaffolds=[v.sequence.scaffold for v in ranked_final],
            sequences=[v.sequence for v in ranked_final],
            validation_results=[v_untested, v_md_fail, v_fold_div, v_md_win],
            output_path=tmp_path / "rep_rank" / "report.csv",
            run_id="lin",
            cfg=DEFAULT_CONFIG,
            logger=logger,
        )
        with rep.open("r", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
        assert rows[0]["variant_name"] == v_md_win.sequence.name
        assert len(rows[0]) == 74  # Schéma 74 colonnes préservé

        # Vérifier aussi que Protein-Sol sélectionne v_md_win en #1 (sans appel réseau)
        called_order: list[str] = []
        import optobind_ai.modules.biophysics as bio_mod
        orig_q = bio_mod.query_protein_sol
        try:
            def _fake_q(seq, timeout=8.0, logger=None):
                called_order.append(seq)
                return {"scaled_sol": 0.62, "percent_sol": 75.0}
            bio_mod.query_protein_sol = _fake_q
            v_md_win.sequence.sequence = "M" + "A" * 29
            annotate_top_candidates_solubility([v_untested, v_md_fail, v_md_win], top_n=1, logger=logger)
            assert called_order == [v_md_win.sequence.sequence]
        finally:
            bio_mod.query_protein_sol = orig_q

    def test_thresholds_fail_reasons_p1_calibration_and_hygiene(self, tmp_path, capsys):
        """
        Vérifie tous les correctifs restants du Top-5 (P0 #4, P1, P2) :
          1. Seuil pLDDT >= 85.0, ``fail_reasons`` explicites + ``print_summary`` complet sans troncature Liab.
          2. Bornes dures BoltzGen (coord >= 4, r/Rg <= 1.0) + repli sûr si 0 ne passe.
          3. Passe Chai-1 sans contraintes (``run_unconstrained_chai_verification``) sur Top-3 lignées distinctes.
          4. Biais poche équilibré (max 3 ancres H-bond + cage hydrophobe/aromatique rigide).
          5. Exemption liabilities hors masque mutable (``custom_fixed_positions``) en maturation/polissage local.
          6. Symétrie allostérie (200 pas, Sel(Mg2+) dé-pondéré) & hygiène Colab/install/logs.
        """
        import logging
        import yaml
        from optobind_ai.modules.biophysics import smart_pre_filter_sequences
        from optobind_ai.modules.generators import select_boltzgen_scaffolds_with_bounds
        from optobind_ai.modules.refinement import build_photophysics_pocket_bias
        from optobind_ai.modules.reporting import print_summary
        from optobind_ai.modules.validation import (
            compute_allosteric_switch_score,
            run_unconstrained_chai_verification,
        )
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_p1_p2")
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig_sdf = Path("inputs/ligands/DFHBI-1T.sdf")

        # 1. pLDDT >= 85.0 + fail_reasons explicites + print_summary
        sc0 = Scaffold(index=0, pdb_path=tgt_zn, run_id="t", n_residues=30)
        sq0 = DesignedSequence(index=1, scaffold=sc0, sequence="A" * 30, fasta_path=tmp_path / "s0.fa")
        v_ok = ValidationResult(sequence=sq0, pdb_path=tgt_zn, plddt_mean=89.7, rmsd=0.98, motif_rmsd=0.45, n_clashes=0)
        assert v_ok.validate() is True
        assert v_ok.metadata["fail_reasons"] == "OK"

        v_fail = ValidationResult(
            sequence=sq0, pdb_path=tgt_zn, plddt_mean=83.2, rmsd=2.45, motif_rmsd=1.80,
            n_clashes=2, n_liabilities=1, liabilities_details="DG(12)",
        )
        assert v_fail.validate(max_liabilities=0, max_clashes=1) is False
        reasons = v_fail.get_all_fail_reasons()
        assert "pLDDT=83.2<85.0" in reasons and "RMSD=2.45>=2.0" in reasons and "Clash=2>1" in reasons and "Liab=1>0" in reasons

        print_summary([sc0], [sq0], [v_fail], tmp_path / "r.csv", 85.0, 2.0, cfg=DEFAULT_CONFIG)
        out = capsys.readouterr().out
        assert "Clash <= 1" in out and "1(DG)" in out and "pLDDT=83.2<85.0" in out

        # 2. Bornes dures BoltzGen (coord >= 4 et r/Rg <= 1.0)
        staged = [
            {"id": "bad_coord", "burial": {"pocket_burial_score": 95.0, "contacts": 20, "r_over_rg": 0.70, "metal_coord": 2}},
            {"id": "bad_rrg", "burial": {"pocket_burial_score": 92.0, "contacts": 18, "r_over_rg": 1.20, "metal_coord": 6}},
            {"id": "good_1", "burial": {"pocket_burial_score": 88.0, "contacts": 15, "r_over_rg": 0.85, "metal_coord": 6}},
            {"id": "good_2", "burial": {"pocket_burial_score": 82.0, "contacts": 12, "r_over_rg": 0.95, "metal_coord": 4}},
        ]
        kept, dropped, n_ok = select_boltzgen_scaffolds_with_bounds(
            staged, n_variants=3, has_metal_target=True, min_metal_coord=4, max_r_over_rg=1.0
        )
        assert n_ok == 2 and [x["id"] for x in kept] == ["good_1", "good_2"]
        assert len(dropped) == 2
        # Fallback sûr si aucun ne passe les bornes dures
        kept_fb, _, n_fb = select_boltzgen_scaffolds_with_bounds(
            staged[:2], n_variants=1, has_metal_target=True, min_metal_coord=4, max_r_over_rg=1.0
        )
        assert n_fb == 0 and len(kept_fb) == 1

        # 3. Passe Chai-1 sans contraintes sur Top-3 lignées distinctes (dry_run)
        cands_unc = []
        for idx, rid in ((101, 1), (301, 1), (102, 2), (103, 3), (104, 4)):
            sc = Scaffold(index=idx, pdb_path=tgt_zn, run_id="u", n_residues=30, metadata={"root_scaffold_id": rid})
            sq = DesignedSequence(index=1, scaffold=sc, sequence="A" * 30, fasta_path=tmp_path / f"u{idx}.fa")
            cands_unc.append(ValidationResult(
                sequence=sq, pdb_path=tgt_zn, plddt_mean=91.0, rmsd=0.8, motif_rmsd=0.4,
                n_metal_coord=6, composite_score=90.0 - idx * 0.01, passed=True,
            ))
        run_unconstrained_chai_verification(cands_unc, lig_sdf, tgt_zn, tmp_path / "unc", True, DEFAULT_CONFIG, logger)
        verified = [c for c in cands_unc if "unconstrained_motif_rmsd" in c.metadata]
        assert len(verified) == 3
        assert len({c.sequence.scaffold.metadata["root_scaffold_id"] for c in verified}) == 3

        # 4. Biais poche équilibré : <= 3 ancres H-bond + cage hydrophobe rigide
        pdb_pocket = tmp_path / "pocket_bal.pdb"
        pdb_lines = [
            "HETATM  900  C1  FLR B   1       0.000   0.000   0.000  1.00 90.00           C\n",
            "HETATM  901  C2  FLR B   1       2.000   0.000   0.000  1.00 90.00           C\n",
            "HETATM  902  C3  FLR B   1       2.000   2.000   0.000  1.00 90.00           C\n",
            "HETATM  903  O1  FLR B   1       0.000   2.000   0.000  1.00 90.00           O\n",
            "HETATM  904  N1  FLR B   1       3.000   1.000   0.000  1.00 90.00           N\n",
        ]
        # 1 résidu pi-stack (au-dessus du plan z=3.5) + 5 résidus dans le plan proches de O1/N1
        coords_res = [
            (1, 1.0, 1.0, 3.6),   # pi-stack
            (2, -2.5, 2.0, 0.1),  # H-bond 1 (2.5 A de O1)
            (3, 0.0, 4.7, 0.1),   # H-bond 2 (2.7 A de O1)
            (4, 5.8, 1.0, 0.1),   # H-bond 3 (2.8 A de N1)
            (5, 3.0, 4.3, 0.1),   # H-bond 4 -> bascule en cage hydrophobe !
            (6, -3.5, 2.5, 0.1),  # H-bond 5 -> bascule en cage hydrophobe !
        ]
        for r_i, x, y, z in coords_res:
            pdb_lines.append(f"ATOM  {r_i:5d}  CB  ALA A{r_i:4d}    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 90.00           C\n")
        pdb_pocket.write_text("".join(pdb_lines) + "END\n", encoding="utf-8")
        bias_map, p_stats = build_photophysics_pocket_bias(pdb_pocket, [1, 2, 3, 4, 5, 6], max_hbond_positions=3)
        assert 1 in p_stats["pi_stack_positions"]
        assert len(p_stats["hbond_positions"]) == 3
        assert len(p_stats["hydrophobic_cage_positions"]) == 2
        assert bias_map[f"A{p_stats['hydrophobic_cage_positions'][0]}"]["F"] > 0

        # 5. Exemption liabilities hors masque mutable (custom_fixed_positions)
        sc_loc = Scaffold(
            index=301, pdb_path=tgt_zn, run_id="loc", n_residues=20,
            metadata={"custom_fixed_positions": list(range(1, 16))},  # 1..15 verrouillés, 16..20 mutables
        )
        # DG aux positions 3-4 (verrouillées) -> doit être exempté !
        sq_frozen_dg = DesignedSequence(
            index=1, scaffold=sc_loc, sequence="AADG" + "KEAAKEAAKEAAKEAA",
            fasta_path=tmp_path / "f1.fa", mpnn_score=0.5, pi=5.5, charge_ph7=-2.0,
        )
        # DG aux positions 17-18 (mutables) -> doit être rejeté !
        sq_mut_dg = DesignedSequence(
            index=2, scaffold=sc_loc, sequence="AAAEKEAAKEAAKEAA" + "DGAA",
            fasta_path=tmp_path / "f2.fa", mpnn_score=0.5, pi=5.5, charge_ph7=-2.0,
        )
        pf_cfg = {
            "pre_filter": {
                "enabled": True, "max_liabilities": 0, "filter_cysteines": False,
                "min_net_charge": 0.0, "avoid_neutral_pi": False, "top_k_per_scaffold": 0,
            }
        }
        kept_loc, rej_loc = smart_pre_filter_sequences([sq_frozen_dg, sq_mut_dg], tgt_zn, pf_cfg, logger=logger)
        assert sq_frozen_dg in kept_loc and any(s is sq_mut_dg for s, _ in rej_loc)

        # 6. Calibration allostérie + configs + hygiène scripts/notebook/colab_worker
        sw_no_sel = compute_allosteric_switch_score(
            delta_burial_pct=30.0, delta_iptm_on_off=0.35, delta_photophysics=35.0,
            holo_apo_pocket_rmsd=2.5, selectivity_margin=0.0, apo_plddt=85.0,
        )
        assert sw_no_sel >= 90.0  # Sel(Mg2+)=0 n'écrase plus un vrai switch ON/OFF

        def_yaml = yaml.safe_load(Path("inputs/configs/default.yaml").read_text(encoding="utf-8"))
        a100_yaml = yaml.safe_load(Path("inputs/configs/a100_biosensor_1cll_dfho.yaml").read_text(encoding="utf-8"))
        assert DEFAULT_CONFIG["validation"]["plddt_threshold"] == 85.0
        assert def_yaml["validation"]["plddt_threshold"] == 85.0
        assert a100_yaml["validation"]["plddt_threshold"] == 85.0
        assert a100_yaml["pre_filter"]["top_k_per_scaffold"] == 2
        assert a100_yaml["refinement"]["maturation_sampling_temp"] >= 0.25
        assert a100_yaml["allostery"]["num_diffn_timesteps"] == 200

        inst_sh = Path("scripts/install_nextgen_generators.sh").read_text(encoding="utf-8")
        assert 'torch>=2.5,<2.10' in inst_sh
        nb_txt = Path("OptoBind_AI_Colab.ipynb").read_text(encoding="utf-8")
        assert "solublempnn_v_48_020.pt" in nb_txt
        cw_txt = Path("optobind_ai/colab_worker.py").read_text(encoding="utf-8")
        assert "https://api.trycloudflare.com" in cw_txt
        assert "chai-lab==0.6.1" in nb_txt
        import inspect
        from optobind_ai.modules.sequencing import score_ligandmpnn_logprobs_batch
        assert inspect.signature(score_ligandmpnn_logprobs_batch).parameters["number_of_batches"].default == 10
        assert "--inverse_fold_avoid" in Path("optobind_ai/modules/generators.py").read_text(encoding="utf-8")

    def test_scientific_liability_detector_1d_and_3d_aware(self):
        """
        Vérifie la cohérence biochimique du détecteur de liabilities (1D + 3D) :
          1. Pas de double comptage sur NGS/NGT/NSS/NST même avec check_n_glyco=True.
          2. N-X-S/T (N-glycosylation) et NS/DS faibles désactivés par défaut en 1D.
          3. Protection 3D succinimide : NG/DG/NS/DS en hélice α ou enfouis (<15 Å²) exemptés,
             mais pénalisés en boucle exposée ; DP reste toujours pénalisé.
          4. Oxydation 3D des Méthionines exposées en surface (>= 25 Å²), hors Met1 initiatrice.
        """
        from optobind_ai.modules.biophysics import analyze_sequence_liabilities

        # 1. Pas de double comptage sur NGS/NST avec check_n_glyco=True
        r_ngs = analyze_sequence_liabilities("AAANGSAAA", check_n_glyco=True)
        assert r_ngs["n_liabilities"] == 1
        assert "NG(pos:4:deamidation)" in r_ngs["liabilities"]

        # 2. N-X-S/T et NS/DS faibles non bloquants en 1D par défaut (biosenseur cytosolique / E. coli)
        r_1d = analyze_sequence_liabilities("AAANATAAANSAAADSAAA")
        assert r_1d["n_liabilities"] == 0
        r_sec = analyze_sequence_liabilities("AAANATAAA", check_n_glyco=True)
        assert r_sec["n_liabilities"] == 1 and "NAT(pos:4:n_glyco)" in r_sec["liabilities"]

        # 3. Protection 3D en hélice α et enfouissement vs boucle exposée + DP partout
        # seq: pos 4-5 = NG (hélice), pos 9-10 = DG (enfoui), pos 14-15 = NS (boucle exposée), pos 19-20 = DP (hélice)
        seq3d = "AAANGAAADGAAANSAAADPAAA"
        r_3d = analyze_sequence_liabilities(
            seq3d,
            include_weak_motifs=True,
            helix_positions={3, 4, 5, 6, 18, 19, 20, 21},
            residue_sasa={4: 45.0, 9: 8.0, 14: 50.0, 19: 10.0},
        )
        assert r_3d["n_liabilities"] == 2  # Seuls NS(14, boucle exposée) et DP(19, clivage acide)
        assert any("NS(pos:14:deamidation)" in x for x in r_3d["liabilities"])
        assert any("DP(pos:19:acid_cleavage)" in x for x in r_3d["liabilities"])
        assert any("helix_protected" in x for x in r_3d["exempted"])
        assert any("buried_protected" in x for x in r_3d["exempted"])

        # 4. Oxydation 3D Met exposée (>= 25 Å²) hors Met1 initiatrice
        # pos 1 = M (Met1 initiatrice -> exemptée), pos 5 = M (enfouie 10 Å² -> OK), pos 9 = M (exposée 42 Å² -> flag!)
        r_met = analyze_sequence_liabilities(
            "MAAAMAAAMAAA",
            residue_sasa={1: 90.0, 5: 10.0, 9: 42.0},
        )
        assert r_met["n_liabilities"] == 1
        assert r_met["liabilities"] == ["M(pos:9:oxidation)"]

    def test_consensus_photophysics_and_post_md_biosensor_gates(self, tmp_path):
        """
        Vérifie les 2 garde-fous finaux :
          1. Le Gate Anti-Illusion utilise le consensus Photo (Chai-1 / Boltz-2 / MD) afin de
             ne pas éliminer un vrai candidat (Chai=25.4 mais Boltz-2=84.5), tout en bloquant
             un fluorophore tordu dans tous les modèles (Chai=20, B2=22).
          2. Le Gate Post-MD rétrograde PASS → FAIL un complexe qui expulse son ligand à 310 K
             (Holo Lig=8.67 Å, MD_Score=25) et conserve un vrai capteur retenu (1.86 Å, 68.2).
        """
        import logging
        from optobind_ai.modules.validation import (
            apply_post_md_biosensor_gate,
            apply_post_validation_biosensor_gate,
        )
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_post_md_gate")
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")

        def _mk(idx: int, **kw) -> ValidationResult:
            sc = Scaffold(index=idx, pdb_path=tgt_zn, run_id="g", n_residues=30)
            sq = DesignedSequence(index=1, scaffold=sc, sequence="A" * 30, fasta_path=tmp_path / f"g{idx}.fa")
            base = dict(
                sequence=sq, pdb_path=tgt_zn, plddt_mean=89.7, rmsd=0.98, motif_rmsd=0.45,
                n_metal_coord=6, target_reporter_dist_a=8.8,
                boltz2_plddt=92.0, boltz2_consensus_score=71.5, boltz2_ligand_shift_a=1.43,
                boltz2_metal_shift_a=0.4, boltz2_bind_prob=0.50,
                allosteric_switch_score=30.0, delta_photophysics_on_off=5.0,
                passed=True,
            )
            base.update(kw)
            return ValidationResult(**base)

        # 1. Consensus Photo pondéré (0.4*Chai + 0.6*B2) : 301_seq_02 (25.4 / 84.5 -> 60.9) sauvé ;
        #    faux optimiste (10.0 / 40.0 -> 28.0) bloqué ; tordu partout bloqué
        from optobind_ai.modules.biophysics import analyze_fluorophore_photophysics
        from optobind_ai.modules.md_relax import compute_md_dynamic_photo_score
        from optobind_ai.modules.validation import compute_effective_photophysics_score

        v_saved = _mk(1, photophysics_score=25.4, metadata={"boltz2_photophysics_score": 84.5})
        v_borderline = _mk(5, photophysics_score=10.0, metadata={"boltz2_photophysics_score": 40.0})
        v_twist = _mk(2, photophysics_score=20.0, metadata={"boltz2_photophysics_score": 22.0})
        assert compute_effective_photophysics_score(v_saved) == (60.9, "0.4·Chai+0.6·B2")
        assert compute_effective_photophysics_score(v_borderline) == (28.0, "0.4·Chai+0.6·B2")
        dem = apply_post_validation_biosensor_gate([v_saved, v_borderline, v_twist], tgt_zn, DEFAULT_CONFIG, logger)
        assert dem == 2
        assert v_saved.passed is True
        assert v_borderline.passed is False and "Photo=28.0 [0.4·Chai+0.6·B2]" in v_borderline.get_all_fail_reasons()
        assert v_twist.passed is False and "Photo=21.2 [0.4·Chai+0.6·B2]" in v_twist.get_all_fail_reasons()

        # 2. Hiérarchie physique MD > statique + rigidité angulaire σ_twist + étau 2 faces
        dyn_rigid = compute_md_dynamic_photo_score([75.0, 76.0, 74.0, 75.0], [10.0, 12.0, 11.0, 13.0])
        dyn_floppy = compute_md_dynamic_photo_score([75.0, 76.0, 74.0, 75.0], [5.0, 65.0, 8.0, 62.0])
        assert dyn_rigid["photo_mean"] == 75.0 and dyn_rigid["planar_frame_frac"] == 1.0
        assert dyn_floppy["photo_mean"] < 50.0 and dyn_floppy["twist_std_deg"] > 20.0

        # Étau 2 faces vs mur 1 face autour d'un chromophore bicyclique plan (10 atomes lourds)
        flr_core = [
            "HETATM    1  C1  FLR B   1       0.000   0.000   0.000  1.00 90.00           C\n",
            "HETATM    2  C2  FLR B   1       1.400   0.000   0.000  1.00 90.00           C\n",
            "HETATM    3  C3  FLR B   1       2.100   1.200   0.000  1.00 90.00           C\n",
            "HETATM    4  C4  FLR B   1       1.400   2.400   0.000  1.00 90.00           C\n",
            "HETATM    5  C5  FLR B   1       0.000   2.400   0.000  1.00 90.00           C\n",
            "HETATM    6  C6  FLR B   1      -0.700   1.200   0.000  1.00 90.00           C\n",
            "HETATM    7  C7  FLR B   1       3.500   1.200   0.000  1.00 90.00           C\n",
            "HETATM    8  C8  FLR B   1       4.200   2.400   0.000  1.00 90.00           C\n",
            "HETATM    9  C9  FLR B   1       3.500   3.600   0.000  1.00 90.00           C\n",
            "HETATM   10  O1  FLR B   1      -2.000   1.200   0.000  1.00 90.00           O\n",
        ]
        one_side = [
            f"ATOM  {10+i:5d}  CB  PHE A{i+1:4d}    {0.0+0.5*i:8.3f}{1.2:8.3f}{3.2:8.3f}  1.00 90.00           C\n"
            for i in range(10)
        ]
        two_sides = [
            f"ATOM  {10+i:5d}  CB  PHE A{i+1:4d}    {0.0+0.8*i:8.3f}{1.2:8.3f}{3.2:8.3f}  1.00 90.00           C\n"
            for i in range(5)
        ] + [
            f"ATOM  {20+i:5d}  CB  TRP A{i+6:4d}    {0.0+0.8*i:8.3f}{1.2:8.3f}{-3.2:8.3f}  1.00 90.00           C\n"
            for i in range(5)
        ]
        p1 = tmp_path / "one_side.pdb"
        p2 = tmp_path / "two_sides.pdb"
        p1.write_text("".join(one_side + flr_core) + "END\n", encoding="utf-8")
        p2.write_text("".join(two_sides + flr_core) + "END\n", encoding="utf-8")
        res_1s = analyze_fluorophore_photophysics(p1)
        res_2s = analyze_fluorophore_photophysics(p2)
        assert res_2s["two_sided_clamp"] is True and res_1s["two_sided_clamp"] is False
        assert res_2s["photophysics_score"] > res_1s["photophysics_score"]

        # 3. Gate Post-MD : bloque expulsion ligand OU extinction thermique en MD Holo
        v_md_ok = _mk(
            3, photophysics_score=65.0, md_holo_prot_rmsd_a=1.69, md_holo_lig_rmsd_a=1.86,
            md_holo_photo_mean=58.0, md_stability_score=68.2,
        )
        v_md_escape = _mk(
            4, photophysics_score=65.0, md_holo_prot_rmsd_a=2.10, md_holo_lig_rmsd_a=8.67,
            md_holo_photo_mean=20.0, md_stability_score=25.0,
        )
        assert compute_effective_photophysics_score(v_md_escape) == (20.0, "MD-310K")
        dem_md = apply_post_md_biosensor_gate([v_md_ok, v_md_escape], DEFAULT_CONFIG, logger)
        assert dem_md == 1
        assert v_md_ok.passed is True
        assert v_md_escape.passed is False
        reasons_md = v_md_escape.get_all_fail_reasons()
        assert "MD_Holo_Lig=8.67Å" in reasons_md and "MD_Score=25.0" in reasons_md and "MD_Photo=20.0" in reasons_md

        # 4. Vérification des 4 correctifs issus de l'audit live v6 :
        #    (a) Express->HQ rejette les squelettes effondrés (pLDDT < 75) ;
        #    (b) Maturation bloque LigΔ > 6.0 Å et garde un parent à pLDDT=78.1 + LigΔ=1.28 Å ;
        #    (c) run_unconstrained_chai_verification (non-dry-run mocké) exécute _write_chai_fasta + _json + _compute_rmsd ;
        #    (d) _resolve_safe_boltz2_cache pré-extrait mols.tar sans race condition.
        import subprocess as _sp
        import tarfile as _tf
        from optobind_ai.modules.boltz2 import _resolve_safe_boltz2_cache
        from optobind_ai.modules.refinement import run_boltz2_pocket_maturation
        from optobind_ai.modules.validation import (
            run_unconstrained_chai_verification,
            select_chai_funnel_survivors,
        )

        # (a) Express -> HQ : ne promeut pas un squelette effondré à pLDDT=59 quand des candidats >= 75 existent
        v_good_exp = _mk(10, plddt_mean=88.0, composite_score=75.0)
        v_bad_exp = _mk(11, plddt_mean=59.0, rmsd=14.0, composite_score=30.0)
        surv = select_chai_funnel_survivors([v_good_exp, v_bad_exp], top_k=2, target_pdb=tgt_zn, cfg={"express_min_plddt": 75.0})
        assert surv == [v_good_exp]

        # (b) Maturation : refuse LigΔ=16.7 Å ; accepte pLDDT=78.1 + LigΔ=1.28 Å
        v_bad_lig = _mk(12, plddt_mean=93.5, boltz2_chai_rmsd=0.35, boltz2_ligand_shift_a=16.7, boltz2_bind_prob=0.42, passed=False)
        sc_m0, _, val_m0 = run_boltz2_pocket_maturation(
            [v_bad_lig], [v_bad_lig.sequence.scaffold], [v_bad_lig.sequence], tgt_zn,
            Path("inputs/ligands/DFHBI-1T.sdf"), tmp_path / "m0_pdb", tmp_path / "m0_fa",
            "30-30", "v6", True, DEFAULT_CONFIG, logger,
        )
        assert len(sc_m0) == 1 and len(val_m0) == 1

        # (c) run_unconstrained_chai_verification en chemin réel (dry_run=False, subprocess mocké)
        unc_out = tmp_path / "unc_real" / "pdbs"
        unc_out.mkdir(parents=True, exist_ok=True)
        v_unc = _mk(20, plddt_mean=91.0)
        orig_run = _sp.run
        try:
            def _fake_subproc(cmd, **kw):
                t_dir = unc_out / f"{v_unc.sequence.name}__unconstrained"
                t_dir.mkdir(parents=True, exist_ok=True)
                import shutil as _sh
                _sh.copy2(tgt_zn, t_dir / "pred.pdb")
                return _sp.CompletedProcess(cmd, 0, "", "")
            _sp.run = _fake_subproc
            run_unconstrained_chai_verification(
                [v_unc], Path("inputs/ligands/DFHBI-1T.sdf"), tgt_zn, unc_out, False, DEFAULT_CONFIG, logger
            )
            assert v_unc.metadata.get("unconstrained_motif_rmsd") is not None
            assert float(v_unc.metadata.get("unconstrained_plddt") or 0.0) > 0.0
            assert int(v_unc.metadata.get("unconstrained_metal_coord") or 0) >= 1
            assert (unc_out.parent / "fasta" / f"{v_unc.sequence.name}__unconstrained.fasta").is_file()
        finally:
            _sp.run = orig_run

        # (d) Pré-extraction mols.tar dans _resolve_safe_boltz2_cache
        b2_cache = tmp_path / "b2_cache"
        b2_cache.mkdir()
        ala_src = tmp_path / "ALA.pkl"
        ala_src.write_bytes(b"ok")
        with _tf.open(str(b2_cache / "mols.tar"), "w") as tf:
            tf.add(str(ala_src), arcname="mols/ALA.pkl")
        res_cache = _resolve_safe_boltz2_cache({"cache_dir": str(b2_cache)}, logger)
        assert res_cache == str(b2_cache) and (b2_cache / "mols" / "ALA.pkl").is_file()

        # (e) Multi-cycle maturation_cycles=2 (indices 301 puis 321 sans collision) + plafond BoltzGen relevé à 96
        v_mat_p = _mk(
            30, plddt_mean=91.0, boltz2_chai_rmsd=0.4, boltz2_ligand_shift_a=1.2,
            boltz2_bind_prob=0.35, boltz2_consensus_score=65.0, passed=False,
        )
        cfg_mc2 = {
            **DEFAULT_CONFIG,
            "refinement": {
                **DEFAULT_CONFIG["refinement"],
                "enabled": True, "boltz2_maturation": True, "maturation_cycles": 2,
                "maturation_top_k": 1, "maturation_num_seq_per_parent": 4,
                "maturation_batch_per_parent": 2, "maturation_promote_top_k": 1,
                "always_run_maturation": True,
            },
        }
        sc_mc, _, val_mc = run_boltz2_pocket_maturation(
            [v_mat_p], [v_mat_p.sequence.scaffold], [v_mat_p.sequence], tgt_zn,
            Path("inputs/ligands/DFHBI-1T.sdf"), tmp_path / "mc2_pdb", tmp_path / "mc2_fa",
            "30-30", "mc2", True, cfg_mc2, logger,
        )
        mat_indices = [s.index for s in sc_mc if s.metadata.get("refinement_mode") == "boltz2_maturation"]
        assert mat_indices == [301, 321] and len(val_mc) == 3
        assert "boltzgen_max_designs" in Path("optobind_ai/modules/generators.py").read_text(encoding="utf-8")

    def test_post_v8_fixes_switch_maturation_md_express_rmsd_and_nll_fallback(self, tmp_path: Path):
        """Vérifie les correctifs post-v8 : tri _effective_nll_score, Express RMSD<=5 Å, MD combo Switch+B2, Allostery 7/7."""
        from optobind_ai.modules.biophysics import _effective_nll_score
        from optobind_ai.modules.md_relax import select_md_candidates
        from optobind_ai.modules.validation import _shard_tasks_for_workers, select_chai_funnel_survivors
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        p = tmp_path / "dummy.pdb"
        p.write_text("ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 90.00           C\nEND\n", encoding="utf-8")

        # 1. Fallback LigandMPNN : confiance plus haute (0.80) doit passer avant 0.45 via _effective_nll_score
        sc0 = Scaffold(index=0, pdb_path=p, run_id="v8t", n_residues=10)
        s_bad = DesignedSequence(index=1, scaffold=sc0, sequence="A" * 10, fasta_path=p, mpnn_score=0.45, metadata={"model": "ligandmpnn-batch"})
        s_good = DesignedSequence(index=2, scaffold=sc0, sequence="G" * 10, fasta_path=p, mpnn_score=0.80, metadata={"model": "ligandmpnn-batch"})
        assert sorted([s_bad, s_good], key=_effective_nll_score)[0].index == 2

        # 2. Express -> HQ : un candidat à RMSD=14.69 Å ne doit pas être promu quand des candidats RMSD<=5 Å existent
        def _mk(idx: int, plddt: float, rmsd: float, b2_cons: float | None = None, b2_prob: float | None = None, sw: float | None = None):
            sc = Scaffold(index=idx, pdb_path=p, run_id="v8t", n_residues=10, metadata={"root_scaffold_id": idx})
            sq = DesignedSequence(index=1, scaffold=sc, sequence="A" * 10, fasta_path=p, mpnn_score=0.5)
            return ValidationResult(
                sequence=sq, pdb_path=p, plddt_mean=plddt, rmsd=rmsd, motif_rmsd=0.5,
                composite_score=plddt - rmsd, boltz2_consensus_score=b2_cons,
                boltz2_bind_prob=b2_prob, allosteric_switch_score=sw,
                target_reporter_dist_a=8.0, n_metal_coord=5, passed=False,
            )

        v_ok = _mk(0, 88.0, 1.1)
        v_collapsed = _mk(1, 76.0, 14.69)
        surv = select_chai_funnel_survivors([v_ok, v_collapsed], top_k=2)
        assert [v.sequence.scaffold.index for v in surv] == [0]

        # 3. select_md_candidates : garantit le champion combiné Boltz-2 + Switch (type 321_seq_10) et évite RMSD > 2.5
        v_combo = _mk(321, 85.3, 1.14, b2_cons=67.3, b2_prob=0.475, sw=34.1)
        v_constit1 = _mk(10, 90.0, 0.70, b2_cons=75.0, b2_prob=0.25, sw=10.0)
        v_constit2 = _mk(11, 90.0, 0.70, b2_cons=72.0, b2_prob=0.25, sw=10.0)
        v_bad_rmsd = _mk(12, 85.1, 2.62, b2_cons=65.0, b2_prob=0.25, sw=None)
        md_sel = select_md_candidates([v_constit1, v_constit2, v_bad_rmsd, v_combo], cfg={"md": {"top_k": 2, "max_eval": 3}})
        assert v_combo in md_sel and v_bad_rmsd not in md_sel

        # 4. Équilibrage Allostérie par tâche : 14 tâches sur 2 workers -> 7/7 (pas 8/6)
        tasks_14 = [{"name": f"t{i}", "group": f"g{i // 2}"} for i in range(14)]
        shards_14 = _shard_tasks_for_workers(tasks_14, 2, group_key=None)
        assert [len(s) for s in shards_14] == [7, 7]
        assert "PYTHONWARNINGS" in Path("optobind_ai/modules/generators.py").read_text(encoding="utf-8")
        assert "PYTHONWARNINGS" in Path("optobind_ai/modules/boltz2.py").read_text(encoding="utf-8")

        # 5. Champ de force GAFF2 S0 pour DFHO (torsions conjuguées + impropres sp2) + zone grise Boltz-2 encadrée par MD
        import xml.etree.ElementTree as ET
        from rdkit import Chem
        from optobind_ai.modules.md_relax import build_rdkit_ligand_openmm_xml
        from optobind_ai.modules.validation import (
            apply_post_md_biosensor_gate,
            apply_post_validation_biosensor_gate,
        )
        import logging

        dfho = Chem.AddHs(Chem.SDMolSupplier("inputs/ligands/DFHBI-1T.sdf", removeHs=False)[0], addCoords=True)
        xml_s, _ = build_rdkit_ligand_openmm_xml(dfho, resname="LIG")
        root = ET.fromstring(xml_s)
        k_vals = {el.attrib["k1"] for el in root.findall(".//Proper")}
        assert "26.000" in k_vals and "8.500" in k_vals and len(root.findall(".//Improper")) >= 8

        log_g = logging.getLogger("test_gray_zone")
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        cfg_g = {"validation": {"biosensor_integrity_gate": True}, "boltz2": {"use_msa_server": False}}

        def _mk_gz(idx: int, prob: float, lig_d: float, dg: float, md_lig: float | None, md_sc: float | None, md_ph: float | None):
            v = _mk(idx, 94.9, 0.67, b2_cons=67.7, b2_prob=prob, sw=28.2)
            v.passed = True
            v.boltz2_ligand_shift_a = lig_d
            v.boltz2_metal_shift_a = 0.5
            v.boltz2_delta_g_kcal = dg
            v.photophysics_score = 56.0
            v.delta_photophysics_on_off = 20.0
            v.md_holo_lig_rmsd_a = md_lig
            v.md_holo_prot_rmsd_a = 1.6 if md_lig is not None else None
            v.md_stability_score = md_sc
            v.md_holo_photo_mean = md_ph
            return v

        v_gz_pass = _mk_gz(401, 0.36, 0.45, -7.0, 3.03, 62.6, 38.0)   # Zone grise + preuve MD stricte -> PASS
        v_gz_nomd = _mk_gz(402, 0.36, 0.45, -7.0, None, None, None)   # Zone grise sans MD -> FAIL
        v_gz_badmd = _mk_gz(403, 0.36, 0.45, -7.0, 3.80, 50.0, 35.0)  # Zone grise MD_Lig > 3.5 -> FAIL
        v_gz_badlig = _mk_gz(404, 0.36, 2.20, -7.0, 2.50, 65.0, 40.0) # LigΔ > 1.5 -> recalé dès Anti-Illusion
        v_low_prob = _mk_gz(405, 0.33, 0.45, -7.0, 2.50, 65.0, 40.0)  # P(bind) < 0.35 -> FAIL
        gz_all = [v_gz_pass, v_gz_nomd, v_gz_badmd, v_gz_badlig, v_low_prob]
        apply_post_validation_biosensor_gate(gz_all, tgt_zn, cfg_g, log_g)
        apply_post_md_biosensor_gate(gz_all, cfg_g, log_g)
        assert v_gz_pass.passed is True
        assert all(v.passed is False for v in (v_gz_nomd, v_gz_badmd, v_gz_badlig, v_low_prob))

    def test_maturation_photo_anchor_lock_md_consensus_and_deep_pocket_burial(self, tmp_path: Path):
        """
        Vérifie les 3 leviers issus du diagnostic camp_184421 :
          1. Verrouillage automatique des ancres photophysiques actives (pont H / stacking) en Maturation 3quater,
          2. Sélection MD priorisant consensus serré (LigΔ <= 2.5 Å) + switch positif (ΔPhoto > 0) avant LigΔ=20 Å / ΔPhoto=-51,
          3. Pénalité anti-gouttière de surface (angle solide sphérique + r/Rg > 0.85) dans score_scaffold_pocket_burial.
        """
        from optobind_ai.modules.biophysics import analyze_fluorophore_photophysics
        from optobind_ai.modules.generators import score_scaffold_pocket_burial
        from optobind_ai.modules.md_relax import select_md_candidates
        from optobind_ai.modules.refinement import (
            build_pocket_maturation_fixed_positions,
            score_maturation_mutant,
        )
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        # 1. Ancres photophysiques actives (H-bond + π-π) protégées pendant la maturation
        pdb_anchor = tmp_path / "anchor_pocket.pdb"
        pdb_anchor.write_text(
            "".join([
                # Res 1 : ARG donneur H-bond à 2.9 Å de l'oxygène O1 (x=2.8, y=0, z=0)
                "ATOM      1  CA  ARG A   1       6.800   0.000   0.000  1.00 92.00           C\n",
                "ATOM      2  NH1 ARG A   1       5.700   0.000   0.000  1.00 92.00           N\n",
                # Res 2 : PHE empilée parallèlement au plan Z=0 à z=+3.6 Å
                "ATOM      3  CA  PHE A   2       0.000   3.200   3.600  1.00 92.00           C\n",
                "ATOM      4  CG  PHE A   2       0.000   1.200   3.600  1.00 92.00           C\n",
                "ATOM      5  CD1 PHE A   2       1.200   0.600   3.600  1.00 92.00           C\n",
                "ATOM      6  CD2 PHE A   2      -1.200   0.600   3.600  1.00 92.00           C\n",
                "ATOM      7  CE1 PHE A   2       1.200  -0.600   3.600  1.00 92.00           C\n",
                "ATOM      8  CE2 PHE A   2      -1.200  -0.600   3.600  1.00 92.00           C\n",
                "ATOM      9  CZ  PHE A   2       0.000  -1.200   3.600  1.00 92.00           C\n",
                # Res 3–6 : résidus voisins de poche non-ancres (<= 5.0 Å)
                "ATOM     10  CA  ALA A   3      -3.800   0.000   2.000  1.00 92.00           C\n",
                "ATOM     11  CA  ALA A   4       0.000  -4.200   1.500  1.00 92.00           C\n",
                "ATOM     12  CA  ALA A   5       0.000   4.200  -1.500  1.00 92.00           C\n",
                "ATOM     13  CA  ALA A   6       2.000   3.500  -2.500  1.00 92.00           C\n",
                # Fluorophore plan 9 atomes dans Z=0 (O1 phénolate à x=2.8)
                "HETATM   14  C1  LIG L   1      -1.400   0.000   0.000  1.00 20.00           C\n",
                "HETATM   15  C2  LIG L   1      -0.700   1.200   0.000  1.00 20.00           C\n",
                "HETATM   16  C3  LIG L   1       0.700   1.200   0.000  1.00 20.00           C\n",
                "HETATM   17  C4  LIG L   1       1.400   0.000   0.000  1.00 20.00           C\n",
                "HETATM   18  C5  LIG L   1       0.700  -1.200   0.000  1.00 20.00           C\n",
                "HETATM   19  C6  LIG L   1      -0.700  -1.200   0.000  1.00 20.00           C\n",
                "HETATM   20  C7  LIG L   1      -2.600   0.000   0.000  1.00 20.00           C\n",
                "HETATM   21  N1  LIG L   1      -3.400   0.900   0.000  1.00 20.00           N\n",
                "HETATM   22  O1  LIG L   1       2.800   0.000   0.000  1.00 20.00           O\n",
                "END\n",
            ]),
            encoding="utf-8",
        )
        pinfo = analyze_fluorophore_photophysics(pdb_anchor)
        assert pinfo["has_fluorophore"] is True
        assert 1 in pinfo["hbond_anchor_positions"]
        assert 2 in pinfo["pi_anchor_positions"]
        assert {1, 2}.issubset(set(pinfo["active_anchor_positions"]))

        fixed_p, open_p = build_pocket_maturation_fixed_positions(
            pdb_anchor,
            n_res=6,
            motif_positions=[],
            shell_cutoff=5.5,
            min_open=3,
            max_open=6,
            protected_positions=set(pinfo["active_anchor_positions"]),
        )
        assert 1 in fixed_p and 2 in fixed_p
        assert set(open_p) == {3, 4, 5, 6}

        # 2. score_maturation_mutant : Photo=58 doit battre Photo=19 à pose/affinité comparables
        sc_t = Scaffold(index=301, pdb_path=pdb_anchor, run_id="m", n_residues=6)
        sq_t = DesignedSequence(index=1, scaffold=sc_t, sequence="AAAAAA", fasta_path=pdb_anchor)
        m_bright = ValidationResult(
            sequence=sq_t, pdb_path=pdb_anchor, plddt_mean=93.0, rmsd=0.5, motif_rmsd=0.3,
            photophysics_score=58.0, fluorophore_twist_deg=12.0, fluorophore_phenolate_hbonds=2,
            boltz2_bind_prob=0.49, boltz2_consensus_score=74.0, boltz2_ligand_shift_a=0.8,
            boltz2_chai_rmsd=0.4, boltz2_delta_g_kcal=-7.1,
        )
        m_dark = ValidationResult(
            sequence=sq_t, pdb_path=pdb_anchor, plddt_mean=93.0, rmsd=0.5, motif_rmsd=0.3,
            photophysics_score=19.0, fluorophore_twist_deg=42.0, fluorophore_phenolate_hbonds=0,
            boltz2_bind_prob=0.50, boltz2_consensus_score=74.0, boltz2_ligand_shift_a=0.7,
            boltz2_chai_rmsd=0.4, boltz2_delta_g_kcal=-7.1,
        )
        assert score_maturation_mutant(m_bright) > score_maturation_mutant(m_dark) + 15.0

        # 3. select_md_candidates sur le scénario réel camp_184421
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")

        def _mk_c(idx: int, root: int, comp: float, b2: float, prob: float, lig_d: float, dist: float, sw: float, dph: float):
            sc = Scaffold(index=idx, pdb_path=pdb_anchor, run_id="c18", n_residues=30, metadata={"root_scaffold_id": root})
            sq = DesignedSequence(index=1, scaffold=sc, sequence="A" * 30, fasta_path=pdb_anchor)
            return ValidationResult(
                sequence=sq, pdb_path=pdb_anchor, plddt_mean=92.5, rmsd=0.5, motif_rmsd=0.3,
                n_metal_coord=6, target_reporter_dist_a=dist, composite_score=comp,
                boltz2_consensus_score=b2, boltz2_bind_prob=prob, boltz2_ligand_shift_a=lig_d,
                boltz2_chai_rmsd=0.4, allosteric_switch_score=sw, delta_photophysics_on_off=dph,
                passed=False,
            )

        v_102 = _mk_c(102, 2, comp=97.1, b2=64.0, prob=0.493, lig_d=3.85, dist=10.34, sw=64.0, dph=+64.0)
        v_302 = _mk_c(302, 2, comp=83.8, b2=76.0, prob=0.454, lig_d=0.29, dist=10.10, sw=57.4, dph=+12.0)
        v_322 = _mk_c(322, 3, comp=91.5, b2=73.0, prob=0.506, lig_d=1.06, dist=10.81, sw=24.4, dph=+15.4)
        v_301 = _mk_c(301, 1, comp=89.3, b2=74.0, prob=0.515, lig_d=0.89, dist=11.45, sw=21.3, dph=+12.4)
        v_006_badpose = _mk_c(6, 6, comp=78.0, b2=50.0, prob=0.30, lig_d=20.59, dist=9.50, sw=35.0, dph=+10.0)
        v_302_inv = _mk_c(303, 4, comp=82.0, b2=79.0, prob=0.52, lig_d=1.20, dist=9.80, sw=30.0, dph=-51.1)

        picked = select_md_candidates(
            [v_006_badpose, v_302_inv, v_102, v_302, v_322, v_301],
            cfg={"md": {"top_k": 4, "max_eval": 4}},
            target_pdb=tgt_zn,
        )
        picked_ids = {v.sequence.scaffold.index for v in picked}
        assert {102, 302, 322, 301} == picked_ids
        assert 6 not in picked_ids and 303 not in picked_ids

        # 4. score_scaffold_pocket_burial + select_boltzgen_scaffolds_with_bounds (angle >= 88%, r/Rg <= 0.85)
        from optobind_ai.modules.generators import select_boltzgen_scaffolds_with_bounds
        from optobind_ai.modules.validation import apply_post_validation_biosensor_gate
        import logging

        b_res = score_scaffold_pocket_burial(pdb_anchor)
        assert "solid_angle_pct" in b_res and isinstance(b_res["solid_angle_pct"], float)

        staged_mock = [
            {"id": "deep", "burial": {"pocket_burial_score": 88.0, "solid_angle_pct": 92.0, "r_over_rg": 0.68, "contacts": 15, "metal_coord": 6, "n_clashes": 0, "is_collapsed_polyag": False}},
            {"id": "collapsed_polyag", "burial": {"pocket_burial_score": 49.5, "solid_angle_pct": 100.0, "r_over_rg": 0.78, "contacts": 20, "metal_coord": 6, "n_clashes": 0, "is_collapsed_polyag": True}},
            {"id": "clashing_deep", "burial": {"pocket_burial_score": 0.0, "solid_angle_pct": 100.0, "r_over_rg": 0.77, "contacts": 23, "metal_coord": 6, "n_clashes": 31, "is_collapsed_polyag": False}},
            {"id": "groove", "burial": {"pocket_burial_score": 78.0, "solid_angle_pct": 78.0, "r_over_rg": 0.89, "contacts": 13, "metal_coord": 6, "n_clashes": 0, "is_collapsed_polyag": False}},
            {"id": "surface", "burial": {"pocket_burial_score": 45.0, "solid_angle_pct": 60.0, "r_over_rg": 1.05, "contacts": 8, "metal_coord": 6, "n_clashes": 0, "is_collapsed_polyag": False}},
        ]
        kept_b, dropped_b, n_hard = select_boltzgen_scaffolds_with_bounds(
            staged_mock, n_variants=1, has_metal_target=True, min_metal_coord=4, max_r_over_rg=0.88, min_solid_angle_pct=82.0, max_clashes=2
        )
        assert n_hard == 1
        assert [x["id"] for x in kept_b] == ["deep"]
        assert "collapsed_polyag" in {x["id"] for x in dropped_b}
        assert "clashing_deep" in {x["id"] for x in dropped_b}

        # 4b. Exemption exacte des liabilities DG dans le motif verrouillé EF-hand (DKDGDGTITTKE) même à offset aléatoire
        from optobind_ai.modules.biophysics import (
            analyze_sequence_liabilities,
            find_target_motif_positions_in_sequence,
        )
        ef_pdb = tmp_path / "ef_motif.pdb"
        ef_seq = "DKDGDGTITTKE"
        _aa1_to_3 = {"D": "ASP", "K": "LYS", "G": "GLY", "T": "THR", "I": "ILE", "E": "GLU"}
        ef_pdb.write_text(
            "".join(
                f"ATOM  {i:5d}  CA  {_aa1_to_3[aa]} A{i:4d}    {i * 3.8:8.3f}   0.000   0.000  1.00 90.00           C\n"
                for i, aa in enumerate(ef_seq, 1)
            ) + "END\n",
            encoding="utf-8",
        )
        full_seq = ("EALK" * 14) + ef_seq + ("EALK" * 25)  # 56 + 12 + 100 = 168 AA (offset aléatoire 57..68)
        ex_pos = find_target_motif_positions_in_sequence(full_seq, ef_pdb)
        assert ex_pos == set(range(57, 69))
        liab_res = analyze_sequence_liabilities(full_seq, exempt_positions=ex_pos)
        assert liab_res["n_liabilities"] == 0 and len(liab_res["exempted"]) == 2

        # 5. Gate validation 3D : Burial < 85% rétrogradé PASS -> FAIL, Burial >= 85% conservé PASS
        v_buried = _mk_c(501, 10, comp=92.0, b2=78.0, prob=0.55, lig_d=1.1, dist=8.5, sw=45.0, dph=+25.0)
        v_buried.passed = True
        v_buried.photophysics_score = 62.0
        v_buried.ligand_burial_pct = 89.2
        v_exposed = _mk_c(502, 11, comp=92.0, b2=78.0, prob=0.55, lig_d=1.1, dist=8.5, sw=45.0, dph=+25.0)
        v_exposed.passed = True
        v_exposed.photophysics_score = 62.0
        v_exposed.ligand_burial_pct = 77.1
        dem = apply_post_validation_biosensor_gate(
            [v_buried, v_exposed], tgt_zn, {"validation": {"min_ligand_burial_pct": 85.0}}, logging.getLogger("test_burial")
        )
        assert dem == 1
        assert v_buried.passed is True
        assert v_exposed.passed is False and "Burial=77.1%" in v_exposed.metadata["biosensor_gate_reasons"]

    def test_boltz2_apo_ddg_anionic_phenolate_6czi_benchmark_and_lead_opt(self, tmp_path: Path):
        """
        Vérifie les 3 améliorations majeures :
          1. Boltz-2 différentiel Holo vs Apo (YAML state='apo', ΔΔG, ΔP(bind), Kd_Apo/Holo + export CSV),
          2. Chimie phénolate anionique (-O⁻, -1 à pH 7.4) en OpenMM MD + benchmark cristallin 6CZI réel,
          3. Lead Optimization en 1 clic (--lead-opt-bundle -> saut direct Maturation + Boltz-2 + MD).
        """
        import asyncio
        import csv
        import json
        import logging
        import subprocess
        import sys
        import yaml
        from optobind_ai.modules.boltz2 import (
            build_boltz2_yaml,
            run_boltz2_orthogonal_validation,
        )
        from optobind_ai.modules.reporting import build_report
        from optobind_ai.utils.config import DEFAULT_CONFIG
        from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

        logger = logging.getLogger("test_123_major")
        tgt_zn = Path("inputs/targets/zn2+_1a1l_auto.pdb")
        lig_dfhbi = Path("inputs/ligands/DFHBI-1T.sdf")

        # 1. Boltz-2 YAML state='apo' retire l'ion métallique tout en gardant le fluorophore binder
        y_holo, b_holo = build_boltz2_yaml("A" * 30, tgt_zn, lig_dfhbi, tmp_path / "h.yaml", state="holo", logger=logger)
        y_apo, b_apo = build_boltz2_yaml("A" * 30, tgt_zn, lig_dfhbi, tmp_path / "a.yaml", state="apo", logger=logger)
        d_holo = yaml.safe_load(y_holo.read_text(encoding="utf-8"))
        d_apo = yaml.safe_load(y_apo.read_text(encoding="utf-8"))
        assert b_holo is not None and b_apo is not None
        assert any("ccd" in (e.get("ligand") or {}) for e in d_holo["sequences"])
        assert not any("ccd" in (e.get("ligand") or {}) for e in d_apo["sequences"])
        assert d_apo["properties"] == [{"affinity": {"binder": b_apo}}]

        # Exécution Boltz-2 dry_run avec check_apo=True -> ΔΔG, ΔP(bind), Kd_Apo/Holo + CSV
        sc = Scaffold(index=1, pdb_path=tgt_zn, run_id="b2apo", n_residues=30)
        sq = DesignedSequence(index=1, scaffold=sc, sequence="A" * 30, fasta_path=tmp_path / "s.fa")
        vr = ValidationResult(
            sequence=sq, pdb_path=tgt_zn, plddt_mean=93.0, rmsd=0.5, motif_rmsd=0.3,
            n_metal_coord=4, target_reporter_dist_a=8.0, photophysics_score=65.0,
            composite_score=88.0, passed=True,
        )
        run_boltz2_orthogonal_validation([vr], lig_dfhbi, tgt_zn, tmp_path / "b2_out", True, DEFAULT_CONFIG, logger)
        assert vr.boltz2_apo_bind_prob is not None
        assert vr.boltz2_apo_kd_um is not None
        assert vr.boltz2_delta_delta_g_kcal is not None and vr.boltz2_delta_delta_g_kcal < 0
        assert vr.boltz2_kd_ratio_apo_holo is not None and vr.boltz2_kd_ratio_apo_holo > 1.0

        rep_csv = build_report([sc], [sq], [vr], tmp_path / "report.csv", "b2apo", DEFAULT_CONFIG, logger)
        with rep_csv.open("r", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
        assert rows[0]["boltz2_delta_delta_g_kcal"] != "N/A"
        assert rows[0]["boltz2_kd_ratio_apo_holo"] != "N/A"

        # 2. Phénolate anionique (-O⁻) si RDKit disponible + Endpoint réel 6CZI
        try:
            from rdkit import Chem
            from optobind_ai.modules.md_relax import (
                build_rdkit_ligand_openmm_xml,
                deprotonate_fluorogenic_phenolate,
            )
            dfhbi = Chem.AddHs(Chem.SDMolSupplier(str(lig_dfhbi), removeHs=False)[0], addCoords=True)
            assert Chem.GetFormalCharge(dfhbi) == 0
            ion_mol, changed = deprotonate_fluorogenic_phenolate(dfhbi, ph=7.4)
            assert changed is True
            assert Chem.GetFormalCharge(ion_mol) == -1
            assert ion_mol.GetNumAtoms() == dfhbi.GetNumAtoms() - 1
            xml_ion, _ = build_rdkit_ligand_openmm_xml(ion_mol, resname="LIG")
            assert "charge=" in xml_ion
            # À pH acide (4.5), pas de déprotonation
            acid_mol, changed_acid = deprotonate_fluorogenic_phenolate(dfhbi, ph=4.5)
            assert changed_acid is False and Chem.GetFormalCharge(acid_mol) == 0
        except ImportError:
            pass

        from optobind_ai.web import server as web_server
        web_server._BENCHMARK_6CZI_CACHE = None
        resp_6czi = asyncio.run(web_server.api_benchmark_6czi(None))  # type: ignore[arg-type]
        assert resp_6czi.status_code == 200
        b6 = json.loads(resp_6czi.body.decode("utf-8"))
        assert b6["pdb_id"] == "6CZI"
        assert b6["measured"]["ligand_burial_pct"] >= 90.0
        assert b6["measured"]["solid_angle_pct"] == 100.0
        assert b6["experimental"]["kd_um"] == 0.56

        # 3. Lead Optimization end-to-end (--lead-opt-bundle en --dry-run)
        lo_bundle = tmp_path / "lead_opt.json"
        lo_bundle.write_text(
            json.dumps({
                "candidate_name": "test_lead_scaffold_102_seq_06",
                "sequence": "A" * 30,
                "holo_pdb": str(tgt_zn.resolve()),
                "parent_metrics": {
                    "plddt_mean": 92.9,
                    "photophysics_score": 68.7,
                    "allosteric_switch_score": 64.0,
                    "delta_photophysics_on_off": 64.0,
                    "boltz2_consensus_score": 64.0,
                    "boltz2_bind_prob": 0.493,
                    "boltz2_ligand_shift_a": 3.85,
                    "boltz2_chai_rmsd": 0.58,
                    "n_metal_coord": 4,
                    "target_reporter_dist_a": 8.0,
                },
            }),
            encoding="utf-8",
        )
        lo_cfg = tmp_path / "lo_cfg.yaml"
        lo_cfg.write_text(yaml.safe_dump(DEFAULT_CONFIG, sort_keys=False), encoding="utf-8")
        lo_env = dict(**__import__("os").environ, OPTOBIND_NO_WSL_REDIRECT="1")
        proc = subprocess.run(
            [
                sys.executable, "orchestrator.py",
                "--run-id", "opt_unit_test",
                "--config", str(lo_cfg),
                "--target", str(tgt_zn),
                "--ligand", str(lig_dfhbi),
                "--lead-opt-bundle", str(lo_bundle),
                "--output-dir", str(tmp_path / "lo_out"),
                "--dry-run",
            ],
            capture_output=True,
            text=True,
            env=lo_env,
            timeout=60,
        )
        assert proc.returncode == 0, proc.stdout + "\n" + proc.stderr
        assert "MODE LEAD OPTIMIZATION" in proc.stdout
        assert "MODULE 1 : Génération 3D" not in proc.stdout
        assert (tmp_path / "lo_out" / "opt_unit_test" / "reports" / "report.csv").is_file()
        assert (tmp_path / "lo_out" / "opt_unit_test" / "reports" / "md_validation.csv").is_file()
        # Vérifier que les mutants maturés 3xx promus conservent aussi Boltz-2 ΔΔG & Kd_Apo/Holo dans report.csv
        with (tmp_path / "lo_out" / "opt_unit_test" / "reports" / "report.csv").open("r", encoding="utf-8-sig") as fh:
            lo_rows = list(csv.DictReader(fh))
        mat_with_ddg = [
            r for r in lo_rows
            if "_scaffold_3" in r["variant_name"]
            and r.get("boltz2_delta_delta_g_kcal") not in (None, "", "N/A")
            and r.get("boltz2_kd_ratio_apo_holo") not in (None, "", "N/A")
        ]
        assert len(mat_with_ddg) >= 1


def test_md_selection_no_unvalidated_rejects_and_maturation_cycle_chaining(tmp_path: Path) -> None:
    """
    Régression directe du run réel `camp_213753` :
      1. `select_md_candidates` ne doit JAMAIS préférer des rejets non validés (Boltz2=N/A,
         Allostery=N/A, ou clashes>1) aux finalistes cohérents (Boltz-2 validé, LigΔ<=4.5 Å,
         ΔPhoto>0, clashes<=1) comme `321_seq_15`, `301_seq_08` et `321_seq_12`.
      2. En Maturation multi-cycles (`cycle_num=2`), un mutant promu du Cycle 1
         (`P(bind)=0.36, Photo=48.8, LigΔ=2.97 Å, ΔPhoto=+19.8`) doit être chaîné comme
         parent du Cycle 2 au lieu de repartir sur le parent initial du Cycle 1
         (`P(bind)=0.26, Photo=32.1, LigΔ=2.47 Å`).
    """
    import logging
    from optobind_ai.modules.md_relax import select_md_candidates
    from optobind_ai.modules.refinement import _run_boltz2_pocket_maturation_round
    from optobind_ai.utils.config import DEFAULT_CONFIG
    from optobind_ai.utils.io_helpers import DesignedSequence, Scaffold, ValidationResult

    logger = logging.getLogger("test_camp_213753_fixes")
    pdb_file = tmp_path / "dummy.pdb"
    pdb_file.write_text(
        "ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 90.00           C\n"
        "HETATM    2 CA    CA B   1       3.000   0.000   0.000  1.00 90.00          CA\n"
        "HETATM    3  C1  LIG C   1      11.000   0.000   0.000  1.00 90.00           C\n"
        "END\n",
        encoding="utf-8",
    )

    def _mk_vr(
        sc_idx: int,
        seq_idx: int,
        *,
        plddt: float = 89.5,
        rmsd: float = 0.85,
        clashes: int = 0,
        burial: float = 94.5,
        photo: float = 38.0,
        sw: float | None = 33.0,
        dphoto: float | None = 12.0,
        b2_cons: float | None = 60.0,
        b2_lig: float | None = 1.5,
        b2_rmsd: float | None = 0.6,
        b2_prob: float | None = 0.35,
        comp: float = 75.0,
        dist: float = 8.8,
        parent_root: int | None = None,
    ) -> ValidationResult:
        sc = Scaffold(
            index=sc_idx,
            pdb_path=pdb_file,
            run_id="camp_test",
            metadata={"root_scaffold_id": parent_root} if parent_root is not None else {},
        )
        seq = DesignedSequence(
            index=seq_idx,
            scaffold=sc,
            sequence="DKDGDGTITTKE" + "AEKLA" * 30,
            fasta_path=pdb_file,
            mpnn_score=0.45,
        )
        return ValidationResult(
            sequence=seq,
            pdb_path=pdb_file,
            plddt_mean=plddt,
            rmsd=rmsd,
            n_clashes=clashes,
            n_metal_coord=5,
            target_reporter_dist_a=dist,
            ligand_burial_pct=burial,
            photophysics_score=photo,
            allosteric_switch_score=sw,
            delta_photophysics_on_off=dphoto,
            boltz2_consensus_score=b2_cons,
            boltz2_ligand_shift_a=b2_lig,
            boltz2_chai_rmsd=b2_rmsd,
            boltz2_bind_prob=b2_prob,
            composite_score=comp,
            passed=False,
        )

    # 1. Test select_md_candidates : 4 champions cohérents (même lignée racine 1) + 3 rejets non validés (lignées 2, 4, 5)
    v_321_15 = _mk_vr(321, 15, b2_cons=64.9, b2_lig=0.41, photo=37.1, sw=33.5, dphoto=8.5, b2_prob=0.30, comp=83.6, parent_root=1)
    v_301_08 = _mk_vr(301, 8, b2_cons=57.3, b2_lig=2.97, photo=48.8, sw=32.9, dphoto=19.8, b2_prob=0.36, comp=74.9, clashes=1, parent_root=1)
    v_321_12 = _mk_vr(321, 12, b2_cons=63.4, b2_lig=1.20, photo=39.0, sw=33.4, dphoto=19.0, b2_prob=0.35, comp=74.5, clashes=1, parent_root=1)
    v_001_05 = _mk_vr(1, 5, b2_cons=46.1, b2_lig=2.47, photo=32.1, sw=35.3, dphoto=8.1, b2_prob=0.26, comp=72.0, clashes=1, parent_root=1)
    # Rejets non validés (Boltz2=None, Allostery=None) sur d'autres lignées
    v_unval_101 = _mk_vr(101, 3, b2_cons=None, b2_lig=None, b2_rmsd=None, b2_prob=None, sw=None, dphoto=None, clashes=3, comp=68.0, parent_root=4)
    v_unval_005 = _mk_vr(5, 3, b2_cons=None, b2_lig=None, b2_rmsd=None, b2_prob=None, sw=None, dphoto=None, dist=15.1, burial=78.1, comp=65.0, parent_root=5)
    v_unval_002 = _mk_vr(2, 3, b2_cons=None, b2_lig=None, b2_rmsd=None, b2_prob=None, sw=None, dphoto=None, plddt=81.0, rmsd=2.15, comp=60.0, parent_root=2)
    # Switch inversé
    v_inv_102 = _mk_vr(102, 3, b2_cons=58.2, b2_lig=0.94, photo=20.9, sw=14.9, dphoto=-63.4, b2_prob=0.41, comp=83.5, parent_root=1)

    selected_md = select_md_candidates(
        [v_321_15, v_301_08, v_321_12, v_001_05, v_unval_101, v_unval_005, v_unval_002, v_inv_102],
        cfg={"md": {"top_k": 4, "max_eval": 6}},
        target_pdb=pdb_file,
    )
    sel_names = {v.sequence.name for v in selected_md}
    assert v_321_15.sequence.name in sel_names
    assert v_301_08.sequence.name in sel_names
    assert v_321_12.sequence.name in sel_names
    assert v_unval_101.sequence.name not in sel_names
    assert v_unval_005.sequence.name not in sel_names
    assert v_unval_002.sequence.name not in sel_names
    assert v_inv_102.sequence.name not in sel_names

    # 2. Test chaînage Maturation Cycle 2 : 301_seq_08 (fresh, LigΔ=2.97, P=0.36, Photo=48.8) doit passer devant 001_seq_05 (déjà utilisé en Cycle 1)
    used_parents = {v_001_05.sequence.name}
    cfg_m = {
        **DEFAULT_CONFIG,
        "refinement": {
            **DEFAULT_CONFIG["refinement"],
            "enabled": True,
            "boltz2_maturation": True,
            "maturation_top_k": 1,
            "maturation_num_seq_per_parent": 4,
            "maturation_batch_per_parent": 2,
            "maturation_promote_top_k": 1,
        },
        "boltz2": {**DEFAULT_CONFIG["boltz2"], "enabled": True},
    }
    lig_sdf = Path("inputs/ligands/DFHBI.sdf")
    if not lig_sdf.is_file():
        lig_sdf = Path("inputs/ligands/DFHBI-1T.sdf")
    _sc_out, _seq_out, _val_out = _run_boltz2_pocket_maturation_round(
        validation_results=[v_001_05, v_301_08],
        scaffolds=[v_001_05.sequence.scaffold, v_301_08.sequence.scaffold],
        sequences=[v_001_05.sequence, v_301_08.sequence],
        target_pdb=pdb_file,
        ligand_file=lig_sdf,
        pdbs_dir=tmp_path / "mat_pdbs",
        fasta_dir=tmp_path / "mat_fa",
        resolved_contigs="30-30",
        run_id="camp_test",
        dry_run=True,
        cfg=cfg_m,
        logger=logger,
        cycle_num=2,
        total_cycles=2,
        used_parent_names=used_parents,
    )
    assert v_301_08.sequence.name in used_parents, "Cycle 2 doit chaîner sur le gagnant frais 301_seq_08 plutôt que repartir sur 001_seq_05"


def test_openmm_ecc_charge_scaling():
    """Vérifie la mise à l'échelle ECC 0.75× des ions divalents (+1.50e) et du phénolate (-0.75e)."""
    import xml.etree.ElementTree as ET
    from optobind_ai.modules.md_relax import (
        DEFAULT_ECC_CHARGE_SCALE,
        _build_metal_ion_xml,
        build_rdkit_ligand_openmm_xml,
        deprotonate_fluorogenic_phenolate,
    )
    from optobind_ai.utils.config import DEFAULT_CONFIG

    assert DEFAULT_ECC_CHARGE_SCALE == pytest.approx(0.75)
    assert DEFAULT_CONFIG["md"]["ecc_charge_scale"] == pytest.approx(0.75)

    # 1. Ions métalliques divalents : +2.0 * 0.75 = +1.50e + masses atomiques exactes
    metal_xml = _build_metal_ion_xml({"CA", "ZN"}, ecc_charge_scale=0.75)
    m_root = ET.fromstring(metal_xml)
    masses = {el.attrib["name"]: float(el.attrib["mass"]) for el in m_root.findall(".//AtomTypes/Type")}
    assert masses["OPTOMET_CA"] == pytest.approx(40.078, abs=1e-3)
    assert masses["OPTOMET_ZN"] == pytest.approx(65.380, abs=1e-3)

    res_charges = {el.attrib["name"]: float(el.attrib["charge"]) for el in m_root.findall(".//Residues/Residue/Atom")}
    nb_charges = {el.attrib["type"]: float(el.attrib["charge"]) for el in m_root.findall(".//NonbondedForce/Atom")}
    assert res_charges["CA"] == pytest.approx(1.50, abs=1e-4)
    assert res_charges["ZN"] == pytest.approx(1.50, abs=1e-4)
    assert nb_charges["OPTOMET_CA"] == pytest.approx(1.50, abs=1e-4)
    assert nb_charges["OPTOMET_ZN"] == pytest.approx(1.50, abs=1e-4)

    # Désactivation ECC (1.0×) -> +2.00e
    raw_metal_xml = _build_metal_ion_xml({"CA"}, ecc_charge_scale=1.0)
    raw_nb = {el.attrib["type"]: float(el.attrib["charge"]) for el in ET.fromstring(raw_metal_xml).findall(".//NonbondedForce/Atom")}
    assert raw_nb["OPTOMET_CA"] == pytest.approx(2.00, abs=1e-4)

    # 2. Ligand phénolate anionique (-1 * 0.75 = -0.75e) vs ligand neutre (0.00e)
    lig_path = Path("inputs/ligands/DFHBI-1T.sdf")
    if lig_path.is_file():
        try:
            from rdkit import Chem
        except ImportError:
            return
        neutral_mol = Chem.AddHs(Chem.SDMolSupplier(str(lig_path), removeHs=False)[0], addCoords=True)
        ion_mol, changed = deprotonate_fluorogenic_phenolate(neutral_mol, ph=7.4)
        assert changed is True and Chem.GetFormalCharge(ion_mol) == -1

        xml_ion, _ = build_rdkit_ligand_openmm_xml(ion_mol, resname="LIG", ecc_charge_scale=0.75)
        ion_root = ET.fromstring(xml_ion)
        q_res_ion = [float(el.attrib["charge"]) for el in ion_root.findall(".//Residues/Residue/Atom")]
        q_nb_ion = [float(el.attrib["charge"]) for el in ion_root.findall(".//NonbondedForce/Atom")]
        assert sum(q_res_ion) == pytest.approx(-0.75, abs=1e-4)
        assert sum(q_nb_ion) == pytest.approx(-0.75, abs=1e-4)
        assert q_res_ion == q_nb_ion

        xml_raw, _ = build_rdkit_ligand_openmm_xml(ion_mol, resname="LIG", ecc_charge_scale=1.0)
        q_raw = [float(el.attrib["charge"]) for el in ET.fromstring(xml_raw).findall(".//NonbondedForce/Atom")]
        assert sum(q_raw) == pytest.approx(-1.00, abs=1e-4)

        xml_neu_ecc, _ = build_rdkit_ligand_openmm_xml(neutral_mol, resname="LIG", ecc_charge_scale=0.75)
        xml_neu_raw, _ = build_rdkit_ligand_openmm_xml(neutral_mol, resname="LIG", ecc_charge_scale=1.0)
        q_neu_ecc = [float(el.attrib["charge"]) for el in ET.fromstring(xml_neu_ecc).findall(".//NonbondedForce/Atom")]
        q_neu_raw = [float(el.attrib["charge"]) for el in ET.fromstring(xml_neu_raw).findall(".//NonbondedForce/Atom")]
        assert sum(q_neu_ecc) == pytest.approx(0.0, abs=1e-4)
        assert q_neu_ecc == q_neu_raw


def test_md_planarity_and_explicit_solvent_defaults():
    """Vérifie le suivi de planarité méthine en MD (Holo vs Apo) et que l'eau explicite TIP3P est OFF par défaut."""
    import xml.etree.ElementTree as ET
    from optobind_ai.modules.md_relax import (
        _build_metal_ion_xml,
        compute_md_dynamic_photo_score,
        compute_md_stability_score,
    )
    from optobind_ai.utils.config import DEFAULT_CONFIG
    from optobind_ai.web.schemas import MDConfig

    # 1. L'eau explicite TIP3P + 150 mM NaCl doit être OFF par défaut partout (config.py & Pydantic)
    assert DEFAULT_CONFIG["md"]["explicit_solvent_enabled"] is False
    assert DEFAULT_CONFIG["md"]["explicit_solvent_top_k"] == 2
    assert DEFAULT_CONFIG["md"]["explicit_solvent_ionic_strength_m"] == pytest.approx(0.15)
    md_schema = MDConfig()
    assert md_schema.explicit_solvent_enabled is False
    assert md_schema.explicit_solvent_top_k == 2
    assert md_schema.explicit_solvent_md_ns == pytest.approx(1.0)
    assert md_schema.explicit_solvent_ionic_strength_m == pytest.approx(0.15)

    # 2. Override XML métal compatible avec amber14/tip3p.xml ET implicit/gbn2.xml
    metal_xml = _build_metal_ion_xml({"CA"}, ecc_charge_scale=0.75)
    res_el = ET.fromstring(metal_xml).find(".//Residues/Residue")
    assert res_el is not None and res_el.attrib.get("override") == "1"

    # 3. Planarité dynamique du pont méthine (fenêtre radiative |twist| <= 15°)
    holo_dyn = compute_md_dynamic_photo_score([78.0, 82.0, 80.0, 76.0], [6.0, 11.0, 14.0, 18.0])
    assert holo_dyn["twist_mean_deg"] == pytest.approx(12.2, abs=0.15)
    assert holo_dyn["planar_15_frac"] == pytest.approx(0.75, abs=1e-3)
    assert holo_dyn["planar_15_pct"] == pytest.approx(75.0, abs=0.1)

    apo_dyn = compute_md_dynamic_photo_score([30.0, 28.0, 32.0, 26.0], [28.0, 36.0, 42.0, 34.0])
    assert apo_dyn["twist_mean_deg"] == pytest.approx(35.0, abs=0.1)
    assert apo_dyn["planar_15_pct"] == pytest.approx(0.0, abs=0.1)

    # 4. Le contraste ΔTwist (Apo tordu vs Holo plan) améliore le score de stabilité MD ON/OFF
    score_good_switch = compute_md_stability_score(
        holo_prot_rmsd_a=1.2,
        holo_lig_rmsd_a=1.4,
        holo_photo_mean=78.0,
        apo_lig_rmsd_a=3.8,
        apo_photo_mean=35.0,
        holo_twist_mean_deg=8.0,
        apo_twist_mean_deg=34.0,
    )
    score_no_twist_switch = compute_md_stability_score(
        holo_prot_rmsd_a=1.2,
        holo_lig_rmsd_a=1.4,
        holo_photo_mean=78.0,
        apo_lig_rmsd_a=3.8,
        apo_photo_mean=35.0,
        holo_twist_mean_deg=25.0,
        apo_twist_mean_deg=15.0,
    )
    assert score_good_switch > score_no_twist_switch


def test_boltzgen_slit_pocket_clamp_scoring(tmp_path):
    """Vérifie que le filtre géométrique 'fente plate' (Slit-Pocket Clamp) favorise un étau 7.4 Å face à une cavité lâche ou ouverte."""
    from optobind_ai.modules.generators import (
        score_scaffold_pocket_burial,
        select_boltzgen_scaffolds_with_bounds,
    )

    def _write_synthetic_pocket(path: Path, *, z_pos: float | None, z_neg: float | None) -> Path:
        lines: list[str] = []
        serial = 1
        rseq = 1
        # Paroi supérieure (+Z) : 4 résidus face au cœur conjugué plan (Z=0)
        if z_pos is not None:
            for x, y in [(-2.0, -1.0), (2.0, -1.0), (-2.0, 1.0), (2.0, 1.0)]:
                lines.append(
                    f"ATOM  {serial:5d}  CA  ALA A{rseq:4d}    {x:8.3f}{y:8.3f}{z_pos:8.3f}  1.00 90.00           C\n"
                )
                serial += 1
                rseq += 1
        # Paroi inférieure (-Z)
        if z_neg is not None:
            for x, y in [(-2.0, -1.0), (2.0, -1.0), (-2.0, 1.0), (2.0, 1.0)]:
                lines.append(
                    f"ATOM  {serial:5d}  CA  ALA A{rseq:4d}    {x:8.3f}{y:8.3f}{-z_neg:8.3f}  1.00 90.00           C\n"
                )
                serial += 1
                rseq += 1
        # Parois latérales (±X, ±Y) pour fermer l'enceinte 3D
        for x, y, z in [(-6.0, 0.0, 0.0), (6.0, 0.0, 0.0), (0.0, -5.5, 0.0), (0.0, 5.5, 0.0)]:
            lines.append(
                f"ATOM  {serial:5d}  CA  ALA A{rseq:4d}    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 90.00           C\n"
            )
            serial += 1
            rseq += 1
        # Fluorophore plan (8 atomes lourds dans le plan Z = 0)
        for idx_l, (lx, ly) in enumerate(
            [(-3.0, -1.0), (-1.5, -1.0), (0.0, -1.0), (1.5, -1.0), (-3.0, 1.0), (-1.5, 1.0), (0.0, 1.0), (1.5, 1.0)],
            1,
        ):
            lines.append(
                f"HETATM{serial:5d}  C{idx_l:<2d} LIG L   1    {lx:8.3f}{ly:8.3f}{0.0:8.3f}  1.00 20.00           C\n"
            )
            serial += 1
        lines.append("END\n")
        path.write_text("".join(lines), encoding="utf-8")
        return path

    p_slit = _write_synthetic_pocket(tmp_path / "slit_flat.pdb", z_pos=3.7, z_neg=3.7)
    p_loose = _write_synthetic_pocket(tmp_path / "loose_sphere.pdb", z_pos=6.5, z_neg=6.5)
    p_open = _write_synthetic_pocket(tmp_path / "open_shelf.pdb", z_pos=3.7, z_neg=None)

    b_slit = score_scaffold_pocket_burial(p_slit)
    b_loose = score_scaffold_pocket_burial(p_loose)
    b_open = score_scaffold_pocket_burial(p_open)

    assert b_slit["slit_two_sided"] is True
    assert b_slit["slit_gap_a"] == pytest.approx(7.4, abs=0.1)
    assert b_slit["slit_clamp_score"] >= 85.0

    assert b_loose["slit_two_sided"] is False
    assert b_loose["slit_clamp_score"] < 40.0

    assert b_open["slit_two_sided"] is False
    assert b_open["slit_clamp_score"] == 0.0

    assert b_slit["pocket_burial_score"] > b_loose["pocket_burial_score"] > b_open["pocket_burial_score"]

    # Vérifier le tri BoltzGen : la fente plate doit passer #1 devant la cavité lâche
    staged = [
        {"raw_idx": 0, "burial": b_loose},
        {"raw_idx": 1, "burial": b_open},
        {"raw_idx": 2, "burial": b_slit},
    ]
    kept, _, _ = select_boltzgen_scaffolds_with_bounds(
        staged, n_variants=2, max_r_over_rg=2.0, min_solid_angle_pct=0.0,
    )
    assert kept[0]["raw_idx"] == 2




























