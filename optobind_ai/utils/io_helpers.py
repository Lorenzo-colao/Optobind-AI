"""
optobind_ai.utils.io_helpers
=============================
Gestion des entrées/sorties du pipeline : création des répertoires de sortie,
copie de snapshots d'entrée, parsers PDB/FASTA légers.
"""

from __future__ import annotations

import logging
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

log = logging.getLogger("optobind")


# ──────────────────────────────────────────────────────────────────────────────
# Structures de données légères
# ──────────────────────────────────────────────────────────────────────────────

@dataclass
class Scaffold:
    """Représente un squelette 3D généré par RFdiffusion."""

    index      : int
    pdb_path   : Path
    run_id     : str
    n_residues : int  = 0
    metadata   : dict = field(default_factory=dict)

    @property
    def name(self) -> str:
        return f"{self.run_id}_scaffold_{self.index:03d}"


@dataclass
class DesignedSequence:
    """Représente une séquence optimisée par ProteinMPNN."""

    index        : int
    scaffold     : Scaffold
    sequence     : str
    fasta_path   : Path
    mpnn_score   : float = 0.0   # score global_score (log-vraisemblance négative)
    pi           : float = 7.0   # point isoélectrique théorique
    charge_ph7   : float = 0.0   # charge nette à pH 7.4
    gravy        : float = 0.0   # indice d'hydropathie GRAVY (< 0 = hydrophile)
    mw_kda       : float = 0.0   # masse moléculaire en kDa
    metadata     : dict  = field(default_factory=dict)

    @property
    def name(self) -> str:
        return f"{self.scaffold.name}_seq_{self.index:02d}"

    def to_fasta(self) -> str:
        return f">{self.name}\n{self.sequence}\n"


