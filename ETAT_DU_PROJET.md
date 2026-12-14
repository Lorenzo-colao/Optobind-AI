# État du Projet, Audit Technique & Feuille de Route — OptoBind-AI

> **Audit complet basé sur le code source, l'historique Git et les sorties réelles sur disque.**  
> **Date de mise à jour :** 14 Décembre 2026  
> **Branche :** `main` *(synchronisée avec `origin/main` ; branche archive `backup/working-pipeline-v1.0 @ 0f662e7`)*  
> **Suite de tests unitaires :** **`31 / 31` PASS** (`pytest tests/ -v` exécuté sous WSL2 `optobind-ai` en `4.11 s`)

Pour l'architecture détaillée des modules, les diagrammes de flux inter-modèles (*Data Lineage*) et les API REST, consulter **[ARCHITECTURE.md](ARCHITECTURE.md)**. Pour les formules exactes et seuils des métriques, consulter **[GUIDE_METRIQUES_VALIDATION.md](GUIDE_METRIQUES_VALIDATION.md)**.

---

## 1. Synthèse de l'état d'avancement réel

### 1.1 Matrice de maturité des briques

| Brique / Fonctionnalité | État réel | Preuves vérifiées |
| :--- | :---: | :--- |
| **Constructeur de cibles 3D** (`pdb_builder.py`) : RCSB, AlphaFold DB, PubChem, 3 modes, pharmacophores $\pi$–$\pi$, contigs $C\alpha$–$C\alpha$ | **Opérationnel** | Tests `test_automated_pdb_builder_on_zn_site`, `test_ligand_pocket_configurable_anchor_residues`, `test_pharmacophore_anchor_selection_preserves_pi_stacking` PASS + 13 PDB générés dans `inputs/targets/`. |
| **Mode Biosenseur universel + bouton `Auto`** (`pdb_builder.py`, `sequencing.py`, `validation.py`, `app.js`) | **Opérationnel (local & tests)** | Test `test_universal_biosensor_mode_across_all_target_modes` PASS, vérifié navigateur sur `6JJU` (`11.0 Å` ligand / `9.0 Å` métal). **Non encore testé sur GPU Colab** *(non poussé sur `origin/main`)*. |
| **Support universel 27 ions métalliques** (`METAL_ION_SPECS`, Kabsch SVD, Chai-1 FASTA & restraints) | **Opérationnel (local & tests)** | Test `test_universal_metal_ion_pipeline_support` PASS (`Ca²⁺`, `Zn²⁺`, etc.). **Non encore testé sur GPU Colab** *(non poussé sur `origin/main`)*. |
| **Module 1 : Générateurs 3D (`RFdiffusion AA` + `BoltzGen` + `BindCraft`)** (`scaffolding.py` + `generators.py` + `patcher.py`) | **Opérationnel (Routeur Auto)** | RFdiffusion AA prouvé sur 8 campagnes GPU ; adaptateurs complets **BoltzGen 0.3+** (YAML multi-ligands/métaux, `BoltzIF`) et **BindCraft** (*Nature* 2025, `settings_target.json`, `Accepted/*.pdb`) avec repli transparent, script d'install isolé `scripts/install_nextgen_generators.sh`, cellule Colab Étape 3ter, sélecteur UI et test unitaire PASS. |
| **Module 2 : LigandMPNN / ProteinMPNN** (`sequencing.py` + `runner.py`) | **Opérationnel (GPU prouvé)** | Auto-routage validé (`test_auto_model_selection`), session batch GPU `--pdb_path_multi`, verrouillage motif `.trb` + DFS 3D, `omit_aa: "C"`, ranking NLL corrigé (`fbd2c78`). |
| **Smart Pre-Filter CPU** (`biophysics.py`) | **Opérationnel (GPU prouvé)** | 6 filtres actifs, économie mesurée de 67–94% d'inférences Chai-1 sur les runs Colab (`run_1795602518`: `27 → 6` séquences envoyées à Chai-1, soit 78% d'économie). |
| **Module 3 : Validation Chai-1 Batch** (`validation.py`) | **Opérationnel (GPU prouvé)** | Session VRAM persistante, sélection meilleur `model_idx`, `pae.npy`, `gemmi` CIF→PDB, `cKDTree` clashes, SASA/$\Delta\text{SASA}$/burial, Ramachandran, Protein-Sol API. |
| **Module 3 : Backend ESMFold** (`validation.py:_run_esmfold`) | **Partiel / Monomère seul** | Implémenté sans ligand ni ion métallique ; peu utilisé depuis l'adoption de Chai-1. |
| **Module 3 : Backend AlphaFold 3** (`validation.py:_run_alphafold3`) | **Squelette non opérationnel** | `alphafold3/run_alphafold.py` absent, `weights/alphafold3/` vide, et ion `ZN` hardcodé en dur (ligne 978). |
| **Module 4 : Reporting CSV/XLSX & Export ADN CAI** (`reporting.py`, `biophysics.py`) | **Opérationnel** | 45 colonnes CSV + `.xlsx` générés à chaque run ; test `test_codon_optimization_restriction_free` PASS ; UI intégrée. |
| **Interface Web OptoBind Studio + Mol\* v5.13.1** (`web/server.py`, `static/`) | **Opérationnel** | 18 endpoints REST actifs, Mol\* v5.13.1 WebGL2 local (0 erreur console/HTTP), 42 runs indexés, thème clair/sombre. |
| **Pont Google Colab GPU** (`colab_worker.py` + `OptoBind_AI_Colab.ipynb` Étape 4A) | **Opérationnel (prouvé)** | 6 campagnes synchronisées automatiquement via tunnel Cloudflare (`Colab Sync` dans `outputs/`). |
| **Évaluation différentielle Apo vs Holo (ON/OFF allostérique) & Contre-sélection** | **Opérationnel (Module 3bis)** | Session batch VRAM Chai-1 unique sur Top-K (`run_differential_allostery_validation`), résolution auto du compétiteur physiologique (`Zn²⁺→Mg²⁺`, `Ca²⁺→Mg²⁺`, etc.), 10 colonnes CSV/Excel, jauge UI OptoBind Studio, `2` tests unitaires PASS. |

