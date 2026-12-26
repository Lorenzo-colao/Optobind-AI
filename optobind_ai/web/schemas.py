"""
optobind_ai.web.schemas
=======================
Single Source of Truth (Pydantic v2) pour tous les paramètres du pipeline OptoBind-AI.
Exposé via ``GET /api/schema`` et aligné 1:1 avec ``frontend/src/schemas/pipelineConfig.ts`` (Zod).
"""

from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


# ──────────────────────────────────────────────────────────────────────────────
# Validation partagée des contigs RFdiffusion / BoltzGen
# ──────────────────────────────────────────────────────────────────────────────

_CONTIG_RANGE_RE = re.compile(r"^(\d+)(?:-(\d+))?$")
_CONTIG_CHAIN_RE = re.compile(r"^([A-Za-z])(\d+)(?:-(\d+))?$")


def validate_contig_string(
    contigs: str,
    min_length: int | None = None,
    max_length: int | None = None,
) -> tuple[int, int] | None:
    """
    Valide la syntaxe d'une chaîne de contigs (``"auto"`` ou ex. ``"38-48,A1-12,70-90"``).
    Retourne ``(total_min, total_max)`` pour une chaîne explicite, ou ``None`` pour ``"auto"``.
    Lève ``ValueError`` avec un message explicite en cas d'erreur.
    """
    raw = str(contigs or "").strip()
    if not raw or raw.lower() == "auto":
        return None

    # Autorise plusieurs chaînes séparées par '/'
    chains = [c.strip() for c in raw.split("/") if c.strip()]
    if not chains:
        raise ValueError("Chaîne de contigs vide. Utilisez 'auto' ou des segments tels que '38-48,A1-12,70-90'.")

    total_min = 0
    total_max = 0
    seen_chain_ranges: list[tuple[str, int, int]] = []

    for chain_str in chains:
        tokens = [t.strip() for t in chain_str.split(",") if t.strip()]
        if not tokens:
            raise ValueError(f"Segment de chaîne vide dans le contig '{raw}'.")
        for tok in tokens:
            m_var = _CONTIG_RANGE_RE.match(tok)
            if m_var:
                lo = int(m_var.group(1))
                hi = int(m_var.group(2)) if m_var.group(2) is not None else lo
                if lo <= 0 or hi <= 0:
                    raise ValueError(f"Segment variable '{tok}' invalide : les longueurs doivent être >= 1 AA.")
                if lo > hi:
                    raise ValueError(f"Bornes inversées dans le segment '{tok}' ({lo} > {hi}).")
                total_min += lo
                total_max += hi
                continue

            m_ch = _CONTIG_CHAIN_RE.match(tok)
            if m_ch:
                chain_id = m_ch.group(1).upper()
                start = int(m_ch.group(2))
                end = int(m_ch.group(3)) if m_ch.group(3) is not None else start
                if start <= 0 or end <= 0:
                    raise ValueError(f"Résidu hors plage dans '{tok}' : numérotation PDB >= 1.")
                if start > end:
                    raise ValueError(f"Plage de résidus inversée dans '{tok}' ({start} > {end}).")
                for prev_ch, p_s, p_e in seen_chain_ranges:
                    if prev_ch == chain_id and not (end < p_s or start > p_e):
                        raise ValueError(
                            f"Chevauchement détecté sur la chaîne {chain_id} entre {prev_ch}{p_s}-{p_e} et {tok}."
                        )
                seen_chain_ranges.append((chain_id, start, end))
                length = end - start + 1
                total_min += length
                total_max += length
                continue

            raise ValueError(
                f"Jeton de contig invalide '{tok}'. Attendu : 'lo-hi' (ex: 30-50) ou 'A1-12' (résidus verrouillés)."
            )

    if min_length is not None and max_length is not None:
        if total_max < min_length or total_min > max_length:
            raise ValueError(
                f"Longueur totale du contig [{total_min}–{total_max} AA] incompatible avec "
                f"l'intervalle cible [{min_length}–{max_length} AA]."
            )

    return total_min, total_max


# ──────────────────────────────────────────────────────────────────────────────
# Sous-modèles Pydantic v2 (alignés 1:1 avec DEFAULT_CONFIG & modules Python)
# ──────────────────────────────────────────────────────────────────────────────

class _BaseCfg(BaseModel):
    model_config = ConfigDict(extra="allow", validate_assignment=True)


class InputsConfig(_BaseCfg):
    target: str = Field(
        default="inputs/targets/zn2+_1a1l_auto.pdb",
        description="Chemin relatif du fichier PDB cible (site métallique, poche ligand ou domaine).",
        json_schema_extra={"stage": "boltzgen", "group": "Entrées", "advanced": False},
    )
    ligand: str = Field(
        default="inputs/ligands/DFHBI-1T.sdf",
        description="Chemin relatif du fichier SDF/MOL du fluorophore ou ligand rapporteur.",
        json_schema_extra={"stage": "boltzgen", "group": "Entrées", "advanced": False},
    )


class DesignConfig(_BaseCfg):
    n_variants: int = Field(
        default=5, ge=1, le=50,
        description="Nombre de squelettes 3D retenus après génération & filtrage de poche (1–50).",
        json_schema_extra={"stage": "boltzgen", "group": "Design", "unit": "scaf", "advanced": False},
    )
    min_length: int = Field(
        default=120, ge=30, le=499,
        description="Longueur minimale du squelette généré en acides aminés (30–499 AA).",
        json_schema_extra={"stage": "boltzgen", "group": "Design", "unit": "AA", "advanced": False},
    )
    max_length: int = Field(
        default=150, ge=31, le=500,
        description="Longueur maximale du squelette généré en acides aminés (31–500 AA).",
        json_schema_extra={"stage": "boltzgen", "group": "Design", "unit": "AA", "advanced": False},
    )
    pH: float = Field(
        default=7.4, ge=4.0, le=10.0,
        description="pH physiologique cible (impacte protonation des His, charges nettes et OpenMM).",
        json_schema_extra={"stage": "boltzgen", "group": "Design", "unit": "pH", "advanced": False},
    )

    @model_validator(mode="after")
    def _check_lengths(self) -> "DesignConfig":
        if self.min_length >= self.max_length:
            raise ValueError(
                f"min_length ({self.min_length}) doit être strictement inférieur à max_length ({self.max_length})."
            )
        return self