@dataclass
class ValidationResult:
    """Résultat de la validation structurale AlphaFold / Chai-1."""

    sequence           : DesignedSequence
    pdb_path           : Path | None = None
    plddt_mean         : float = 0.0
    plddt_pocket       : float = 0.0     # pLDDT moyen sur la poche de liaison
    rmsd               : float = float("inf")
    motif_rmsd         : float = float("inf") # RMSD Cα sur les résidus du motif fonctionnel (Å)
    n_clashes          : int   = 0
    ptm                : float = 0.0     # predicted TM-score (qualité du repliement global)
    iptm               : float = 0.0     # interface predicted TM-score (complexe / ligand)
    pae_mean           : float = 0.0     # PAE moyen global (Å)
    pae_inter          : float = 0.0     # PAE inter-domaines / inter-chaînes (Å)
    sasa                     : float = 0.0     # Surface accessible au solvant totale (Å²)
    delta_sasa               : float = 0.0     # Surface enfouie à l'interface (ΔSASA en Å²)
    hydrophobic_sasa_pct     : float = 0.0     # Pourcentage de surface hydrophobe (V, L, I, F, W, M)
    n_interface_hbonds       : int = 0         # Nombre de liaisons H à l'interface (d <= 3.5 Å)
    n_interface_salt_bridges : int = 0         # Nombre de ponts salins à l'interface (d <= 4.0 Å)
    solubility_score         : float | None = None  # Score mis à l'échelle Protein-Sol (> 0.45)
    solubility_percent       : float | None = None  # % de solubilité estimé Protein-Sol
    n_unpaired_cys           : int = 0              # Nombre de cystéines orphelines (non coordonnées / non pontées)
    unpaired_details         : str = ""             # Détail des cystéines libres (ex: C4(exp:29Å²))
    helix_pct                : float = 0.0          # % résidus en hélice alpha (runs >= 4)
    beta_pct                 : float = 0.0          # % résidus en brin beta (runs >= 2)
    coil_pct                 : float = 0.0          # % résidus en boucle/coil
    ramachandran_outliers_pct: float = 0.0          # % résidus outliers Ramachandran (< 2.0%)
    n_ramachandran_outliers  : int   = 0            # Nombre absolu d'outliers
    ramachandran_details     : str   = ""           # Détail des résidus outliers (ex: GLY28...)
    hbond_density            : float = 0.0          # Densité de liaisons H (H-bonds par 100 Å² de ΔSASA)
    ligand_burial_pct        : float = 0.0          # % d'enfouissement du ligand dans la poche (0-100%)
    n_metal_coord            : int   = 0            # Nombre de liaisons de coordination métal-protéine
    metal_coord_details      : str   = ""           # Détail des liaisons métal (ex: CYS14:SG(2.25Å))
    target_reporter_dist_a   : float | None = None  # Distance centroïde cible (métal/ligand) ↔ fluorophore (Å, idéal 5–9 Å)
    n_liabilities            : int   = 0            # Nombre de motifs de vulnérabilité de séquence (NG, DG, DP...)
    liabilities_details      : str   = ""           # Détail des vulnérabilités de séquence
    n_buns                   : int   = 0            # Atomes polaires enfouis non satisfaits (Buried Unsatisfied Polars)
    buns_details             : str   = ""           # Détail des atomes BUNS (ex: ASN42:ND2, LIG1:O3)
    sap_max                  : float = 0.0          # Score 3D SAP max (Spatial Aggregation Propensity, idéal < 0.35)
    sap_hotspots             : str   = ""           # Points chauds hydrophobes de surface (ex: LEU14(0.52))
    fluorophore_planarity_rmsd   : float | None = None  # RMSD hors-plan SVD du cœur conjugué du fluorophore (Å)
    fluorophore_twist_deg        : float | None = None  # Angle de torsion inter-cycles du fluorophore (0-90°)
    fluorophore_phenolate_hbonds : int   = 0            # Liaisons H protéine → O/N terminal (stabilisation phénolate)
    photophysics_score           : float | None = None  # Score de verrouillage photophysique fluorophore (0-100)
    apo_plddt                : float | None = None  # pLDDT moyen état OFF (Apo, sans cible)
    apo_iptm                 : float | None = None  # ipTM état OFF (affinité résiduelle fluorophore sans cible)
    apo_ligand_burial_pct    : float | None = None  # % enfouissement fluorophore à l'état OFF (Apo)
    apo_photophysics_score   : float | None = None  # Score photophysique fluorophore à l'état OFF (0–100)
    holo_apo_pocket_rmsd     : float | None = None  # Amplitude allostérique RMSD Cα poche Holo <-> Apo (Å)
    delta_burial_pct         : float | None = None  # Contraste fermeture poche : burial(Holo) - burial(Apo) (%)
    delta_iptm_on_off        : float | None = None  # Contraste ON/OFF : ipTM(Holo) - ipTM(Apo)
    delta_photophysics_on_off: float | None = None  # Contraste TICT ON/OFF : Photo(Holo) - Photo(Apo)
    offtarget_name           : str   = ""           # Compétiteur / leurre testé (ex: Mg2+, Ca2+, SMILES)
    offtarget_iptm           : float | None = None  # ipTM sur le compétiteur (doit être << ipTM Holo)
    selectivity_margin       : float | None = None  # Marge de sélectivité : ipTM(Holo) - ipTM(OffTarget)
    allosteric_switch_score  : float | None = None  # Score synthétique ON/OFF & sélectivité (0–100)
    boltz2_plddt                 : float | None = None  # pLDDT complexe prédit par Boltz-2 (0–100)
    boltz2_iptm                  : float | None = None  # ipTM ligand/interface prédit par Boltz-2 (0–1)
    boltz2_chai_rmsd             : float | None = None  # Consensus orthogonal : RMSD Cα Chai-1 ↔ Boltz-2 (Å)
    boltz2_ligand_shift_a        : float | None = None  # Décalage centroïde ligand Chai-1 ↔ Boltz-2 après superposition Cα (Å, idéal < 2.0 Å)
    boltz2_metal_shift_a         : float | None = None  # Décalage ion métallique Chai-1 ↔ Boltz-2 après superposition Cα (Å, idéal < 1.5 Å)
    boltz2_bind_prob             : float | None = None  # Probabilité de liaison Boltz-2 (affinity_probability_binary)
    boltz2_affinity_log10_ic50   : float | None = None  # Affinité brute Boltz-2 log10(IC50 µM) (plus négatif = plus fort)
    boltz2_delta_g_kcal          : float | None = None  # Énergie libre estimée ΔG ≈ -1.364*(6 - y) (kcal/mol)
    boltz2_kd_um                 : float | None = None  # Constante d'affinité estimée Kd / IC50 (µM)
    boltz2_consensus_score       : float | None = None  # Score orthogonal Consensus + Affinité Boltz-2 (0–100)
    boltz2_apo_bind_prob         : float | None = None  # Probabilité de liaison Boltz-2 à l'état Apo (sans cible)
    boltz2_apo_delta_g_kcal      : float | None = None  # Énergie libre Boltz-2 à l'état Apo (kcal/mol)
    boltz2_apo_kd_um             : float | None = None  # Constante d'affinité Boltz-2 à l'état Apo (µM)
    boltz2_delta_bind_prob       : float | None = None  # Contraste P(bind) Holo − Apo (> 0 = affinité ON > OFF)
    boltz2_delta_delta_g_kcal    : float | None = None  # Contraste ΔΔG = ΔG(Holo) − ΔG(Apo) (< 0 = liaison plus forte en Holo)
    boltz2_kd_ratio_apo_holo     : float | None = None  # Ratio sélectivité Kd(Apo) / Kd(Holo) (> 1 = activation par la cible)
    md_holo_prot_rmsd_a          : float | None = None  # Stabilité Cα protéine en Mini-MD OpenMM Holo à 310 K (Å)
    md_holo_lig_rmsd_a           : float | None = None  # Rétention fluorophore en Mini-MD OpenMM Holo à 310 K (Å)
    md_holo_photo_mean           : float | None = None  # Score photophysique moyen dynamique en MD Holo à 310 K (0–100)
    md_holo_twist_mean_deg       : float | None = None  # Angle moyen de torsion méthine du fluorophore en MD Holo (°, 0=plan)
    md_holo_planar_pct           : float | None = None  # % de frames MD Holo avec fluorophore plan (|twist| <= 15°, état ON)
    md_apo_lig_rmsd_a            : float | None = None  # Mobilité/expulsion fluorophore en Mini-MD Apo à 310 K (Å)
    md_apo_twist_mean_deg        : float | None = None  # Angle moyen de torsion méthine du fluorophore en MD Apo (°, état OFF)
    md_apo_planar_pct            : float | None = None  # % de frames MD Apo avec fluorophore plan (|twist| <= 15°)
    md_solvent_model             : str          = ""    # Modèle de solvant OpenMM final ('GBn2' ou 'TIP3P+150mM')
    md_stability_score           : float | None = None  # Score Wet-Lab Readiness OpenMM + Mini-MD (0–100)
    composite_score          : float = 0.0          # Score global multi-critères sur 100
    passed               : bool  = False
    metadata             : dict  = field(default_factory=dict)

    def _orthogonal_score_delta(self) -> float:
        """
        Ajustement centré issu des validations orthogonales aval (Boltz-2 + OpenMM MD 310 K).
        Retourne 0.0 si ni Boltz-2 ni OpenMM MD n'ont encore tourné (rétro-compatible à 100 %).
        """
        def _clamp(v: float, lo: float, hi: float) -> float:
            return max(lo, min(hi, v))

        delta = 0.0
        if self.boltz2_consensus_score is not None:
            b2 = float(self.boltz2_consensus_score)
            delta += _clamp(0.20 * (b2 - 55.0), -10.0, 9.0)
            rmsd_ok = self.boltz2_chai_rmsd is None or float(self.boltz2_chai_rmsd) <= 2.5
            lig_ok = self.boltz2_ligand_shift_a is None or float(self.boltz2_ligand_shift_a) <= 3.0
            if b2 >= 60.0 and rmsd_ok and lig_ok:
                delta += 2.0
            elif self.boltz2_chai_rmsd is not None and float(self.boltz2_chai_rmsd) > 3.5:
                delta -= 8.0

        if self.md_stability_score is not None:
            md_s = float(self.md_stability_score)
            delta += _clamp(0.35 * (md_s - 45.0), -15.0, 18.0)

        return delta

    def compute_composite_score(self, scoring_weights: dict[str, float] | None = None) -> float:
        """Calcule un score composite biophysique calibré sur 100 pour classer les candidats."""
        def _clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
            return max(lo, min(hi, v))

        w = scoring_weights or {}
        w_plddt = float(w.get("plddt", 25.0))
        w_pocket = float(w.get("pocket_plddt", 15.0))
        w_iptm = float(w.get("iptm", 10.0))
        w_motif = float(w.get("motif_rmsd", 12.0))
        w_rmsd = float(w.get("rmsd", 8.0))
        w_hbd = float(w.get("hbond_density", 8.0))
        w_burial = float(w.get("burial_or_dsasa", 7.0))
        w_hydro = float(w.get("hydrophobic_sasa", 5.0))
        w_rama = float(w.get("ramachandran", 5.0))
        w_coil = float(w.get("coil", 5.0))
        p_clash = float(w.get("penalty_clash", 5.0))
        p_cys = float(w.get("penalty_unpaired_cys", 10.0))
        p_liab = float(w.get("penalty_liability", 5.0))
        p_buns = float(w.get("penalty_buns", 2.0))

        s_plddt = w_plddt * _clamp((self.plddt_mean - 50.0) / 45.0)
        s_pocket = w_pocket * _clamp((self.plddt_pocket - 50.0) / 45.0) + w_iptm * _clamp(self.iptm if self.iptm > 0 else self.ptm)
        m_val = self.motif_rmsd if self.motif_rmsd != float("inf") else self.rmsd
        r_val = self.rmsd if self.rmsd != float("inf") else 5.0
        s_rmsd = w_motif * _clamp(1.0 - m_val / 2.5) + w_rmsd * _clamp(1.0 - r_val / 3.5)

        burial_ref = (self.ligand_burial_pct / 80.0) if self.ligand_burial_pct > 0 else (self.delta_sasa / 600.0)
        s_inter = w_hbd * _clamp(self.hbond_density / 0.40) + w_burial * _clamp(burial_ref)

        s_hydro = w_hydro * _clamp(1.0 - max(0.0, self.hydrophobic_sasa_pct - 20.0) / 25.0)
        s_rama = w_rama * _clamp(1.0 - self.ramachandran_outliers_pct / 4.0)
        s_coil = w_coil * _clamp(1.0 - max(0.0, self.coil_pct - 25.0) / 35.0)

        penalties = (
            p_clash * self.n_clashes
            + p_cys * self.n_unpaired_cys
            + p_liab * self.n_liabilities
            + p_buns * max(0, self.n_buns - 2)
            + min(6.0, 12.0 * max(0.0, self.sap_max - 0.45))
        )
        base = round(_clamp(s_plddt + s_pocket + s_rmsd + s_inter + s_hydro + s_rama + s_coil - penalties, 0.0, 100.0), 1)
        self.metadata["base_composite_score"] = base
        self.composite_score = round(_clamp(base + self._orthogonal_score_delta(), 0.0, 100.0), 1)
        return self.composite_score

    def refresh_composite_score(self, scoring_weights: dict[str, float] | None = None) -> float:
        """
        Met à jour ``composite_score`` de façon idempotente après Boltz-2 / OpenMM MD
        en préservant la base structurale initiale (y compris sur objets simulés en test).
        """
        if scoring_weights is not None:
            return self.compute_composite_score(scoring_weights=scoring_weights)
        if "base_composite_score" in self.metadata:
            base = float(self.metadata["base_composite_score"])
        elif (
            self.composite_score > 0.0
            and self.plddt_pocket == 0.0
            and self.ptm == 0.0
            and self.delta_sasa == 0.0
        ):
            base = float(self.composite_score)
            self.metadata["base_composite_score"] = base
        else:
            return self.compute_composite_score()
        self.composite_score = round(max(0.0, min(100.0, base + self._orthogonal_score_delta())), 1)
        return self.composite_score

    def validate(
        self,
        rmsd_thresh: float = 2.0,
        plddt_thresh: float = 85.0,
        *,
        rmsd_threshold: float | None = None,
        motif_rmsd_threshold: float | None = 1.5,
        plddt_threshold: float | None = None,
        max_unpaired_cys: int | None = 0,
        max_hydrophobic_sasa_pct: float | None = 35.0,
        max_coil_pct: float | None = 45.0,
        max_ramachandran_outliers_pct: float | None = 2.0,
        min_hbond_density: float | None = None,
        max_liabilities: int | None = 0,
        max_clashes: int | None = 1,
        max_sap_score: float | None = 0.70,
    ) -> bool:
        """Applique les critères de succès, enregistre ``fail_reasons`` et met à jour ``passed``."""
        r_thresh = rmsd_threshold if rmsd_threshold is not None else rmsd_thresh
        m_thresh = motif_rmsd_threshold
        p_thresh = plddt_threshold if plddt_threshold is not None else plddt_thresh
        cys_ok   = (self.n_unpaired_cys <= max_unpaired_cys) if max_unpaired_cys is not None else True
        hydro_ok = (self.hydrophobic_sasa_pct <= max_hydrophobic_sasa_pct) if max_hydrophobic_sasa_pct is not None else True
        motif_ok = (self.motif_rmsd < m_thresh) if (m_thresh is not None and self.motif_rmsd != float("inf")) else True
        coil_ok  = (self.coil_pct <= max_coil_pct) if max_coil_pct is not None else True
        rama_ok  = (self.ramachandran_outliers_pct <= max_ramachandran_outliers_pct) if max_ramachandran_outliers_pct is not None else True
        hb_ok    = (self.hbond_density >= min_hbond_density) if (min_hbond_density is not None and self.delta_sasa > 0) else True
        liab_ok  = (self.n_liabilities <= max_liabilities) if max_liabilities is not None else True
        clash_ok = (self.n_clashes <= max_clashes) if max_clashes is not None else True
        sap_ok   = (self.sap_max <= max_sap_score) if (max_sap_score is not None and self.sap_max > 0.0) else True

        reasons: list[str] = []
        if not (self.plddt_mean >= p_thresh):
            reasons.append(f"pLDDT={self.plddt_mean:.1f}<{p_thresh:.1f}")
        if not (self.rmsd < r_thresh):
            rmsd_s = f"{self.rmsd:.2f}" if self.rmsd != float("inf") else "inf"
            reasons.append(f"RMSD={rmsd_s}>={r_thresh:.1f}")
        if not motif_ok and m_thresh is not None:
            reasons.append(f"mRMSD={self.motif_rmsd:.2f}>={m_thresh:.1f}")
        if not cys_ok and max_unpaired_cys is not None:
            reasons.append(f"Cys={self.n_unpaired_cys}>{max_unpaired_cys}")
        if not hydro_ok and max_hydrophobic_sasa_pct is not None:
            reasons.append(f"%Hyd={self.hydrophobic_sasa_pct:.1f}>{max_hydrophobic_sasa_pct:.0f}")
        if not coil_ok and max_coil_pct is not None:
            reasons.append(f"%Coil={self.coil_pct:.1f}>{max_coil_pct:.0f}")
        if not rama_ok and max_ramachandran_outliers_pct is not None:
            reasons.append(f"Rama={self.ramachandran_outliers_pct:.1f}>{max_ramachandran_outliers_pct:.1f}")
        if not hb_ok and min_hbond_density is not None:
            reasons.append(f"HBD={self.hbond_density:.2f}<{min_hbond_density:.2f}")
        if not liab_ok and max_liabilities is not None:
            reasons.append(f"Liab={self.n_liabilities}>{max_liabilities}")
        if not clash_ok and max_clashes is not None:
            reasons.append(f"Clash={self.n_clashes}>{max_clashes}")
        if not sap_ok and max_sap_score is not None:
            reasons.append(f"SAP={self.sap_max:.2f}>{max_sap_score:.2f}")

        self.metadata["fail_reasons"] = "; ".join(reasons) if reasons else "OK"
        self.passed = len(reasons) == 0
        self.compute_composite_score()
        return self.passed

    def get_all_fail_reasons(self) -> str:
        """Retourne toutes les raisons exactes de FAIL (seuils validate + Gate Anti-Illusion)."""
        parts: list[str] = []
        base_r = str(self.metadata.get("fail_reasons", "") or "").strip()
        if base_r and base_r != "OK":
            parts.append(base_r)
        gate_r = str(self.metadata.get("biosensor_gate_reasons", "") or "").strip()
        if gate_r and gate_r != "OK":
            parts.append(gate_r)
        return "; ".join(parts) if parts else ("OK" if self.passed else "FAIL")


