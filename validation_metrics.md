# Spécification Opérationnelle de Validation — OptoBind-AI

> **Usage :** Référence concise et structurée (agents IA, revues rapides, CI) alignée **100 % sur OptoBind-AI v0.6.0** ([default.yaml](inputs/configs/default.yaml), [io_helpers.py](optobind_ai/utils/io_helpers.py), [biophysics.py](optobind_ai/modules/biophysics.py), [validation.py](optobind_ai/modules/validation.py), [refinement.py](optobind_ai/modules/refinement.py), [boltz2.py](optobind_ai/modules/boltz2.py)).  
> **Guide complet (sens biologique, formules, 73 colonnes & checklist paillasse) :** [GUIDE_METRIQUES_VALIDATION.md](GUIDE_METRIQUES_VALIDATION.md).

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

## 2. Étape B — Validation Structurale 3D (Chai-1 Multi-Workers)

Fonction : `ValidationResult.validate()` dans [io_helpers.py](optobind_ai/utils/io_helpers.py#L153-L200) · Section YAML : `validation`

### 2.1 Les 9 filtres éliminatoires (tous requis pour `passed = True`)

| Ordre | Métrique | Clé YAML | Seuil actif (`default.yaml`) | Condition de succès |
| :-: | :--- | :--- | :---: | :--- |
| 1 | `plddt_mean` | `plddt_threshold` | `90.0` *(85 en prod)* | `plddt_mean > plddt_threshold` |
| 2 | `rmsd_angstrom` | `rmsd_threshold` | `2.0` | `rmsd < 2.0 Å` |
| 3 | `motif_rmsd_angstrom` | `motif_rmsd_threshold` | `1.5` | `motif_rmsd < 1.5 Å` *(ancré Cycle 0 via `motif_reference_pdb`)* |
| 4 | `n_unpaired_cys` | `max_unpaired_cys` | `0` | `n_unpaired_cys == 0` |
| 5 | `hydrophobic_sasa_pct` | `max_hydrophobic_sasa_pct` | `35.0` | `hydrophobic_sasa_pct <= 35.0%` |
| 6 | `coil_pct` | `max_coil_pct` | `45.0` | `coil_pct <= 45.0%` |
| 7 | `ramachandran_outliers_pct` | `max_ramachandran_outliers_pct` | `2.0` | `ramachandran_outliers_pct <= 2.0%` |
| 8 | `hbond_density` | `min_hbond_density` | `0.15` | `hbond_density >= 0.15` *(évalué si `delta_sasa > 0`)* |
| 9 | `n_liabilities` | `max_liabilities` | `1` | `n_liabilities <= 1` *(passer à `0` en strict)* |

### 2.2 Métriques de classement, photophysique & anti-hallucination (73 colonnes)

| Module | Métrique | Cible « Or / Paillasse » | Rôle clé |
| :--- | :--- | :---: | :--- |
| **Chai-1 / Biophysique** | `n_steric_clashes`, `n_buns` | `0`, `≤ 1` (`0` ligand) | Malus `-5 pts/clash`, `-2 pts/BUNS > 2` |
| **Chai-1 / Photophysique** | `photophysics_score`, `fluorophore_twist_deg`, `ligand_burial_pct` | `≥ 65/100`, `< 20°`, `≥ 75%` | Universel tout fluorogène TICT (`< 1 ms`) |
| **Module 3-Refine** | `scaffold_101..103` (`unlock_weak_pocket: true`) | `PASS`, `mRMSD < 1.5 Å` | Ferme la poche & élimine BUNS/clashes sans dérive cristalline |
| **Module 3bis + Switch** | `allosteric_switch_score`, `delta_photophysics_on_off`, `selectivity_margin` | `≥ 35/100`, `≥ +20`, `> +0.15` | Contraste ON/OFF Holo vs Apo + rejet compétiteur (`Mg²⁺`) ; déclenche `scaffold_201+` si `< 35` |
| **Module 3ter Boltz-2** | `boltz2_chai_rmsd`, **`boltz2_ligand_shift_a`**, **`boltz2_metal_shift_a`** | `< 1.5 Å`, **`< 2.0 Å`**, **`< 1.5 Å`** | **Filtre anti-hallucination orthogonal** (malus si `LigΔ > 4 Å` ou `MetΔ > 3 Å`) |
| **Module 3ter Affinité** | `boltz2_delta_g_kcal`, `boltz2_kd_um`, `boltz2_bind_prob` | `≤ -8.2 kcal/mol`, `< 1 µM`, `> 0.70` | Puissance thermodynamique quantitative |
| **Protein-Sol (Top 3)** | `solubility_score` | `> 0.45` *(idéal `> 0.60`)* | Exprimabilité soluble *E. coli* BL21 |

---

## 3. Workflow décisionnel rapide

1. **Filtrer :** conserver `passed == "True"` (ignorer `False (Pre-Filter)`).
2. **Contrôler l'orthogonalité Boltz-2 (obligatoire) :** rejeter tout candidat avec `boltz2_ligand_shift_a > 4.0 Å` ou `boltz2_metal_shift_a > 3.0 Å` même si `pLDDT > 90`.
3. **Vérifier la fonction biosenseur :** `photophysics_score >= 65`, `delta_photophysics_on_off >= +20` (ou `allosteric_switch_score >= 35`), `selectivity_margin > +0.15`, `boltz2_kd_um < 1.0 µM`, `solubility_score > 0.45`.
4. **Export ADN :** `POST /api/dna/optimize` (`restriction_sites_free == true`) pour commander un panel de **5 à 12 designs** validés.