class RFDiffusionConfig(_BaseCfg):
    backend: Literal["boltzgen", "auto", "rfdiffusion", "bindcraft"] = Field(
        default="boltzgen",
        description="Moteur de génération 3D tout-atome (BoltzGen par défaut, secours RFdiffusion).",
        json_schema_extra={"stage": "boltzgen", "group": "Générateur 3D", "advanced": False},
    )
    fallback_to_rfdiffusion: bool = Field(
        default=True,
        description="Repli automatique sur RFdiffusion si BoltzGen/BindCraft est indisponible.",
        json_schema_extra={"stage": "boltzgen", "group": "Générateur 3D", "advanced": True},
    )
    boltzgen_steps: list[str] = Field(
        default_factory=lambda: ["design", "inverse_folding"],
        description="Étapes internes exécutées par BoltzGen (design, inverse_folding).",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "advanced": True},
    )
    boltzgen_3d_motif: bool = Field(
        default=True,
        description="Verrouillage 3D natif des atomes du motif catalytique/de coordination.",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "advanced": False},
    )
    boltzgen_lock_fluorophore: bool = Field(
        default=True,
        description="Verrouille le fluorophore en 3D face au site cible pour créer une paroi partagée.",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "advanced": False},
    )
    boltzgen_allosteric_distance: float = Field(
        default=6.8, ge=4.0, le=18.0,
        description="Distance cible centroïde cible↔fluorophore (Å) pour le couplage allostérique.",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "unit": "Å", "advanced": False},
    )
    boltzgen_oversample_factor: float = Field(
        default=2.0, ge=1.0, le=12.0,
        description="Facteur de sur-échantillonnage avant filtrage CPU des cavités enfouies.",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "unit": "×", "advanced": False},
    )
    boltzgen_max_designs: int = Field(
        default=96, ge=1, le=500,
        description="Plafond absolu de designs diffusés par BoltzGen avant sélection Top-N.",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "unit": "designs", "advanced": True},
    )
    boltzgen_max_r_over_rg: float = Field(
        default=0.88, ge=0.3, le=2.0,
        description="Borne dure d'enfouissement radial r/Rg du ligand dans la protéine.",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "advanced": True},
    )
    boltzgen_min_solid_angle_pct: float = Field(
        default=82.0, ge=0.0, le=100.0,
        description="Angle solide minimal (%) autour du fluorophore dès le Module 1 (anti-gouttière).",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "unit": "%", "advanced": True},
    )
    boltzgen_min_metal_coord: int = Field(
        default=4, ge=0, le=8,
        description="Nombre minimal de liaisons de coordination métal requises dès le Module 1.",
        json_schema_extra={"stage": "boltzgen", "group": "BoltzGen", "unit": "liaisons", "advanced": True},
    )
    boltzgen_workers: int = Field(
        default=0, ge=0, le=16,
        description="Workers BoltzGen parallèles (0 = auto-scaling VRAM T4/L4/A100/H100).",
        json_schema_extra={"stage": "boltzgen", "group": "Matériel", "advanced": True},
    )
    boltzgen_diffusion_batch_size: int = Field(
        default=0, ge=0, le=16,
        description="Taille de batch diffusion BoltzGen (0 = auto-scaling VRAM & longueur AA).",
        json_schema_extra={"stage": "boltzgen", "group": "Matériel", "advanced": True},
    )
    model_weights: str = Field(
        default="weights/RFDiffusionAA_paper_weights.pt",
        description="Chemin du checkpoint RFdiffusion All-Atom.",
        json_schema_extra={"stage": "boltzgen", "group": "Checkpoints", "advanced": True},
    )
    num_steps: int = Field(
        default=50, ge=10, le=400,
        description="Pas de diffusion (25 rapide, 50–100 équilibré, 200 production).",
        json_schema_extra={"stage": "boltzgen", "group": "Générateur 3D", "unit": "steps", "advanced": False},
    )
    noise_scale_ca: float = Field(
        default=1.0, ge=0.0, le=2.0,
        description="Échelle de bruit Cα RFdiffusion (1.0 standard, 0.5 plus conservateur).",
        json_schema_extra={"stage": "boltzgen", "group": "RFdiffusion", "advanced": True},
    )
    noise_scale_frame: float = Field(
        default=1.0, ge=0.0, le=2.0,
        description="Échelle de bruit rotationnel des frames résidus RFdiffusion.",
        json_schema_extra={"stage": "boltzgen", "group": "RFdiffusion", "advanced": True},
    )
    contigs: str = Field(
        default="auto",
        description="Spécification des contigs ('auto' ou ex. '38-48,A1-12,70-90').",
        json_schema_extra={"stage": "boltzgen", "group": "Contigs", "advanced": False},
    )
    hotspot_residues: list[str] = Field(
        default_factory=list,
        description="Résidus chauds (ex. ['A12', 'A34']) forçant l'interface cible.",
        json_schema_extra={"stage": "boltzgen", "group": "Contigs", "advanced": True},
    )
    auto_hotspots: bool = Field(
        default=True,
        description="Détection automatique des hotspots si la liste est vide.",
        json_schema_extra={"stage": "boltzgen", "group": "Contigs", "advanced": True},
    )
    bindcraft_chains: str = Field(
        default="A",
        description="Chaîne(s) cible(s) pour le backend BindCraft.",
        json_schema_extra={"stage": "boltzgen", "group": "BindCraft", "advanced": True},
    )
    num_workers: int = Field(
        default=0, ge=0, le=16,
        description="Workers RFdiffusion parallèles (0 = auto-scaling VRAM).",
        json_schema_extra={"stage": "boltzgen", "group": "Matériel", "advanced": True},
    )
    use_cuda: bool = Field(
        default=True,
        description="Active l'accélération GPU CUDA.",
        json_schema_extra={"stage": "boltzgen", "group": "Matériel", "advanced": True},
    )
    seed: int = Field(
        default=42, ge=0, le=2_147_483_647,
        description="Graine aléatoire pour reproductibilité de la génération 3D.",
        json_schema_extra={"stage": "boltzgen", "group": "Reproductibilité", "advanced": False},
    )

    @field_validator("contigs")
    @classmethod
    def _validate_contigs_syntax(cls, v: str) -> str:
        validate_contig_string(v)
        return v.strip() or "auto"