def get_root_scaffold_id(obj: Any) -> int:
    """
    Retourne l'identifiant du squelette racine initial (Module 1) d'un ``Scaffold``,
    ``DesignedSequence`` ou ``ValidationResult`` afin d'empêcher l'effondrement sur
    une seule lignée entre Auto-Refine (10x), Switch (20x), Maturation (30x) et Polish (40x).
    """
    scaf = obj
    if isinstance(obj, ValidationResult):
        scaf = obj.sequence.scaffold
    elif isinstance(obj, DesignedSequence):
        scaf = obj.scaffold
    if isinstance(scaf, Scaffold):
        root = scaf.metadata.get("root_scaffold_id")
        if root is not None:
            try:
                return int(root)
            except (TypeError, ValueError):
                pass
        return int(scaf.index)
    return int(getattr(scaf, "index", 0))


def candidate_ranking_key(v: ValidationResult) -> tuple:
    """
    Clé de classement finale unifiée (Protein-Sol Top-3, report.csv, résumé console) :
    ``passed`` d'abord, puis ``composite_score`` (qui intègre Boltz-2 + OpenMM MD),
    puis ``md_stability_score``, ``boltz2_consensus_score``, ``plddt_mean`` et ``-rmsd``.
    """
    return (
        1 if v.passed else 0,
        float(getattr(v, "composite_score", 0.0) or 0.0),
        float(v.md_stability_score) if v.md_stability_score is not None else -1.0,
        float(v.boltz2_consensus_score) if v.boltz2_consensus_score is not None else -1.0,
        float(v.plddt_mean or 0.0),
        -float(v.rmsd) if v.rmsd != float("inf") else -999.0,
    )


