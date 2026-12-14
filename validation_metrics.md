# Spécification Opérationnelle de Validation — OptoBind-AI

> **Usage :** Référence concise et structurée (destinée aux agents IA, revues rapides et contrôles CI) alignée **100 % sur le code actuel** d'OptoBind-AI ([default.yaml](inputs/configs/default.yaml), [io_helpers.py](optobind_ai/utils/io_helpers.py), [biophysics.py](optobind_ai/modules/biophysics.py), [validation.py](optobind_ai/modules/validation.py)).  
> **Documentation scientifique complète (formules, biologie, 45 colonnes) :** [GUIDE_METRIQUES_VALIDATION.md](GUIDE_METRIQUES_VALIDATION.md).

---

## 1. Étape A — Smart Pre-Filter CPU (avant inférence 3D GPU)

Fonction : `optobind_ai.modules.biophysics.smart_pre_filter_sequences()` · Section YAML : `pre_filter`

| Règle | Clé YAML | Défaut actif | Action |
| :--- | :--- | :---: | :--- |
| Séquence native | `filter_native` | `true` | Rejette `seq_00` (squelette non optimisé) |
| Vulnérabilités chimiques | `max_liabilities` | `1` | Rejette si `#(NG, NS, DG, DS, DP, N[^P][ST], poly-AA≥4) > max_liabilities` |
| Parité Cystéines | `filter_cysteines` | `true` | Exige `n_cys >= target_cys_count` et `(n_cys - target_cys_count) % 2 == 0` (universel 27 métaux & apo) |
| Précipitation pH 7.4 | `avoid_neutral_pi`, `min_net_charge` | `true`, `0.8` | Rejette si `7.1 <= pI <= 7.7` **et** `|charge_ph7| < 0.8` |
| Score MPNN (NLL) | `max_mpnn_score` | `1.40` | Rejette si `NLL > 1.40` (`-ln(overall_confidence)` pour LigandMPNN ; `global_score` pour ProteinMPNN) |
| Quota par squelette | `top_k_per_scaffold` | `3` | Ne retient que les `K` meilleures séquences (NLL croissant) par scaffold |

---

## 2. Étape B — Validation Structurale 3D (Chai-1 / ESMFold)

Fonction : `ValidationResult.validate()` dans [io_helpers.py](optobind_ai/utils/io_helpers.py#L124-L162) · Section YAML : `validation`

### 2.1 Filtres éliminatoires (tous requis pour `passed = True`)

| Ordre | Métrique | Clé YAML | Seuil actif (`default.yaml`) | Condition de succès |
| :-: | :--- | :--- | :---: | :--- |
| 1 | `plddt_mean` | `plddt_threshold` | `90.0` | `plddt_mean > 90.0` |
| 2 | `rmsd_angstrom` | `rmsd_threshold` | `2.0` | `rmsd < 2.0 Å` |
| 3 | `motif_rmsd_angstrom` | `motif_rmsd_threshold` | `1.5` | `motif_rmsd < 1.5 Å` *(si fini)* |
| 4 | `n_unpaired_cys` | `max_unpaired_cys` | `0` | `n_unpaired_cys == 0` |
| 5 | `hydrophobic_sasa_pct` | `max_hydrophobic_sasa_pct` | `35.0` | `hydrophobic_sasa_pct <= 35.0%` |
| 6 | `coil_pct` | `max_coil_pct` | `45.0` | `coil_pct <= 45.0%` |
| 7 | `ramachandran_outliers_pct` | `max_ramachandran_outliers_pct` | `2.0` | `ramachandran_outliers_pct <= 2.0%` |
| 8 | `hbond_density` | `min_hbond_density` | `0.15` | `hbond_density >= 0.15` *(évalué si `delta_sasa > 0`)* |
| 9 | `n_liabilities` | `max_liabilities` | `1` | `n_liabilities <= 1` *(passer à `0` pour un filtre strict)* |

### 2.2 Métriques de classement et d'alerte (*soft metrics*)

| Métrique | Cible recommandée | Impact dans le pipeline |
| :--- | :---: | :--- |
| `n_steric_clashes` (`vdw_cutoff = 0.6`) | `0` (tolérance `≤ 2`) | Malus `-5.0 pts / clash` dans `composite_score` (exemptions : disulfures `1.8–2.5 Å` et coordination 27 métaux) |
| `plddt_pocket` (voisinage `6.0 Å` + motif) | `> 85.0` | Jusqu'à `15 pts` dans `composite_score` |
| `iptm` / `ptm` | `> 0.70` (`> 0.80` idéal) | Jusqu'à `10 pts` dans `composite_score` |
| `pae_inter` | `< 7.0 Å` (`< 5.0 Å` idéal) | Qualité d'orientation relative protéine–partenaire |
| `ligand_burial_pct` / `delta_sasa` | `≥ 75–80%` / `≥ 500 Å²` | Jusqu'à `7 pts` dans `composite_score` ; critique pour fluorescence DFHBI-1T |
| `n_metal_coord` | `4` ($T_d$) ou `6` ($O_h$) | Vérification géométrique de la sphère de coordination |
| `solubility_score` (Protein-Sol, Top 3) | `> 0.45` | Prédiction d'expression soluble *E. coli* BL21 (non bloquant si hors-ligne) |

---

## 3. Workflow décisionnel rapide pour l'agent

1. **Vérifier le pré-filtre :** ignorer les lignes `passed == "False (Pre-Filter)"` (ou diagnostiquer un excès de rejets si `n_validated == 0`).
2. **Contrôler les 9 critères durs :** prioriser les variants `passed == "True"`.
3. **Classer les survivants :** trier par `composite_score` décroissant (0–100), puis vérifier `n_steric_clashes == 0`, `iptm >= 0.70`, `pae_inter < 5.0 Å`, `ligand_burial_pct >= 75%` (en mode biosenseur), `n_metal_coord` conforme à la géométrie attendue, et `solubility_score > 0.45`.
4. **Avant synthèse ADN (Twist / IDT) :** générer la séquence ADN via `POST /api/dna/optimize` (`restriction_sites_free == true`) et planifier la validation Apo vs Holo + contre-sélection sélectivité (voir [ETAT_DU_PROJET.md §4](ETAT_DU_PROJET.md#4-feuille-de-route-technique-priorisée-roadmap)).