class ProteinMPNNConfig(_BaseCfg):
    model: Literal["auto", "ligandmpnn", "proteinmpnn"] = Field(
        default="auto",
        description="Modèle d'inverse folding (Auto bascule sur LigandMPNN dès qu'un ligand/métal est présent).",
        json_schema_extra={"stage": "ligandmpnn", "group": "Modèle", "advanced": False},
    )
    model_weights: str = Field(
        default="weights/ProteinMPNN_v_48_020.pt",
        description="Checkpoint ProteinMPNN standard.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Checkpoints", "advanced": True},
    )
    ligandmpnn_weights: str = Field(
        default="weights/ligandmpnn_v_32_010_25.pt",
        description="Checkpoint LigandMPNN sensible aux atomes ligands et ions.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Checkpoints", "advanced": True},
    )
    solublempnn_weights: str = Field(
        default="weights/solublempnn_v_48_020.pt",
        description="Checkpoint SolubleMPNN pour polissage hydrophile de surface.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Checkpoints", "advanced": True},
    )
    sampling_temp: float = Field(
        default=0.1, ge=0.01, le=1.5,
        description="Température d'échantillonnage (0.1 conservateur → 0.5 diversité élevée).",
        json_schema_extra={"stage": "ligandmpnn", "group": "Échantillonnage", "advanced": False},
    )
    num_seq_per_target: int = Field(
        default=8, ge=1, le=128,
        description="Nombre de séquences générées par squelette 3D.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Échantillonnage", "unit": "seq", "advanced": False},
    )
    backbone_noise: float = Field(
        default=0.0, ge=0.0, le=1.0,
        description="Bruit gaussien appliqué aux coordonnées squelette (Å).",
        json_schema_extra={"stage": "ligandmpnn", "group": "Échantillonnage", "unit": "Å", "advanced": True},
    )
    use_cuda: bool = Field(
        default=True,
        description="Exécute l'inverse folding sur GPU CUDA.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Matériel", "advanced": True},
    )
    seed: int = Field(
        default=42, ge=0, le=2_147_483_647,
        description="Graine aléatoire pour reproductibilité MPNN.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Reproductibilité", "advanced": True},
    )
    fix_motif: bool = Field(
        default=True,
        description="Verrouille les résidus du motif fonctionnel contre toute mutation.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Contraintes", "advanced": False},
    )
    ligand_cutoff: float = Field(
        default=8.0, ge=3.0, le=15.0,
        description="Rayon (Å) pour le calcul du score ligand_confidence.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Contraintes", "unit": "Å", "advanced": True},
    )
    omit_aa: str = Field(
        default="C",
        description="Acides aminés interdits hors motif verrouillé (ex. 'C' pour éviter les Cys orphelines).",
        json_schema_extra={"stage": "ligandmpnn", "group": "Contraintes", "advanced": False},
    )
    use_side_chain_context: bool = Field(
        default=False,
        description="Conditionne LigandMPNN sur le contexte atomique des chaînes latérales figées.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Contraintes", "advanced": True},
    )
    pack_side_chains: bool = Field(
        default=False,
        description="Active le packing de chaînes latérales LigandMPNN.",
        json_schema_extra={"stage": "ligandmpnn", "group": "Contraintes", "advanced": True},
    )

    @field_validator("omit_aa")
    @classmethod
    def _validate_omit_aa(cls, v: str) -> str:
        clean = str(v or "").upper().replace(" ", "").replace(",", "")
        valid = set("ACDEFGHIKLMNPQRSTVWY")
        bad = [ch for ch in clean if ch not in valid]
        if bad:
            raise ValueError(f"Code(s) d'acide aminé invalide(s) dans omit_aa : {''.join(bad)}")
        return "".join(dict.fromkeys(clean))


class PreFilterConfig(_BaseCfg):
    enabled: bool = Field(
        default=True,
        description="Active le pré-filtrage CPU analytique avant Chai-1 GPU.",
        json_schema_extra={"stage": "prefilter", "group": "Smart Pre-Filter", "advanced": False},
    )
    max_liabilities: int = Field(
        default=1, ge=0, le=10,
        description="Nombre maximal de motifs chimiques forts tolérés (NG, DG, DP, poly>=5).",
        json_schema_extra={"stage": "prefilter", "group": "Stabilité", "advanced": False},
    )
    check_n_glyco: bool = Field(
        default=False,
        description="Détecte les sites de N-glycosylation N-X-S/T (pour protéines sécrétées eucaryotes).",
        json_schema_extra={"stage": "prefilter", "group": "Stabilité", "advanced": True},
    )
    filter_cysteines: bool = Field(
        default=True,
        description="Filtre les séquences à parité de cystéines incompatible.",
        json_schema_extra={"stage": "prefilter", "group": "Stabilité", "advanced": True},
    )
    min_net_charge: float = Field(
        default=0.8, ge=0.0, le=20.0,
        description="Charge nette absolue minimale à pH cible (anti-agrégation).",
        json_schema_extra={"stage": "prefilter", "group": "Solubilité", "advanced": True},
    )
    avoid_neutral_pi: bool = Field(
        default=True,
        description="Rejette les séquences avec un pI proche du pH neutre (7.1–7.7).",
        json_schema_extra={"stage": "prefilter", "group": "Solubilité", "advanced": True},
    )
    max_mpnn_score: float = Field(
        default=1.40, ge=0.1, le=5.0,
        description="Score NLL effectif maximal toléré pour passer en inférence 3D.",
        json_schema_extra={"stage": "prefilter", "group": "Sélection", "advanced": True},
    )
    top_k_per_scaffold: int = Field(
        default=2, ge=0, le=32,
        description="Quota max de séquences d'élite qualifiées par squelette (0 = illimité).",
        json_schema_extra={"stage": "prefilter", "group": "Sélection", "advanced": False},
    )
    filter_native: bool = Field(
        default=True,
        description="Exclut automatiquement seq_00 (séquence native non optimisée).",
        json_schema_extra={"stage": "prefilter", "group": "Sélection", "advanced": True},
    )