def select_diverse_top_k(
    ranked: list[ValidationResult],
    top_k: int,
    *,
    must_include: list[ValidationResult] | None = None,
    include_all_passed: bool = False,
    viable_fn: Any = None,
    max_total: int | None = None,
) -> list[ValidationResult]:
    """
    Sélectionne ``top_k`` candidats en imposant d'abord une **diversité de lignée racine**
    (``root_scaffold_id`` distincts), puis garantit l'inclusion des champions ``must_include``
    (ex. gagnant Switch ON/OFF), complète si moins de ``top_k`` lignées existent, et
    ajoute enfin tous les ``PASS`` (viables si ``viable_fn`` fourni) jusqu'à ``max_total``.
    """
    if not ranked or top_k <= 0:
        return []
    cap = max(top_k, int(max_total)) if max_total is not None else top_k

    selected: list[ValidationResult] = []
    seen_roots: set[int] = set()

    # Passe 1 : un champion par lignée racine distincte jusqu'à top_k
    for cand in ranked:
        rid = get_root_scaffold_id(cand)
        if rid not in seen_roots:
            selected.append(cand)
            seen_roots.add(rid)
            if len(selected) >= top_k:
                break

    # Passe 2 : compléter jusqu'à top_k si moins de top_k lignées distinctes existent
    if len(selected) < top_k:
        for cand in ranked:
            if cand not in selected:
                selected.append(cand)
                if len(selected) >= top_k:
                    break

    # Passe 3 : garantir les gagnants de sous-modules (ex. top Switch ON/OFF)
    if must_include:
        for m in must_include:
            if m in selected:
                continue
            if len(selected) < cap:
                selected.append(m)
            elif len(selected) >= 2 and not selected[-1].passed:
                selected[-1] = m

    # Passe 4 : inclure tous les candidats PASS (viables si demandé) jusqu'à cap
    if include_all_passed:
        for cand in ranked:
            if len(selected) >= cap:
                break
            if cand in selected or not cand.passed:
                continue
            if viable_fn is not None and not viable_fn(cand):
                continue
            selected.append(cand)

    return selected