---

## 2. Bilan factuel des campagnes exécutées (`42` runs sur disque)

L'indexation de `outputs/` et `Output google colab/optobind_results/outputs/` recense **42 campagnes** :

| Origine | Nombre de runs | Nature |
| :--- | :---: | :--- |
| `Dry-Run` (local) | **33** | Simulations rapides sans GPU (validation logique & UI) |
| `Colab Sync` (`outputs/`) | **6** | Runs réels GPU lancés depuis **OptoBind Studio** et synchronisés auto via ZIP |
| `Colab GPU` (`Output google colab/`) | **2** | Runs réels GPU exécutés directement depuis le notebook Colab |
| `Local` (`outputs/run_1795557316`) | **1** | Test local incomplet (4 séquences, 0 validée) |

### Résultats des campagnes GPU réelles (données exactes des `report.csv`)

| Run ID | Origine | Config clé | Seqs (Val / Total) | Meilleur pLDDT | pTM / ipTM | RMSD / mRMSD (Å) | Score /100 | `PASS` |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `run_1793324356` | Colab GPU | `n=2`, `T=25`, `A1-4/70-100`, recycles=1 | 14 / 16 | **87.9** *(seq max)* | N/A | 2.83 / N/A | 50.4 | **0** |
| `run_1793495836` | Colab GPU | `n=2`, `T=25`, `A1-4/70-100`, recycles=3 | 3 / 16 | **78.3** | 0.53 / 0.13 | 3.95 / 2.69 | 43.8 | **0** |
| `run_1795602518` | Colab Sync | `n=3`, `T=28`, `contigs=auto`, recycles=1 | 6 / 27 | **71.4** | 0.67 / 0.23 | 8.23 / 5.33 | 39.0 | **0** |
| `run_1795595828` | Colab Sync | `n=2`, test rapide | 1 / 16 | **63.9** | 0.58 / 0.20 | 11.74 / 4.25 | 36.9 | **0** |
| `run_1795601901` | Colab Sync | `n=2`, test rapide | 3 / 18 | **63.9** | 0.43 / 0.18 | 6.35 / **1.67** | 32.0 | **0** |
| `run_1795599536` | Colab Sync | `n=3`, test rapide | 8 / 24 | **71.3** | **0.71** / 0.26 | 4.07 / 1.80 | 29.6 | **0** |
| `run_1795597466` / `7251` | Colab Sync | Tests interrompus avant Chai-1 | 0 / 16 | 0.0 | — | — | 0.0 | **0** |