class AlphaFoldConfig(_BaseCfg):
    backend: Literal["chai-1", "esmfold", "alphafold3"] = Field(
        default="chai-1",
        description="Moteur de prédiction structurale (Chai-1 open-source Apache 2.0 par défaut).",
        json_schema_extra={"stage": "chai_hq", "group": "Modèle", "advanced": False},
    )
    model_dir: str = Field(
        default="weights/chai-1/",
        description="Répertoire local des poids du modèle de repliement.",
        json_schema_extra={"stage": "chai_hq", "group": "Checkpoints", "advanced": True},
    )
    num_trunk_recycles: int = Field(
        default=1, ge=1, le=10,
        description="Nombre de recycles PairFormer / Trunk.",
        json_schema_extra={"stage": "chai_hq", "group": "Inférence HQ", "advanced": False},
    )
    num_diffn_samples: int = Field(
        default=3, ge=1, le=10,
        description="Nombre de structures diffusées par séquence en passe Haute Précision.",
        json_schema_extra={"stage": "chai_hq", "group": "Inférence HQ", "advanced": False},
    )
    num_diffn_timesteps: int = Field(
        default=200, ge=25, le=400,
        description="Pas de diffusion en passe Haute Précision.",
        json_schema_extra={"stage": "chai_hq", "group": "Inférence HQ", "unit": "steps", "advanced": True},
    )
    express_funnel: bool = Field(
        default=True,
        description="Active l'entonnoir 2 vitesses : Passe 1 Express → Top-K Haute Précision.",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "advanced": False},
    )
    express_top_k: int = Field(
        default=8, ge=2, le=64,
        description="Nombre de survivants Express promus en Haute Précision.",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "advanced": False},
    )
    express_diffn_samples: int = Field(
        default=1, ge=1, le=5,
        description="Échantillons diffusés en Passe 1 Express.",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "advanced": True},
    )
    express_diffn_timesteps: int = Field(
        default=60, ge=20, le=200,
        description="Pas de diffusion en Passe 1 Express (~4× plus rapide).",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "unit": "steps", "advanced": True},
    )
    express_min_plddt: float = Field(
        default=75.0, ge=30.0, le=99.0,
        description="Plancher pLDDT minimal en Express pour être éligible à la passe HQ.",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "advanced": True},
    )
    express_max_rmsd: float = Field(
        default=5.0, ge=1.0, le=30.0,
        description="Plafond RMSD Cα en Express pour éviter de promouvoir des squelettes effondrés.",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "unit": "Å", "advanced": True},
    )
    use_esm_embeddings: bool = Field(
        default=True,
        description="Active les embeddings de langage protéique ESM-2 dans Chai-1.",
        json_schema_extra={"stage": "chai_hq", "group": "Inférence HQ", "advanced": False},
    )
    filter_native: bool = Field(
        default=True,
        description="Ignore seq_00 durant la validation 3D.",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "advanced": True},
    )
    top_k_per_scaffold: int = Field(
        default=0, ge=0, le=32,
        description="Limite secondaire par squelette (0 = désactivée).",
        json_schema_extra={"stage": "chai_express", "group": "Entonnoir Express", "advanced": True},
    )
    use_cuda: bool = Field(
        default=True,
        description="Exécute Chai-1 sur GPU CUDA.",
        json_schema_extra={"stage": "chai_hq", "group": "Matériel", "advanced": True},
    )