# ──────────────────────────────────────────────────────────────────────────────
# Gestion des répertoires
# ──────────────────────────────────────────────────────────────────────────────

def ensure_output_dirs(base: Path, run_id: str) -> dict[str, Path]:
    """
    Crée la structure de répertoires de sortie pour un run donné.

    Returns
    -------
    dict[str, Path]
        Mapping nom logique → chemin absolu.
    """
    run_root = base / run_id
    dirs: dict[str, Path] = {
        "root"            : run_root,
        "pdbs"            : run_root / "pdbs",
        "fasta"           : run_root / "fasta",
        "reports"         : run_root / "reports",
        "logs"            : base    / "logs",          # logs partagés
        "inputs_snapshot" : run_root / "inputs",
    }
    for path in dirs.values():
        path.mkdir(parents=True, exist_ok=True)

    log.debug("[IO] Répertoires de sortie créés : %s", run_root)
    return dirs


def copy_inputs_snapshot(
    target : Path,
    ligand : Path,
    config : Path,
    dest   : Path,
) -> None:
    """
    Copie les fichiers d'entrée dans le snapshot du run pour reproductibilité.
    """
    for src in [target, ligand, config]:
        dst = dest / src.name
        shutil.copy2(src, dst)
        log.debug("[IO] Snapshot copié : %s → %s", src.name, dst)