> [!WARNING]
> **Diagnostic clé sur le `0 PASS` des runs GPU réels :**
> 1. **Sous-échantillonnage extrême :** toutes les campagnes GPU réalisées à ce jour étaient des tests rapides (`n_variants = 2 à 3` squelettes et `num_steps = 25 à 28` pas de diffusion au lieu des `50–200` pas recommandés pour RFdiffusion All-Atom, et `num_trunk_recycles = 1` sur Chai-1). À 25 pas, les squelettes produits sont encore bruités, d'où des RMSD de `3.9–11.7 Å` et `pLDDT ~64–78`.
> 2. **Seuil strict `pLDDT > 90` combiné à 9 filtres éliminatoires :** aucun candidat n'a encore franchi simultanément `pLDDT > 90`, `RMSD < 2.0 Å` et `mRMSD < 1.5 Å` sur un vrai run GPU *(le "Meilleur pLDDT 98.0" affiché dans le dashboard provient des runs `Dry-Run` simulés)*.
> 3. **Dérive Git locale vs Colab :** les 10 derniers commits (`e6234d9` → `28df72a`) n'ayant pas été poussés sur `origin/main`, Colab exécute toujours la révision `947a01a` (antérieure aux 27 métaux, à la sélection pharmacophorique et au Mode Biosenseur).

---

## 3. Bilan de l'audit technique : 14 anomalies identifiées & résolues (14 Décembre 2026)

L'intégralité des **14 anomalies et dettes techniques** identifiées lors de l'audit a été corrigée, vérifiée (`28/28` tests `pytest` + dry-run complet + test `1B89`/`6JJU`) et poussée sur `origin/main` :