class ValidationConfig(_BaseCfg):
    rmsd_threshold: float = Field(
        default=2.0, gt=0.1, le=10.0,
        description="Seuil maximal RMSD Cα global (squelette généré ↔ prédiction).",
        json_schema_extra={"stage": "chai_hq", "group": "Seuils structuraux", "unit": "Å", "advanced": False},
    )
    motif_rmsd_threshold: float = Field(
        default=1.5, gt=0.1, le=8.0,
        description="Seuil maximal RMSD Cα sur les résidus du motif fonctionnel verrouillé.",
        json_schema_extra={"stage": "chai_hq", "group": "Seuils structuraux", "unit": "Å", "advanced": False},
    )
    plddt_threshold: float = Field(
        default=85.0, gt=0.0, le=100.0,
        description="Seuil minimal pLDDT moyen requis pour le statut PASS.",
        json_schema_extra={"stage": "chai_hq", "group": "Seuils structuraux", "advanced": False},
    )
    clash_vdw_cutoff: float = Field(
        default=0.6, ge=0.3, le=0.95,
        description="Fraction de somme des rayons VdW définissant un clash stérique.",
        json_schema_extra={"stage": "chai_hq", "group": "Qualité stéréochimique", "advanced": True},
    )
    max_clashes: int = Field(
        default=1, ge=0, le=20,
        description="Nombre maximal de clashs stériques tolérés (1 avant relaxation, 0 strict).",
        json_schema_extra={"stage": "chai_hq", "group": "Qualité stéréochimique", "advanced": False},
    )
    max_unpaired_cys: int = Field(
        default=0, ge=0, le=10,
        description="Tolérance de cystéines orphelines (0 recommandé).",
        json_schema_extra={"stage": "chai_hq", "group": "Qualité stéréochimique", "advanced": True},
    )
    max_hydrophobic_sasa_pct: float = Field(
        default=35.0, ge=5.0, le=80.0,
        description="Part maximale de surface SASA hydrophobe (V, L, I, F, W, M).",
        json_schema_extra={"stage": "chai_hq", "group": "Solubilité & Structure", "unit": "%", "advanced": True},
    )
    max_sap_score: float = Field(
        default=0.70, ge=0.1, le=2.0,
        description="Score 3D SAP maximal (Spatial Aggregation Propensity).",
        json_schema_extra={"stage": "chai_hq", "group": "Solubilité & Structure", "advanced": True},
    )
    max_coil_pct: float = Field(
        default=45.0, ge=5.0, le=95.0,
        description="Fraction maximale de régions en boucle/désordonnées (anti-molten globule).",
        json_schema_extra={"stage": "chai_hq", "group": "Solubilité & Structure", "unit": "%", "advanced": True},
    )
    max_ramachandran_outliers_pct: float = Field(
        default=2.0, ge=0.0, le=20.0,
        description="Pourcentage maximal d'angles dièdres hors zones Ramachandran.",
        json_schema_extra={"stage": "chai_hq", "group": "Qualité stéréochimique", "unit": "%", "advanced": True},
    )
    min_hbond_density: float = Field(
        default=0.15, ge=0.0, le=3.0,
        description="Densité minimale de liaisons H à l'interface (par 100 Å² de ΔSASA).",
        json_schema_extra={"stage": "chai_hq", "group": "Interface", "advanced": True},
    )
    max_liabilities: int = Field(
        default=1, ge=0, le=10,
        description="Nombre maximal de vulnérabilités chimiques tolérées pour PASS.",
        json_schema_extra={"stage": "chai_hq", "group": "Qualité stéréochimique", "advanced": False},
    )
    min_metal_coord: int = Field(
        default=2, ge=0, le=8,
        description="Nombre minimal de liaisons de coordination métal en validation.",
        json_schema_extra={"stage": "chai_hq", "group": "Gates Biosenseur", "advanced": True},
    )
    max_target_reporter_dist_a: float = Field(
        default=10.5, ge=3.0, le=25.0,
        description="Distance max cible↔fluorophore (Å) garantissant le couplage allostérique.",
        json_schema_extra={"stage": "chai_hq", "group": "Gates Biosenseur", "unit": "Å", "advanced": False},
    )
    min_holo_photophysics: float = Field(
        default=35.0, ge=0.0, le=100.0,
        description="Score photophysique Holo minimal (0–100, planarité + étau stérique).",
        json_schema_extra={"stage": "chai_hq", "group": "Gates Biosenseur", "advanced": False},
    )
    min_ligand_burial_pct: float = Field(
        default=85.0, ge=0.0, le=100.0,
        description="Enfouissement SASA Holo minimal du fluorophore (%, bloque les poches de surface).",
        json_schema_extra={"stage": "chai_hq", "group": "Gates Biosenseur", "unit": "%", "advanced": False},
    )
    min_allosteric_switch_for_pass: float = Field(
        default=20.0, ge=0.0, le=100.0,
        description="Score Switch ON/OFF minimal (0–100) pour conserver PASS.",
        json_schema_extra={"stage": "allostery", "group": "Gates Biosenseur", "advanced": False},
    )
    min_delta_photophysics_for_pass: float = Field(
        default=-5.0, ge=-100.0, le=100.0,
        description="Contraste ΔPhoto (Holo − Apo) minimal autorisé.",
        json_schema_extra={"stage": "allostery", "group": "Gates Biosenseur", "advanced": True},
    )
    biosensor_integrity_gate: bool = Field(
        default=True,
        description="Active les gates finaux Anti-Illusion et Post-MD.",
        json_schema_extra={"stage": "md_reporting", "group": "Gates Finaux", "advanced": True},
    )
    require_boltz2_for_pass: bool = Field(
        default=True,
        description="Exige une validation Boltz-2 effective dès que Boltz-2 tourne dans le run.",
        json_schema_extra={"stage": "boltz2", "group": "Gates Boltz-2", "advanced": True},
    )
    require_allostery_for_pass: bool = Field(
        default=True,
        description="Exige une validation ON/OFF effective en mode biosenseur.",
        json_schema_extra={"stage": "allostery", "group": "Gates Biosenseur", "advanced": True},
    )
    max_boltz2_metal_shift_a: float = Field(
        default=3.0, ge=0.5, le=15.0,
        description="Décalage maximal ion métallique entre Chai-1 et Boltz-2 (Å).",
        json_schema_extra={"stage": "boltz2", "group": "Gates Boltz-2", "unit": "Å", "advanced": True},
    )
    max_boltz2_ligand_shift_a: float = Field(
        default=4.0, ge=0.5, le=20.0,
        description="Décalage maximal centroïde ligand entre Chai-1 et Boltz-2 (Å).",
        json_schema_extra={"stage": "boltz2", "group": "Gates Boltz-2", "unit": "Å", "advanced": True},
    )
    min_boltz2_bind_prob: float = Field(
        default=0.45, ge=0.0, le=1.0,
        description="Probabilité de liaison binaire Boltz-2 minimale (hors zone grise MD).",
        json_schema_extra={"stage": "boltz2", "group": "Gates Boltz-2", "advanced": False},
    )
    max_md_holo_lig_rmsd_a: float = Field(
        default=4.0, ge=0.5, le=15.0,
        description="RMSD ligand maximal en OpenMM MD Holo 310 K (Å).",
        json_schema_extra={"stage": "md_reporting", "group": "Gates Post-MD", "unit": "Å", "advanced": True},
    )
    max_md_holo_prot_rmsd_a: float = Field(
        default=3.5, ge=0.5, le=12.0,
        description="RMSD protéine Cα maximal en OpenMM MD Holo 310 K (Å).",
        json_schema_extra={"stage": "md_reporting", "group": "Gates Post-MD", "unit": "Å", "advanced": True},
    )
    min_md_stability_score_for_pass: float = Field(
        default=35.0, ge=0.0, le=100.0,
        description="Score de stabilité Wet-Lab Readiness MD minimal (0–100).",
        json_schema_extra={"stage": "md_reporting", "group": "Gates Post-MD", "advanced": True},
    )
    min_md_holo_photophysics: float = Field(
        default=30.0, ge=0.0, le=100.0,
        description="Score photophysique dynamique moyen minimal en MD Holo.",
        json_schema_extra={"stage": "md_reporting", "group": "Gates Post-MD", "advanced": True},
    )
    unconstrained_verify_top_k: int = Field(
        default=3, ge=0, le=10,
        description="Nombre de finalistes re-repliés sans aucune contrainte métal (0 = désactivé).",
        json_schema_extra={"stage": "md_reporting", "group": "Gates Finaux", "advanced": True},
    )
    top_solubility_api: int = Field(
        default=3, ge=0, le=10,
        description="Nombre de candidats annotés via l'API externe Protein-Sol (0 sous NDA).",
        json_schema_extra={"stage": "md_reporting", "group": "Solubilité Externe", "advanced": True},
    )