# ──────────────────────────────────────────────────────────────────────────────
# Parsers légers
# ──────────────────────────────────────────────────────────────────────────────

def read_fasta(fasta_path: Path) -> Iterator[tuple[str, str]]:
    """
    Générateur de paires (header, sequence) depuis un fichier FASTA.
    Supporte les séquences multi-lignes.
    """
    header, seqs = "", []
    with fasta_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            if line.startswith(">"):
                if header:
                    yield header, "".join(seqs)
                header, seqs = line[1:], []
            else:
                seqs.append(line)
    if header:
        yield header, "".join(seqs)


def count_pdb_residues(pdb_path: Path) -> int:
    """
    Compte le nombre de résidus uniques (ATOM records) dans un fichier PDB.
    """
    seen: set[tuple[str, int, str]] = set()
    with pdb_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            if line.startswith("ATOM"):
                chain   = line[21]
                res_seq = int(line[22:26].strip())
                ins_code = line[26].strip()
                seen.add((chain, res_seq, ins_code))
    return len(seen)


def write_fasta(sequences: list[DesignedSequence], fasta_path: Path) -> None:
    """Écrit une liste de DesignedSequence dans un seul fichier FASTA."""
    with fasta_path.open("w", encoding="utf-8") as fh:
        for seq in sequences:
            fh.write(seq.to_fasta())
    log.debug("[IO] FASTA écrit : %s (%d séquences)", fasta_path, len(sequences))