| # | Localisation | Problème identifié | Résolution appliquée | Statut |
| :-: | :--- | :--- | :--- | :---: |
| **1** | `git` (`main` vs `origin/main`) | 10 commits locaux non poussés bloquant Colab sur `947a01a`. | Push complet de `main` sur `origin/main`. | **Résolu** |
| **2** | [inputs/configs/default.yaml](inputs/configs/default.yaml#L8) | Pointait vers `1a1l_metal_site.pdb` (non suivi Git). | Mis à jour vers `inputs/targets/zn2+_1a1l_auto.pdb` (suivi Git). | **Résolu** |
| **3** | [optobind_ai/modules/pdb_builder.py](optobind_ai/modules/pdb_builder.py) | `MSE` (sélénométhionine dans `1B89`) et autres AA modifiés détectés comme ligands ; typo `" DTT"`. | Ajout de `MODIFIED_AA_TO_CANONICAL` (`MSE → MET`, `SE → SD`), exclusion des polymères `N/CA/C/O` de `ligands_list`, fix `"DTT"` + test unitaire. (`1B89` : `321` résidus, `0` faux ligand.) | **Résolu** |
| **4** | [optobind_ai/modules/validation.py](optobind_ai/modules/validation.py) | `_write_chai_restraints()` pouvait décaler la chaîne métal en mode Biosenseur ternaire + métal. | Ajout de `_compute_chai_chain_layout()` en miroir exact de `_write_chai_fasta()` (`A..D`) + test unitaire. | **Résolu** |
| **5** | [optobind_ai/modules/biophysics.py](optobind_ai/modules/biophysics.py) | `analyze_cysteines()` limité à 9 métaux au lieu des 27 de `METAL_ION_SPECS`. | Généralisé à `ALL_METAL_SYMBOLS` / `_resolve_metal_spec()` + test unitaire (`HG`). | **Résolu** |
| **6** | [orchestrator.py](orchestrator.py), [web/server.py](optobind_ai/web/server.py), [lancer_local.bat](lancer_local.bat) | Chemin personnel `/home/colao/miniconda3/...` codé en dur. | Résolution dynamique via `OPTOBIND_WSL_PYTHON` ou `$HOME/{miniconda3,miniforge3,anaconda3}` et `wslpath`. | **Résolu** |
| **7** | [envs/environment.yaml](envs/environment.yaml) | Manquaient `starlette`, `uvicorn`, `openpyxl`, `requests`, `gemmi` ; `prody>=2.4.0`. | Passé à `prody>=2.6.0`, `numpy<2.0` et ajout des 5 dépendances Web/Excel/CIF. | **Résolu** |
| **8** | [build_pdb.py](build_pdb.py) | Parité CLI incomplète pour `ligand_pocket`. | Ajout des options `--max-anchors` (0–12) et `--pocket-radius` (2.5–8.0 Å). | **Résolu** |
| **9** | [optobind_ai/modules/validation.py](optobind_ai/modules/validation.py) | Duplication ~130 lignes ; `_dry_run_validation` ignorait `cfg` ; `_run_alphafold3` hardcodait `ZN`. | Factorisé dans `_score_and_build_validation_result()`, `_dry_run_validation(cfg=cfg)`, métaux dynamiques dans `_run_alphafold3()`. | **Résolu** |
| **10** | [optobind_ai/modules/biophysics.py](optobind_ai/modules/biophysics.py) & [reporting.py](optobind_ai/modules/reporting.py) | Classement Protein-Sol divergent de `reporting.py` ; `Liab = 0` hardcodé en console. | Tri Protein-Sol aligné sur `composite_score` ; `print_summary(..., cfg=cfg)` affiche les seuils réels. | **Résolu** |
| **11** | [optobind_ai/modules/scaffolding.py](optobind_ai/modules/scaffolding.py) | `_collect_scaffolds()` affichait `(dry-run)` même sur GPU réel. | Libellé corrigé en `"[1/3] Collecte scaffolds"`. | **Résolu** |
| **12** | `optobind_ai/web/static/vendor/3Dmol-min.js` | Asset obsolète de 514 Ko depuis Mol\* v5.13.1. | Supprimé du dépôt (`git rm`). | **Résolu** |
| **13** | `weights/v_48_020.pt` | Doublon SHA256 exact de `ProteinMPNN_v_48_020.pt` (6.7 Mo). | Supprimé du disque local. | **Résolu** |
| **14** | Racine & `inputs/targets/` | Dossier parasite `C:`, `test2.py` (0 o), `inputs/targets/0 70-120.pdb`. | Supprimés du poste local. | **Résolu** |

---

## 4. Avancées scientifiques récentes & Feuille de route (*Roadmap*)

### Implémenté et vérifié (`35 / 35` tests `pytest`, `69` colonnes CSV/XLSX)
- **Module 3ter — Validation Orthogonale & Affinité Quantitative Boltz-2 ([boltz2.py](optobind_ai/modules/boltz2.py))** : session batch GPU unique sur les **Top-5** candidats (`msa: empty` pour les protéines *de novo*, cache persistant Drive), calcul du consensus structural orthogonal `RMSD Cα Chai-1 ↔ Boltz-2`, probabilité de liaison `affinity_probability_binary`, énergie libre $\Delta G \approx -1.364 \times (6 - y)$ kcal/mol, $K_d$ (µM / nM) et score `boltz2_consensus_score` (0–100). Installable isolément via `bash scripts/install_nextgen_generators.sh --boltz2`.
- **Module 3bis — Validation différentielle Allostérique ON/OFF & Contre-sélection ([validation.py](optobind_ai/modules/validation.py))** : repliement batch VRAM unique des Top-K candidats à l'état **OFF (Apo)** et sur **compétiteur physiologique** (`Mg²⁺` face à `Zn²⁺`/`Ca²⁺`, ou SMILES/SDF utilisateur), calcul de `delta_burial_pct`, `delta_iptm_on_off`, `holo_apo_pocket_rmsd`, `selectivity_margin`, `allosteric_switch_score` (0–100) avec logs live streaming `subprocess.Popen` et suivi temps réel dans OptoBind Studio (`stage = "allostery"`).
- **Moteurs génératifs nouvelle génération ([generators.py](optobind_ai/modules/generators.py))** : adaptateurs **BoltzGen** (YAML tout-atome multi-ligands/métaux, conversion CIF→PDB parallélisée) et **BindCraft** (AF2-Multimer + MPNNsol + garde VRAM JAX `XLA_PYTHON_CLIENT_PREALLOCATE=false`) avec routage `auto` et script d'installation isolé [scripts/install_nextgen_generators.sh](scripts/install_nextgen_generators.sh).
- **Biophysique vectorisée haute vitesse ([biophysics.py](optobind_ai/modules/biophysics.py))** :
  - **SASA passe unique atome + résidu** (`ensure_atom_and_residue_sasa`) alimentant simultanément SASA, enfouissement, cystéines et BUNS sans recalcul Shrake-Rupley (`17.6 ms` cumulés par variant).
  - **Détecteur BUNS (`analyze_buns`, `0.38 ms`)** : atomes polaires enfouis non satisfaits (`cKDTree`, pénalité `-2 pts` au-delà de 2 BUNS dans `composite_score`).
  - **Scoreur Photophysique Fluorophore (`analyze_fluorophore_photophysics`, `0.64 ms`)** : planarité SVD hors-plan (`planarity_rmsd`), torsion inter-cycles (`methine_twist_deg`), stabilisation H-bond du phénolate (`n_phenolate_hbonds`) et confinement stérique (`photophysics_score` /100).

### Prochaines étapes prioritaires
1. **Lancer la première campagne GPU de production** sur Colab L4/A100 (`num_steps: 100–200`, `n_variants: 10–20`, `num_trunk_recycles: 3`, ou backend `boltzgen` / `bindcraft`) sur `zn2+_1a1l_auto.pdb` et sur une poche ligand biosenseur (`6JJU` `ACP` + DFHBI-1T) afin d'obtenir les premiers candidats **`PASS OK` réels**.
2. **Relaxation énergétique rapide / scoring affinité** (OpenMM / Vina ou Boltz-2 co-folding optionnel) pour affiner les chaînes latérales des poches ligands avant commande ADN Twist / IDT.