class RefinementConfig(_BaseCfg):
    enabled: bool = Field(default=True, description="Active la boucle Auto-Refine et les sous-modules d'affinement.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": False})
    cycles: int = Field(default=1, ge=1, le=5, description="Nombre de cycles LigandMPNN → Chai-1.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": False})
    top_k: int = Field(default=3, ge=1, le=10, description="Top-K champions quasi-PASS affinés par cycle.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    target_min_pass: int = Field(default=2, ge=1, le=20, description="Seuil de PASS en dessous duquel Auto-Refine / Maturation s'exécute.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    always_run: bool = Field(default=False, description="Force l'exécution d'Auto-Refine même si target_min_pass est atteint.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    min_parent_plddt: float = Field(default=60.0, ge=30.0, le=99.0, description="pLDDT minimal d'un parent éligible à l'affinement.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    lock_plddt_threshold: float = Field(default=85.0, ge=50.0, le=99.0, description="Verrouille les résidus propres ayant pLDDT >= seuil.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    min_redesign_frac: float = Field(default=0.20, ge=0.05, le=0.90, description="Fraction minimale de résidus non-motif ré-échantillonnés.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    max_redesign_frac: float = Field(default=0.55, ge=0.10, le=1.0, description="Fraction maximale de résidus non-motif ré-échantillonnés.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    sampling_temp: float = Field(default=0.06, ge=0.01, le=1.0, description="Température LigandMPNN basse pour consolidation fine.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    num_seq_per_parent: int = Field(default=8, ge=2, le=64, description="Séquences générées par parent affiné.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    top_k_per_scaffold: int = Field(default=2, ge=1, le=16, description="Séquences affinées envoyées à Chai-1 par parent.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    unlock_weak_pocket: bool = Field(default=True, description="Libère la coquille fluorophore (≤ 6 Å) si Photo < 65 ou Burial < 75%.", json_schema_extra={"stage": "auto_refine", "group": "Auto-Refine", "advanced": True})
    photophysics_pocket_bias: bool = Field(default=True, description="Active le biais géométrique étau π–π + pont H phénolate.", json_schema_extra={"stage": "auto_refine", "group": "Biais Poche", "advanced": True})
    multistate_switch: bool = Field(default=True, description="Active le design multi-états ON/OFF (Holo/Apo).", json_schema_extra={"stage": "switch_design", "group": "Multi-State Switch", "advanced": False})
    target_min_switch: float = Field(default=35.0, ge=0.0, le=100.0, description="Seuil Switch ON/OFF avant déclenchement du design négatif.", json_schema_extra={"stage": "switch_design", "group": "Multi-State Switch", "advanced": False})
    switch_top_k: int = Field(default=2, ge=1, le=8, description="Nombre de champions ré-optimisés pour le contraste ON/OFF.", json_schema_extra={"stage": "switch_design", "group": "Multi-State Switch", "advanced": True})
    switch_sampling_temp: float = Field(default=0.08, ge=0.01, le=1.0, description="Température LigandMPNN pour le pont allostérique ON/OFF.", json_schema_extra={"stage": "switch_design", "group": "Multi-State Switch", "advanced": True})
    switch_top_k_per_scaffold: int = Field(default=2, ge=1, le=16, description="Séquences ON/OFF re-validées (Holo + Apo).", json_schema_extra={"stage": "switch_design", "group": "Multi-State Switch", "advanced": True})
    differential_negative_design: bool = Field(default=True, description="Biais logits différentiel Holo − α·Apo − β·OffTarget.", json_schema_extra={"stage": "switch_design", "group": "Design Négatif", "advanced": True})
    negative_design_alpha_apo: float = Field(default=0.50, ge=0.0, le=2.0, description="Poids α de contre-sélection sur l'état Apo (OFF).", json_schema_extra={"stage": "switch_design", "group": "Design Négatif", "advanced": True})
    negative_design_beta_offtarget: float = Field(default=0.30, ge=0.0, le=2.0, description="Poids β de contre-sélection sur le compétiteur (ex. Mg²⁺).", json_schema_extra={"stage": "switch_design", "group": "Design Négatif", "advanced": True})
    boltz2_maturation: bool = Field(default=True, description="Active la maturation locale de poche guidée par Boltz-2 (Module 3quater).", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": False})
    maturation_cycles: int = Field(default=1, ge=1, le=5, description="Nombre de cycles successifs de maturation poche.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": False})
    maturation_top_k: int = Field(default=2, ge=1, le=6, description="Champions consensus maturés par cycle.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": True})
    maturation_sampling_temp: float = Field(default=0.35, ge=0.05, le=1.2, description="Température LigandMPNN en maturation (évite les doublons locaux).", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": False})
    maturation_num_seq_per_parent: int = Field(default=16, ge=4, le=128, description="Mutants générés par parent avant déduplication CPU.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": True})
    maturation_batch_per_parent: int = Field(default=10, ge=2, le=64, description="Mutants uniques criblés en batch Boltz-2 par parent.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": True})
    maturation_promote_top_k: int = Field(default=3, ge=1, le=10, description="Meilleurs mutants promus en validation complète Chai-1 + Allostérie.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": True})
    maturation_photo_bias_strength: float = Field(default=0.90, ge=0.0, le=3.0, description="Intensité du biais photophysique en maturation locale.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": True})
    maturation_target_bind_prob: float = Field(default=0.55, ge=0.0, le=1.0, description="Seuil P(bind) déjà atteint permettant l'arrêt précoce de 3quater.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": True})
    maturation_target_photo: float = Field(default=50.0, ge=0.0, le=100.0, description="Seuil photophysique Holo permettant l'arrêt précoce de 3quater.", json_schema_extra={"stage": "maturation", "group": "Maturation Boltz-2", "advanced": True})
    surface_soluble_polish: bool = Field(default=True, description="Polissage ciblé SolubleMPNN des patchs hydrophobes SAP >= seuil.", json_schema_extra={"stage": "auto_refine", "group": "SolubleMPNN", "advanced": True})
    surface_polish_sap_threshold: float = Field(default=0.45, ge=0.1, le=1.5, description="Seuil SAP déclenchant le polissage de surface SolubleMPNN.", json_schema_extra={"stage": "auto_refine", "group": "SolubleMPNN", "advanced": True})


class AllosteryConfig(_BaseCfg):
    enabled: bool = Field(default=True, description="Active la validation différentielle Holo/Apo & sélectivité.", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "advanced": False})
    top_k: int = Field(default=3, ge=1, le=20, description="Nombre minimal de meilleurs candidats évalués en état Apo/Compétiteur.", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "advanced": False})
    include_all_passed: bool = Field(default=True, description="Inclut automatiquement tous les PASS géométriquement couplés.", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "advanced": True})
    max_passed_eval: int = Field(default=8, ge=1, le=32, description="Plafond GPU maximal de candidats évalués en Allostérie.", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "advanced": True})
    check_apo: bool = Field(default=True, description="Replie l'état OFF sans la cible pour mesurer ΔBurial et ΔPhoto.", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "advanced": False})
    check_competitor: bool = Field(default=True, description="Contre-sélection sur un compétiteur physiologique (ex. Mg²⁺).", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "advanced": False})
    competitor: str = Field(default="auto", description="'auto', symbole métal (MG/CA/ZN), SMILES ou chemin .sdf.", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "advanced": False})
    num_diffn_timesteps: int = Field(default=200, ge=50, le=400, description="Pas de diffusion (200 = symétrique avec Holo).", json_schema_extra={"stage": "allostery", "group": "Allostérie 3bis", "unit": "steps", "advanced": True})


class Boltz2Config(_BaseCfg):
    enabled: bool = Field(default=True, description="Active la validation orthogonale et l'affinité ΔG/Kd Boltz-2.", json_schema_extra={"stage": "boltz2", "group": "Boltz-2 3ter", "advanced": False})
    check_apo: bool = Field(default=True, description="Évalue aussi l'état OFF (Apo) en Boltz-2 pour mesurer ΔΔG et Kd(Apo)/Kd(Holo).", json_schema_extra={"stage": "boltz2", "group": "Boltz-2 3ter", "advanced": False})
    top_k: int = Field(default=5, ge=1, le=30, description="Top-K minimal évalué par Boltz-2.", json_schema_extra={"stage": "boltz2", "group": "Boltz-2 3ter", "advanced": False})
    include_all_passed: bool = Field(default=True, description="Inclut automatiquement tous les candidats PASS couplés.", json_schema_extra={"stage": "boltz2", "group": "Boltz-2 3ter", "advanced": True})
    max_passed_eval: int = Field(default=12, ge=1, le=40, description="Plafond GPU maximal de candidats évalués par Boltz-2.", json_schema_extra={"stage": "boltz2", "group": "Boltz-2 3ter", "advanced": True})
    workers: int = Field(default=0, ge=0, le=12, description="Workers Boltz-2 parallèles (0 = auto-scaling VRAM).", json_schema_extra={"stage": "boltz2", "group": "Matériel", "advanced": True})
    recycling_steps: int = Field(default=3, ge=1, le=10, description="Recycles PairFormer Boltz-2.", json_schema_extra={"stage": "boltz2", "group": "Inférence", "advanced": True})
    sampling_steps: int = Field(default=100, ge=25, le=400, description="Pas de diffusion Boltz-2 (100 rapide/précis, 200 max).", json_schema_extra={"stage": "boltz2", "group": "Inférence", "unit": "steps", "advanced": True})
    diffusion_samples: int = Field(default=1, ge=1, le=5, description="Nombre de poses diffusées par candidat.", json_schema_extra={"stage": "boltz2", "group": "Inférence", "advanced": True})
    use_msa_server: bool = Field(default=False, description="False optimal (single-sequence) pour protéines de novo.", json_schema_extra={"stage": "boltz2", "group": "Inférence", "advanced": True})
    boltz2_denovo_gray_zone: bool = Field(default=True, description="Autorise la zone grise P(bind) 0.35–0.45 strictement vérifiée par MD.", json_schema_extra={"stage": "boltz2", "group": "Gates Boltz-2", "advanced": True})
    boltz_bin: str = Field(default="", description="Chemin explicite vers le binaire CLI `boltz` (auto si vide).", json_schema_extra={"stage": "boltz2", "group": "Chemins", "advanced": True})
    cache_dir: str = Field(default="", description="Répertoire cache des poids Boltz-2 (auto si vide).", json_schema_extra={"stage": "boltz2", "group": "Chemins", "advanced": True})


class MDConfig(_BaseCfg):
    enabled: bool = Field(default=True, description="Active le Module 4 : relaxation OpenMM L-BFGS & Mini-MD 310 K.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "advanced": False})
    top_k: int = Field(default=4, ge=1, le=16, description="Nombre minimal de candidats simulés en MD Holo/Apo.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "advanced": False})
    include_all_passed: bool = Field(default=True, description="Inclut automatiquement tous les candidats PASS jusqu'à max_eval.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "advanced": True})
    max_eval: int = Field(default=6, ge=1, le=20, description="Plafond GPU de candidats simulés en OpenMM MD.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "advanced": True})
    workers: int = Field(default=0, ge=0, le=12, description="Workers CUDA OpenMM (0 = auto sans contention : 4 sur A100-40 Go).", json_schema_extra={"stage": "md_reporting", "group": "Matériel", "advanced": True})
    md_ns: float = Field(default=0.4, ge=0.01, le=20.0, description="Durée de production MD par état en solvant implicite GBn2.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "unit": "ns", "advanced": False})
    temperature_k: float = Field(default=310.0, ge=250.0, le=400.0, description="Température de simulation (310 K = 37 °C physiologique).", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "unit": "K", "advanced": True})
    n_frames: int = Field(default=20, ge=4, le=200, description="Nombre de snapshots analysés pour RMSD & photophysique dynamique.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "advanced": True})
    check_apo: bool = Field(default=True, description="Simule aussi l'état OFF (Apo) pour ΔLig_RMSD et ΔPhoto.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "advanced": False})
    deprotonate_fluorophore_phenolate: bool = Field(default=True, description="Ionise les fluorophores phénoliques acides (DFHBI/DFHO) en phénolate -O⁻ (-1) à pH ≥ 6.8.", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "advanced": True})
    ecc_charge_scale: float = Field(default=0.75, ge=0.5, le=1.0, description="Facteur ECC (Electronic Continuum Correction) sur ions divalents et fluorophores ionisés (0.75 = recommandé, 1.0 = désactivé).", json_schema_extra={"stage": "md_reporting", "group": "OpenMM MD", "unit": "×", "advanced": True})
    explicit_solvent_enabled: bool = Field(default=False, description="Valide les meilleurs finalistes en eau explicite TIP3P + NaCl 150 mM (NPT 310 K, PME) après le screening rapide GBn2 (désactivé par défaut).", json_schema_extra={"stage": "md_reporting", "group": "Eau explicite (TIP3P)", "advanced": False})
    explicit_solvent_top_k: int = Field(default=2, ge=1, le=6, description="Nombre de finalistes (Top-K issus de GBn2) passés en eau explicite TIP3P + NaCl.", json_schema_extra={"stage": "md_reporting", "group": "Eau explicite (TIP3P)", "advanced": False})
    explicit_solvent_md_ns: float = Field(default=1.0, ge=0.05, le=10.0, description="Durée de production NPT par état en eau explicite TIP3P (ns).", json_schema_extra={"stage": "md_reporting", "group": "Eau explicite (TIP3P)", "unit": "ns", "advanced": False})
    explicit_solvent_ionic_strength_m: float = Field(default=0.15, ge=0.0, le=0.5, description="Force ionique NaCl en eau explicite (0.15 M = 150 mM physiologique).", json_schema_extra={"stage": "md_reporting", "group": "Eau explicite (TIP3P)", "unit": "M", "advanced": True})
    explicit_solvent_padding_nm: float = Field(default=1.0, ge=0.7, le=1.5, description="Marge de boîte périodique d'eau TIP3P autour de la protéine (nm).", json_schema_extra={"stage": "md_reporting", "group": "Eau explicite (TIP3P)", "unit": "nm", "advanced": True})


class CompositeScoringWeights(_BaseCfg):
    """Pondérations exactes de ``ValidationResult.compute_composite_score`` (100 % rétro-compatible)."""
    plddt: float = Field(default=25.0, ge=0.0, le=100.0)
    pocket_plddt: float = Field(default=15.0, ge=0.0, le=100.0)
    iptm: float = Field(default=10.0, ge=0.0, le=100.0)
    motif_rmsd: float = Field(default=12.0, ge=0.0, le=100.0)
    rmsd: float = Field(default=8.0, ge=0.0, le=100.0)
    hbond_density: float = Field(default=8.0, ge=0.0, le=100.0)
    burial_or_dsasa: float = Field(default=7.0, ge=0.0, le=100.0)
    hydrophobic_sasa: float = Field(default=5.0, ge=0.0, le=100.0)
    ramachandran: float = Field(default=5.0, ge=0.0, le=100.0)
    coil: float = Field(default=5.0, ge=0.0, le=100.0)
    penalty_clash: float = Field(default=5.0, ge=0.0, le=50.0)
    penalty_unpaired_cys: float = Field(default=10.0, ge=0.0, le=50.0)
    penalty_liability: float = Field(default=5.0, ge=0.0, le=50.0)
    penalty_buns: float = Field(default=2.0, ge=0.0, le=20.0)


class MDScoringWeights(_BaseCfg):
    """Pondérations exactes de ``compute_md_stability_score`` (100 % rétro-compatible)."""
    holo_lig_rmsd: float = Field(default=35.0, ge=0.0, le=100.0)
    holo_prot_rmsd: float = Field(default=25.0, ge=0.0, le=100.0)
    holo_photo_mean: float = Field(default=20.0, ge=0.0, le=100.0)
    on_off_contrast: float = Field(default=20.0, ge=0.0, le=100.0)
    penalty_clash: float = Field(default=8.0, ge=0.0, le=50.0)


class ScoringWeightsConfig(_BaseCfg):
    composite: CompositeScoringWeights | None = None
    md: MDScoringWeights | None = None


class PipelineConfig(_BaseCfg):
    inputs: InputsConfig = Field(default_factory=InputsConfig)
    design: DesignConfig = Field(default_factory=DesignConfig)
    rfdiffusion: RFDiffusionConfig = Field(default_factory=RFDiffusionConfig)
    proteinmpnn: ProteinMPNNConfig = Field(default_factory=ProteinMPNNConfig)
    alphafold: AlphaFoldConfig = Field(default_factory=AlphaFoldConfig)
    pre_filter: PreFilterConfig = Field(default_factory=PreFilterConfig)
    validation: ValidationConfig = Field(default_factory=ValidationConfig)
    refinement: RefinementConfig = Field(default_factory=RefinementConfig)
    allostery: AllosteryConfig = Field(default_factory=AllosteryConfig)
    boltz2: Boltz2Config = Field(default_factory=Boltz2Config)
    md: MDConfig = Field(default_factory=MDConfig)
    scoring_weights: ScoringWeightsConfig | None = Field(
        default=None,
        description="Overrides optionnels des pondérations composite_score et MD_Score (None = valeurs par défaut exactes).",
        json_schema_extra={"stage": "md_reporting", "group": "Pondérations (Avancé)", "advanced": True},
    )

    @model_validator(mode="after")
    def _validate_cross_fields(self) -> "PipelineConfig":
        validate_contig_string(
            self.rfdiffusion.contigs,
            min_length=self.design.min_length,
            max_length=self.design.max_length,
        )
        if self.refinement.min_redesign_frac > self.refinement.max_redesign_frac:
            raise ValueError(
                f"min_redesign_frac ({self.refinement.min_redesign_frac}) > max_redesign_frac ({self.refinement.max_redesign_frac})."
            )
        return self


def export_config_json_schema() -> dict[str, Any]:
    """Retourne le JSON Schema complet (draft-2020-12) généré depuis Pydantic v2."""
    return PipelineConfig.model_json_schema()
