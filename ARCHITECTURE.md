# Architecture Technique & Flux de Données (*Data Lineage*) — OptoBind-AI

> **Référence d'ingénierie exhaustive** — Tous les chemins, signatures de fonctions, formats de fichiers, contrats inter-modèles et endpoints API ci-dessous ont été vérifiés directement dans le code source (`main @ 28df72a`).

---

## 1. Carte complète du projet (*Project Map*)

### 1.1 Scripts racine & lanceurs

| Fichier | Lignes | Rôle exact |
| :--- | :---: | :--- |
| [orchestrator.py](orchestrator.py) | ~335 | Orchestrateur CLI principal. Sur `win32` (hors `--wsl-passthrough` / `OPTOBIND_NO_WSL_REDIRECT`), détecte dynamiquement l'env Conda `optobind-ai` sous WSL2 Ubuntu (`OPTOBIND_WSL_PYTHON` ou `$HOME/{miniconda3,miniforge3,anaconda3}`) via un symlink `/tmp/optobind_project`. Chaîne les modules 1 → 2 → Pre-Filter → 3 → Protein-Sol → Reporting. |
| [build_pdb.py](build_pdb.py) | ~73 | Interface CLI complète sur `inspect_structure()` et `build_target_pdb()` (incluant `--max-anchors` et `--pocket-radius`). |
| [web_server.py](web_server.py) | 44 | Lanceur Uvicorn pour `optobind_ai.web.server:app` (`127.0.0.1:8080` par défaut, flag `--open-browser`). |
| [lancer_interface_web.bat](lancer_interface_web.bat) | 6 | Raccourci Windows exécutant `python web_server.py --port 8080 --open-browser`. |
| [lancer_local.bat](lancer_local.bat) | 15 | Raccourci Windows lançant `orchestrator.py` directement dans WSL2 Ubuntu. |
| [setup_env.sh](setup_env.sh) | 136 | Bootstrap Linux/WSL2 : clone `RFdiffusion` (`rf_diffusion_all_atom`), `ProteinMPNN` et `LigandMPNN`, crée l'env Conda `optobind-ai`, compile `SE3Transformer`, télécharge les checkpoints `.pt` dans `weights/` et génère `.env`. |
| [test_env.py](test_env.py) | 19 | Smoke-test rapide des imports : `torch`, `rfdiffusion`, `se3_transformer`, `chai_lab`, `Bio`, `rdkit`. |
| [OptoBind_AI_Colab.ipynb](OptoBind_AI_Colab.ipynb) | 17 cellules | Notebook Google Colab GPU : vérification GPU (Étape 1), cache Google Drive (1bis), clone Git (2), env Python 3.10 + CUDA 11.8 + DGL 1.1.3 + ProDy $\ge 2.6$ (3), preset rapide/production (3bis), pont Worker Colab Cloudflare (4A), exécution CLI directe (4), export ZIP/Excel (5). |

### 1.2 Package applicatif `optobind_ai/`

| Module | Lignes | Responsabilité principale |
| :--- | :---: | :--- |
| [optobind_ai/modules/pdb_builder.py](optobind_ai/modules/pdb_builder.py) | 1661 | Téléchargement RCSB/AlphaFold/PubChem, parsing PDB propre, inspection structurale, 3 modes d'extraction (`metal_site`, `ligand_pocket`, `protein_binder`), sélection pharmacophorique (`_select_pharmacophore_anchors`), placement allostérique sans clash (`_place_allosteric_reporter`), synthèse de contigs $C\alpha$–$C\alpha$ (`synthesize_optimal_contigs`), écriture PDB (`REMARK OPTOBIND`, `LINK`, `CONECT`) et SDF V2000. |
| [optobind_ai/modules/scaffolding.py](optobind_ai/modules/scaffolding.py) | ~705 | Module 1 (**Routeur Génératif 3D** : `BoltzGen` / `BindCraft` / `RFdiffusion All-Atom`) : sélection automatique ou explicite, repli transparent, résolution `contigs: "auto"`, normalisation `A1` → `A1-1`, patch automatique runtime, multi-workers GPU, collecte d'objets `Scaffold`. |
| [optobind_ai/modules/generators.py](optobind_ai/modules/generators.py) | ~425 | Adaptateurs isolés **BoltzGen 0.3+** (`build_boltzgen_yaml`, `run_boltzgen`, env Python $\ge 3.11$ + `gemmi` CIF→PDB) et **BindCraft** (`build_bindcraft_settings`, `run_bindcraft`, env JAX/ColabDesign), routeur `detect_optimal_generator_backend()`. |
| [optobind_ai/modules/sequencing.py](optobind_ai/modules/sequencing.py) | 1273 | Module 2 (**LigandMPNN / ProteinMPNN**) : routage automatique `detect_optimal_mpnn_model()`, résolution exacte des positions du motif (`.trb` → arithmétique → DFS 3D $C\alpha$–$C\alpha$), projection Kabsch SVD des `HETATM` manquants (métaux / `FLR`) dans le repère du scaffold, session batch GPU `--pdb_path_multi`, fallback automatique vers ProteinMPNN vanilla, parsing FASTA → `DesignedSequence`. |
| [optobind_ai/modules/biophysics.py](optobind_ai/modules/biophysics.py) | 1381 | Référentiel universel `METAL_ION_SPECS` (27 métaux), `detect_target_metals()`, ProtParam local (`pI`, `charge_ph7`, `GRAVY`, `MW`), `analyze_sequence_liabilities()`, **Smart Pre-Filter CPU** (`smart_pre_filter_sequences`), API **Protein-Sol**, `analyze_cysteines()`, `analyze_interface_interactions()` (`cKDTree`), `analyze_secondary_structure_and_ramachandran()`, `ensure_metal_coordination_conect()`, `analyze_metal_coordination()`, et `optimize_dna_sequence()`. |
| [optobind_ai/modules/validation.py](optobind_ai/modules/validation.py) | 1920 | Module 3 (**Chai-1 / ESMFold / AF3**) : génération des FASTA multi-entités ternaires et des fichiers de contraintes `restraints_<scaffold>.csv`, session batch VRAM persistante Chai-1 (`low_memory=False` sur GPU $\ge 20\text{ Go}$), sélection du meilleur `model_idx`, conversion mmCIF→PDB via `gemmi`, calcul single-pass des métriques (`RMSD`, `mRMSD`, clashes `cKDTree`, `pLDDT` poche 6 Å, `pTM/ipTM`, `PAE`, `SASA/ΔSASA/burial`), validation booléenne + `composite_score`. |
| [optobind_ai/modules/reporting.py](optobind_ai/modules/reporting.py) | 291 | Export trié vers `report.csv` (UTF-8 BOM, 45 colonnes) et `report.xlsx` (`openpyxl`), plus tableau récapitulatif ANSI en console (`print_summary`). |
| [optobind_ai/colab_worker.py](optobind_ai/colab_worker.py) | 527 | Démon HTTP multi-thread (`ThreadingHTTPServer`, 100% stdlib) pour Colab GPU : `nvidia-smi` healthcheck, `git pull` auto, copie cache Chai-1 vers `/content/chai_ssd`, exécution `orchestrator.py`, streaming de logs incrémental, packaging ZIP des outputs, tunnel HTTPS `cloudflared`. |
| [optobind_ai/web/server.py](optobind_ai/web/server.py) | 969 | Application ASGI Starlette exposant 18 routes REST + assets statiques pour **OptoBind Studio**, indexation multi-sources (`outputs/` + `Output google colab/`), orchestration des 3 modes d'exécution (`colab`, `local_wsl`, `dry_run`). |
| [optobind_ai/web/static/](optobind_ai/web/static/) | — | `index.html` (50 Ko), `app.js` (35 Ko), `mol_views.js` (51 Ko — moteur Mol\* v5.13.1), `styles.css` (41 Ko), `vendor/molstar/` (bundle officiel WebGL2). |
| [optobind_ai/utils/config.py](optobind_ai/utils/config.py) | 169 | `DEFAULT_CONFIG`, fusion récursive `_deep_merge()`, validation des bornes `validate_config()`. |
| [optobind_ai/utils/io_helpers.py](optobind_ai/utils/io_helpers.py) | 254 | Dataclasses `Scaffold`, `DesignedSequence`, `ValidationResult` (avec `compute_composite_score()` et `validate()`), création d'arborescence, snapshot inputs, parsers FASTA/PDB. |
| [optobind_ai/utils/patcher.py](optobind_ai/utils/patcher.py) | 496 | 7 correctifs runtime automatiques sur `RFdiffusion/` et `torchdata` (détail en §5). |
| [optobind_ai/utils/runner.py](optobind_ai/utils/runner.py) | 61 | Wrapper d'exécution Python pour LigandMPNN/ProteinMPNN rétablissant `collections.*`, `np.int`/`np.float` et `dgl.nn.pytorch.{Avg,Max}Pooling`. |
| [optobind_ai/utils/compat.py](optobind_ai/utils/compat.py) | 28 | Patchs `collections.abc` et stub `torch.cuda.nvtx.range` pour exécution CPU. |
| [optobind_ai/utils/logger.py](optobind_ai/utils/logger.py) | 109 | Logger ANSI console (UTF-8 forcé sur Windows) + fichier `outputs/logs/<run_id>.log` (niveau `DEBUG`). |

### 1.3 Données, poids, tests et répertoires tiers

| Chemin | Suivi Git | Contenu vérifié |
| :--- | :---: | :--- |
| [inputs/configs/default.yaml](inputs/configs/default.yaml) | Oui | Configuration active par défaut (`n_variants: 2`, `num_steps: 25`, `contigs: "auto"`, `model: "auto"`, `omit_aa: "C"`, `backend: "chai-1"`). |
| [inputs/targets/](inputs/targets/) | Partiel | **Suivis :** `zn2+_site.pdb`, `zn2+_1a1l_auto.pdb`. **Non suivis (locaux) :** 13 fichiers générés (`1a1l_metal_site.pdb`, `6jju_*`, `1b89_*`, `2hld_*`, `9itj_*`, `0 70-120.pdb`) + `_cache/` (20 structures brutes RCSB/AlphaFold). |
| [inputs/ligands/](inputs/ligands/) | Partiel | **Suivi :** `DFHBI-1T.sdf`. **Non suivi :** `101889712.sdf`. |
| [tests/test_pipeline.py](tests/test_pipeline.py) | Oui | 28 tests unitaires (`TestConfig`, `TestIOHelpers`, `TestScaffolding`, `TestSequencing`, `TestValidation`, `TestReporting`, `TestPdbBuilderAndOptimizations`). |
| `weights/` | Non (`.gitkeep` seul) | `RFDiffusionAA_paper_weights.pt` (1.34 Go), `ligandmpnn_v_32_010_25.pt` (10.5 Mo), `ProteinMPNN_v_48_020.pt` (6.7 Mo), `chai-1/` (vide localement, téléchargé sur Colab), `alphafold3/` (vide). |
| `RFdiffusion/`, `ProteinMPNN/`, `LigandMPNN/` | Non | Sous-dépôts clonés localement par `setup_env.sh` ou auto-clonés à l'exécution. |
| `outputs/` & `Output google colab/` | Non | 42 campagnes indexées au total (33 Dry-Run, 6 Colab Sync, 2 Colab GPU, 1 Local) + `outputs/logs/` + `outputs/_job_configs/`. |

---

## 2. Diagrammes d'architecture et d'orchestration

### 2.1 Chaînage détaillé des modèles et fichiers intermédiaires (*Data Lineage*)

```mermaid
flowchart TD
    subgraph S0["Etape 0 — Preparation Cible (pdb_builder.py)"]
        SRC["RCSB PDB / AlphaFold DB / Local .pdb .cif"] --> PARSE["_parse_clean_pdb_atoms\n(AltLoc A, sans H)"]
        PUB["PubChem 3D / SDF local"] --> LIG3D["fetch_ligand_3d\n(Rescale 2D -> 1.42 A)"]
        PARSE --> BUILD["build_target_pdb\n(metal_site | ligand_pocket | protein_binder)"]
        LIG3D --> BUILD
        BUILD --> TPDB["inputs/targets/<target>.pdb\n(REMARK OPTOBIND + LINK + CONECT)"]
        BUILD --> TSDF["inputs/ligands/<lig>.sdf\nou <target>.sdf"]
    end

    subgraph S1["Etape 1 — Scaffolding 3D (scaffolding.py)"]
        TPDB --> CONTIG["_build_contigs\n(REMARK ou auto Ca-Ca\n+ A1 -> A1-1)"]
        CONTIG --> RFD["RFdiffusion All-Atom\nrun_inference.py\n(1 a 4 workers GPU, TF32)"]
        TPDB --> RFD
        RFD --> SCAF["outputs/<run>/pdbs/\n<run>_scaffold_<i>.pdb + .trb"]
    end

    subgraph S2["Etape 2 — Sequence Design (sequencing.py)"]
        SCAF --> ROUTE["detect_optimal_mpnn_model\n(HETATM/metal/SDF ?)"]
        TPDB --> PROJ["_prepare_scaffold_for_ligandmpnn\n(Kabsch SVD -> metal + FLR)"]
        SCAF --> PROJ
        ROUTE -->|"HETATM / Metal / SDF"| LMPNN["LigandMPNN Batch GPU\n--pdb_path_multi --omit_AA C\n(via utils/runner.py)"]
        ROUTE -->|"Proteine pure"| PMPNN["ProteinMPNN Vanilla\n--fixed_positions_jsonl --omit_AAs XC"]
        PROJ --> LMPNN
        SCAF --> PMPNN
        LMPNN -->|"Fallback si erreur"| PMPNN
        LMPNN --> FASTA["outputs/<run>/fasta/\n<run>_scaffold_<i>_seq_<j>.fasta\n(+ ProtParam pI/q/GRAVY/MW)"]
        PMPNN --> FASTA
    end

    subgraph S25["Etape 2.5 — Smart Pre-Filter CPU (biophysics.py)"]
        FASTA --> PRE["smart_pre_filter_sequences\n1. Native seq_00\n2. Liabilities <= max\n3. Parite Cys adaptative\n4. pI 7.1-7.7 & |q|<0.8\n5. NLL <= 1.40\n6. Top-K par scaffold"]
        PRE -->|"Rejets traces"| REJ["metadata.rejection_reason\n(conserve dans report.csv)"]
        PRE -->|"Qualifiees (~12-25%)"| QUAL["seqs_to_validate"]
    end

    subgraph S3["Etape 3 — Repliement & Validation (validation.py)"]
        QUAL --> CHAIFA["_write_chai_fasta\n(Proteine + Ligand(s) + Metaux)\n+ _write_chai_restraints"]
        TSDF --> CHAIFA
        TPDB --> CHAIFA
        CHAIFA --> CHAI["Chai-1 Batch Persistant VRAM\n(ou ESMFold / AF3)\nnum_diffn_samples=3, TF32"]
        CHAI --> RAWOUT["pred.model_idx_X.cif\nscores.model_idx_X.npz\npae.npy"]
        RAWOUT --> EVAL["_evaluate_single_prediction\nBest model_idx -> gemmi -> pred.pdb\n+ ensure_metal_coordination_conect\n+ cKDTree clashes / SASA / Rama / H-bonds"]
    end

    subgraph S4["Etape 4 — Solubilite, Reporting & Export ADN"]
        EVAL --> PSOL["annotate_top_candidates_solubility\nAPI Protein-Sol (Top 3, timeout 8s)"]
        PSOL --> REP["build_report (reporting.py)\nreport.csv (45 cols) + report.xlsx"]
        REJ --> REP
        REP --> UI["OptoBind Studio (server.py + Mol* v5.13.1)\n+ optimize_dna_sequence (CAI Twist/IDT)"]
    end
```

### 2.2 Séquence d'exécution distante via le Pont Google Colab GPU

```mermaid
sequenceDiagram
    participant U as Utilisateur (Navigateur Mol*)
    participant S as OptoBind Studio Local (Starlette :8080)
    participant W as Colab Worker (colab_worker.py :8000)
    participant O as orchestrator.py (Colab GPU)

    U->>S: POST /api/colab/connect (URL trycloudflare + token)
    S->>W: GET /api/worker/health
    W-->>S: GPU name, VRAM, weights, git_commit
    S-->>U: Badge GPU Connecte

    U->>S: POST /api/jobs/start (mode=colab, target, ligand, config)
    S->>W: POST /api/worker/jobs (target_b64, ligand_b64, config_yaml)
    W->>W: git pull --ff-only origin main + copie Chai -> /content/chai_ssd
    W->>O: subprocess orchestrator.py --run-id --config --target --ligand
    loop Polling 1.2s
        S->>W: GET /api/worker/jobs/<run_id>?offset=N
        W-->>S: logs incrementaux, stage, progress_pct
        S-->>U: Mise a jour Pipeline Signal Track + Terminal
    end
    O-->>W: Exit code 0 (outputs/<run_id>/)
    S->>W: GET /api/worker/jobs/<run_id>/archive
    W-->>S: Archive ZIP complete du run
    S->>S: Extraction dans outputs/<run_id>/ + .synced_from_colab
    S-->>U: Resultats prets dans Analyse & Mol* 3D
```

---

## 3. Contrats détaillés Entrées → Traitements → Sorties (par étape)

### Étape 0 — Préparation de cible 3D (`optobind_ai/modules/pdb_builder.py`)

| Dimension | Spécification exacte vérifiée dans le code |
| :--- | :--- |
| **Entrées** | • `source` : code RCSB PDB 4 car. (télécharge `.pdb` ou fallback `.cif` converti via `Bio.PDB.MMCIFParser`), ID UniProt (API AlphaFold DB `AF-{ID}-F1-model_v4.pdb`), ou fichier local `.pdb`/`.cif`.<br>• `mode` : `metal_site` \| `ligand_pocket` \| `protein_binder`.<br>• `reporter_ligand` *(optionnel, Mode Biosenseur)* : chemin `.sdf`, nom PubChem, CID ou SMILES (résolu via `fetch_ligand_3d()`, rescalé à `1.42 Å/liaison` si SDF 2D normalisé `< 1.18 Å`).<br>• Paramètres clés : `metal_id`, `ligand_id`, `pocket_cutoff` (`4.5 Å`, plage `2.5–8.0`), `max_anchor_residues` (`4`, plage `0–12`), `reporter_distance` (`8.5 Å`, plage `5.5–16.0`, ou bouton **Auto**), `min_length` (`70`), `max_length` (`100`). |
| **Traitements** | • Nettoyage cristallographique (`_parse_clean_pdb_atoms`) : Modèle 0, AltLoc `(' ', 'A', '1')`, suppression H.<br>• **`metal_site`** : détecte les 27 métaux (`cutoff = 2.90 Å` métaux de transition, `3.15 Å` alcalino-terreux/autres), calcule angles $L$–$M$–$L$ et géométrie (`Td`, `Oh`, etc.), renumérote les résidus coordinateurs en `A1..AK`, place le métal en `A:100`.<br>• **`ligand_pocket`** : sélection pharmacophorique (`_select_pharmacophore_anchors`) garantissant d'abord le meilleur $\pi$–$\pi$ stacking aromatique (`PHE/TYR/TRP/HIS`, $\ge 3$ contacts C/N $\le 4.2\text{ Å}$), puis complétant gloutonnement par liaisons H chaînes latérales + dispersion 3D. Renumérote les ancres en `A1..AK` et le ligand cible en `LIG` (`B:200`).<br>• **`protein_binder`** : extrait la chaîne/plage cible en `A1..AN`, sélectionne 3 hotspots aromatiques/hydrophobes centraux (`A1-N/0 min-max`).<br>• **Mode Biosenseur** : `_place_allosteric_reporter()` aligne le fluorophore par SVD dans l'hémisphère le plus dégagé et balaye `dist_shift ∈ [0.0..4.0 Å]` × `360°` (pas `30°`) pour un dégagement bord-à-bord `≥ 4.0 Å`. Écrit `LIG` (`B:200`) en `metal_site` ou `FLR` (`C:201`) en `ligand_pocket`/`protein_binder`.<br>• **Contigs** : `synthesize_optimal_contigs()` fusionne les paires contiguës ($d(C\alpha) \le 4.25\text{ Å}$ et $d(C-N) \le 1.75\text{ Å}$), sinon insère `[ceil(d/2.85), ceil(d/1.45)+2]` AA et répartit le budget restant 35% N-ter / 65% C-ter. |
| **Sorties** | • Fichier PDB cible (`inputs/targets/<nom>.pdb`) contenant les directives `REMARK` consommées par les étapes 1, 2 et 3 :<br>&nbsp;&nbsp;- `REMARK   OPTOBIND BIOSENSOR: true|false`<br>&nbsp;&nbsp;- `REMARK   OPTOBIND CONTIGS: <contig_str>`<br>&nbsp;&nbsp;- `REMARK   OPTOBIND HOTSPOTS: A1,A2,...`<br>&nbsp;&nbsp;- `REMARK   OPTOBIND TARGET_LIGAND_SDF: <path>` *(en `ligand_pocket`)*<br>&nbsp;&nbsp;- `REMARK   OPTOBIND REPORTER_SDF: <path>` *(si biosenseur)*<br>&nbsp;&nbsp;- Fiches `LINK` (coordination métallique) et `CONECT` (métal + topologie SDF).<br>• Fichier SDF compagnon `<target>.sdf` (généré en `ligand_pocket` via `_write_minimal_sdf`) et/ou `inputs/ligands/<reporter>.sdf`.<br>• Objet `TargetBuildResult` (JSON renvoyé au frontend). |

---

### Étape 1 — Scaffolding 3D : RFdiffusion All-Atom (`optobind_ai/modules/scaffolding.py`)

| Dimension | Spécification exacte vérifiée dans le code |
| :--- | :--- |
| **Entrées** | • `target_pdb` (`.pdb`), `ligand_file` (`.sdf`/`.pdb`), `n_variants` (`1–50`), `backbone_len` `(min, max)`, `cfg["rfdiffusion"]`.<br>• Poids : `weights/RFDiffusionAA_paper_weights.pt` (1.34 Go).<br>• Résolution des contigs (`_build_contigs`) : valeur manuelle → sinon `REMARK OPTOBIND CONTIGS:` → sinon synthèse $C\alpha$–$C\alpha$ si $\le 12$ résidus protéiques → sinon binder `A1-N/0 min-max`. Normalisation systématique `A1` → `A1-1` (`_normalize_contigs_for_rfdiffusion`).<br>• Détection du code ligand organique (`_detect_ligand_name`) : premier `HETATM` non-métal / non-eau dans `target_pdb` (ex. `LIG`). |
| **Traitements** | • Applique automatiquement les 7 patchs runtime via `patch_all_rfdiffusion()` + `_patch_se3_pooling()`.<br>• Crée un lien `/tmp/optobind_project` sous Linux/WSL pour éviter les espaces dans le chemin Hydra.<br>• Partitionne `n_variants` sur `num_workers` processus concurrents (défaut `2`, auto-scalé à `4` si VRAM $\ge 30\text{ Go}$), active `TORCH_ALLOW_TF32_CUBLAS_OVERRIDE=1`, `NVIDIA_TF32_OVERRIDE=1`, `RFDIFFUSION_SKIP_TRAJ=1`, et injecte `LD_LIBRARY_PATH` vers les `.so` NVIDIA `cu118`.<br>• Commande Hydra par worker : `run_inference.py inference.input_pdb=... inference.output_prefix=... inference.num_designs=<count> inference.design_startnum=<start> diffuser.T=<num_steps> contigmap.contigs=['<contigs>'] inference.deterministic=True [inference.ckpt_path=...] [inference.ligand=<lig_code>] [ppi.hotspot_res=[...]]`. *(Note : `inference.seed` a été retiré car non supporté par RFdiffusion All-Atom.)* |
| **Sorties** | • `outputs/<run_id>/pdbs/<run_id>_scaffold_<i>.pdb` (squelette 3D généré, typiquement poly-Gly/motif + `LIG` si spécifié).<br>• `outputs/<run_id>/pdbs/<run_id>_scaffold_<i>.trb` (pickle RFdiffusion contenant `con_hal_idx0`, consommé par l'Étape 2 et l'Étape 3 pour localiser exactement les résidus du motif).<br>• `list[Scaffold]` (`index`, `pdb_path`, `run_id`, `n_residues`, `metadata`). |

---

### Étape 2 — Séquençage Inverse : LigandMPNN / ProteinMPNN (`optobind_ai/modules/sequencing.py`)

| Dimension | Spécification exacte vérifiée dans le code |
| :--- | :--- |
| **Entrées** | • `list[Scaffold]`, `target_pdb`, `ligand_file`, `resolved_contigs`, `cfg["proteinmpnn"]`.<br>• Poids : `weights/ligandmpnn_v_32_010_25.pt` (10.5 Mo) ou `weights/ProteinMPNN_v_48_020.pt` (6.7 Mo). |
| **Traitements** | • **Routage automatique (`detect_optimal_mpnn_model`)** : si `model == "auto"`, choisit `ligandmpnn` dès qu'un fichier ligand existe OU qu'un `HETATM`/métal est présent dans `target_pdb`/`scaffold_pdb`, sinon `proteinmpnn`.<br>• **Résolution exacte du motif verrouillé (`motif_positions_from_contigs`)** : (1) lecture directe `con_hal_idx0` dans `.trb` → (2) calcul arithmétique si $\le 1$ segment libre → (3) recherche DFS bornée minimisant l'erreur de matrice de distances $C\alpha$–$C\alpha$ 3D (`_resolve_multi_segment_motif_3d`) → (4) fallback proportionnel.<br>• **Projection Kabsch SVD (`_prepare_scaffold_for_ligandmpnn`)** : comme RFdiffusion AA ne propage qu'un seul `inference.ligand`, tout `HETATM` présent dans `target_pdb` mais absent du scaffold (ion métallique et/ou fluorophore `FLR` en mode Biosenseur) est projeté dans le repère 3D du scaffold par superposition Kabsch SVD sur les $C\alpha$ du motif → génère `<scaffold>_complex.pdb`.<br>• **Invocation via `optobind_ai/utils/runner.py`** :<br>&nbsp;&nbsp;- **LigandMPNN Batch** (si $>1$ scaffold) : `LigandMPNN/run.py --model_type ligand_mpnn --pdb_path_multi pdb_path_multi.json --fixed_residues_multi fixed_residues_multi.json --ligand_mpnn_use_atom_context 1 --ligand_mpnn_cutoff_for_score 8.0 --temperature 0.1 --omit_AA C`.<br>&nbsp;&nbsp;- **Fallback transparent** : si LigandMPNN échoue, bascule automatiquement sur `ProteinMPNN/protein_mpnn_run.py --fixed_positions_jsonl ... --omit_AAs XC`.<br>• Enrichissement immédiat ProtParam (`compute_physicochemical_properties`) : `pi`, `charge_ph7`, `gravy`, `mw_kda`, `instability`. |
| **Sorties** | • Fichiers FASTA individuels : `outputs/<run_id>/fasta/<run_id>_scaffold_<i>_seq_<j>.fasta` (`seq_00` = séquence native du squelette, `seq_01..seq_N` = séquences générées ; `N = num_seq_per_target`, défaut `8`).<br>• Dossiers temporaires : `outputs/<run_id>/fasta/_ligandmpnn_batch/` (avec `pdb_path_multi.json`, `fixed_residues_multi.json`, `seqs/*.fa`).<br>• `list[DesignedSequence]` (`mpnn_score` extrait depuis `overall_confidence=` pour LigandMPNN ou `global_score=` pour ProteinMPNN). |

---

### Étape 2.5 — Smart Pre-Filter CPU (`optobind_ai/modules/biophysics.py`)

| Dimension | Spécification exacte vérifiée dans le code |
| :--- | :--- |
| **Entrées** | • `list[DesignedSequence]`, `target_pdb`, `cfg["pre_filter"]`. |
| **Traitements** | Exécution pur CPU (< 1 ms) appliquant 6 filtres séquentiels :<br>1. `filter_native: true` → écarte `seq_00`.<br>2. `max_liabilities` (`1` dans `default.yaml`) → rejette si `NG`/`NS`, `DG`/`DS`, `DP`, `N[^P][ST]` ou homopolymères $\ge 4$ dépassent le seuil.<br>3. `filter_cysteines: true` → règle adaptative : compte `target_cys_count` dans `target_pdb` ; exige `c_count >= target_cys_count` et `(c_count - target_cys_count) % 2 == 0` (ou `c_count % 2 == 0` si le motif n'a pas de Cys).<br>4. `avoid_neutral_pi: true` + `min_net_charge: 0.8` → rejette si `7.1 <= pI <= 7.7` et `|q(pH 7.4)| < 0.8`.<br>5. `max_mpnn_score: 1.40` → normalise le score en NLL via `_effective_nll_score()` (`-ln(overall_confidence)` pour LigandMPNN, `global_score` pour ProteinMPNN) et rejette si `NLL > 1.40`.<br>6. `top_k_per_scaffold: 3` → conserve les `K` meilleures séquences (plus bas NLL) par squelette. |
| **Sorties** | • `(seqs_to_validate, rejected_seqs)` : les rejets sont annotés dans `seq.metadata["rejection_reason"]` et apparaissent dans `report.csv`/`.xlsx` avec `passed = "False (Pre-Filter)"` et `predicted_pdb = "EXCLUDED: <raison>"`. |

---

### Étape 3 — Repliement & Validation Structurale (`optobind_ai/modules/validation.py`)

| Dimension | Spécification exacte vérifiée dans le code |
| :--- | :--- |
| **Entrées** | • `seqs_to_validate`, `ligand_file`, `target_pdb`, `cfg["alphafold"]` + `cfg["validation"]` + `resolved_contigs`.<br>• Conversion `ligand_file` (`.sdf`) → SMILES via RDKit (`_sdf_to_smiles`, fallback SMILES DFHBI-1T `CC1=N/C(=C\C2=CC(=C(C(=C2)F)O)F)/C(=O)N1CC(F)(F)F`). |
| **Préparation Chai-1** | • **`_write_chai_fasta()`** lit `extract_biosensor_metadata(target_pdb)` et construit le FASTA multi-entité adapté :<br>&nbsp;&nbsp;- `metal_site` : `>protein` + `>ligand` (si biosenseur) + `>ligand` par métal détecté (`[Zn+2]`, `[Ca+2]`, `[Mg+2]`…).<br>&nbsp;&nbsp;- `ligand_pocket` + Biosenseur : `>protein` + `>ligand|name=target_ligand` + `>ligand|name=fluorophore_reporter` (+ métaux).<br>&nbsp;&nbsp;- `protein_binder` : `>protein|name=target_protein` + `>protein|name=designed_binder` (+ `>ligand|name=fluorophore_reporter` si biosenseur).<br>• **`_write_chai_restraints()`** génère `restraints_<scaffold>.csv` (format Chai-1 `pocket`, `confidence=1.0`, `max_d = 2.5–2.6 Å` pour Zn ou `cutoff` du métal) en mappant les indices d'origine vers `motif_positions` du squelette. |
| **Inférence** | • **Backend `chai-1` *(défaut, production)*** : `_run_chai1_batch()` lance un sous-processus Python persistant consommant `_chai_fastas/batch_tasks.json`. Charge les poids Chai-1 **une seule fois** en VRAM (`CHAI_DOWNLOADS_DIR` résolu dans `/content/chai_ssd` → env → Drive → `~/.cache/chai`), active TF32 + cuDNN benchmark, `low_memory=False` si VRAM $\ge 30\text{ Go}$ ou ($\ge 20\text{ Go}$ et longueur $\le 350\text{ AA}$), 3 tentatives auto sur erreur réseau, `torch.cuda.empty_cache()` entre candidats.<br>• **Backend `esmfold`** : appelle `esm.pretrained.esmfold_v1().infer_pdb(seq)` (monomère seul, sans ligand ni métal).<br>• **Backend `alphafold3`** : écrit `af3_input.json` et tente d'invoquer `alphafold3/run_alphafold.py` *(interface squelette non installée, ion `ZN` hardcodé)*. |
| **Post-traitement & Métriques** | • Sélection du meilleur `model_idx` via `aggregate_score` (ou `0.8*iptm + 0.2*ptm`) dans `scores.model_idx_*.npz`.<br>• Conversion `pred.model_idx_<best>.cif` → `pred.pdb` via `gemmi`, suivie de `ensure_metal_coordination_conect()` (réinjection `LINK` + `CONECT` métal et ligand covalent `1.15–1.75 Å`).<br>• **Parsing single-pass (`_load_structure`)** partagé entre : `ShrakeRupley` SASA / $\Delta\text{SASA}$ / `%Hydro` / `ligand_burial_pct`, `analyze_cysteines()`, `analyze_interface_interactions()` (`cKDTree`), `analyze_secondary_structure_and_ramachandran()`, `analyze_metal_coordination()`, clashes `cKDTree` (`vdw_cutoff=0.6` avec exemptions disulfures `1.8–2.5 Å` et coordination métal–S/N/O), `RMSD` global et `mRMSD` motif (Kabsch SVD), `pLDDT` moyen et `pLDDT_pocket` (voisinage 3D `6.0 Å` + motif), `pTM/ipTM`, `PAE` (`pae.npy`).<br>• Évaluation de `ValidationResult.validate()` (9 critères booléens) + `compute_composite_score()` (0–100). |
| **Sorties** | • `outputs/<run_id>/pdbs/_chai_fastas/` (`*.fasta`, `restraints_*.csv`, `batch_tasks.json`).<br>• `outputs/<run_id>/pdbs/<variant_name>/` : `pred.model_idx_{0..K}.cif`, `scores.model_idx_{0..K}.npz`, `pae.npy`, `pred.pdb` (enrichi `LINK`/`CONECT`).<br>• `list[ValidationResult]`. |

---

### Étape 3.5 & 4 — Solubilité, Reporting & Export ADN (`biophysics.py`, `reporting.py`, `web/server.py`)

| Dimension | Spécification exacte vérifiée dans le code |
| :--- | :--- |
| **Solubilité Protein-Sol** | `annotate_top_candidates_solubility(validation_results, top_n=3)` interroge `https://protein-sol.manchester.ac.uk/cgi-bin/solubility/sequenceprediction.php` (timeout `8.0 s`, strictement non-bloquant) et remplit `solubility_score` (seuil `> 0.45`) et `solubility_percent`. |
| **Rapports tabulaires** | `build_report()` écrit simultanément :<br>• `outputs/<run_id>/reports/report.csv` (UTF-8 BOM, **45 colonnes** exactes, trié par `passed=True` → `composite_score` décroissant → `-_rank_nll`).<br>• `outputs/<run_id>/reports/report.xlsx` (feuille `OptoBind_Validation`, en-tête stylé `#181B22`, via `openpyxl`). |
| **Optimisation ADN** | `optimize_dna_sequence(protein_seq, host="ecoli"|"human", add_his_tev=True, add_stop=True)` via `POST /api/dna/optimize` : maximise le CAI (*E. coli* BL21 ou *Homo sapiens*), ajoute optionnellement l'étiquette N-ter clivable `MGSSHHHHHHSSGENLYFQG` (`His6-TEV`), évite homopolymères $\ge 5$ bases et élimine les 10 sites de restriction (`BsaI`, `BbsI`, `BsmBI`, `EcoRI`, `BamHI`, `NdeI`, `XhoI`). |

---

## 4. Cartographie des API REST

### 4.1 OptoBind Studio Local (`optobind_ai/web/server.py`, port `8080`)

| Méthode | Endpoint | Rôle |
| :---: | :--- | :--- |
| `GET` | `/` | Sert `optobind_ai/web/static/index.html` |
| `GET` | `/api/workspace` | Liste les cibles (`inputs/targets/*.pdb`), ligands (`inputs/ligands/*.sdf`), config par défaut et état Colab |
| `GET` | `/api/pdb/preview?path=...` | Retourne le contenu PDB/CIF + `embedded_contigs` pour prévisualisation Mol\* |
| `POST` | `/api/pdb/inspect` | Appelle `inspect_structure()` sur un code PDB / UniProt / fichier local et retourne l'inventaire + `pdb_text` |
| `POST` | `/api/pdb/build` | Appelle `build_target_pdb()` (avec `pocket_cutoff`, `max_anchor_residues`, `reporter_ligand`, `reporter_distance`) |
| `POST` | `/api/pdb/pubchem` | Télécharge un ligand 3D depuis PubChem dans `inputs/ligands/` |
| `POST` | `/api/files/upload` | Upload Base64 d'un `.pdb`/`.cif` (converti auto en PDB) ou `.sdf` |
| `POST` | `/api/colab/connect` / `disconnect` | Enregistre l'URL + token Colab dans `outputs/.colab_bridge.json` et vérifie `/api/worker/health` |
| `GET` | `/api/colab/status` | Retourne l'état GPU temps réel du worker Colab connecté |
| `POST` | `/api/jobs/start` | Lance un run en mode `colab`, `local_wsl` ou `dry_run` |
| `GET` | `/api/jobs/{run_id}?offset=N` | Polling incrémental des logs, `stage` et `progress_pct` |
| `POST` | `/api/jobs/{run_id}/cancel` | Interrompt le job local ou propage l'annulation au Worker Colab |
| `GET` | `/api/runs` | Indexe tous les runs (`outputs/` + `Output google colab/optobind_results/outputs/`) |
| `GET` | `/api/runs/{run_id}` | Retourne le résumé, les variants enrichis (triés par `passed`, `composite_score`) et la config du run |
| `GET` | `/api/runs/{run_id}/structure/{variant}?kind=predicted\|scaffold` | Retourne le PDB/CIF + `metal_coordination` + `cysteines` pour l'inspecteur 3D Mol\* |
| `GET` | `/api/runs/{run_id}/download/{csv\|xlsx\|zip}` | Téléchargement du rapport CSV, Excel ou bundle ZIP complet du run |
| `POST` | `/api/dna/optimize` | Rétro-traduction ADN CAI + FASTA prêt pour Twist Bioscience / IDT gBlocks |

### 4.2 Worker GPU Distant (`optobind_ai/colab_worker.py`, port `8000`)

| Méthode | Endpoint | Auth (`X-Optobind-Token` / `Bearer`) | Rôle |
| :---: | :--- | :---: | :--- |
| `GET` | `/api/worker/health` | Optionnelle (`--token`) | Retourne `nvidia-smi` (GPU, VRAM libre/totale), présence des 3 checkpoints `.pt`, `git_commit`, `active_job_id` |
| `POST` | `/api/worker/jobs` | Optionnelle | Reçoit `target_b64`, `ligand_b64`, `config_yaml`, met à jour Git, copie Chai-1 sur SSD et lance `orchestrator.py` |
| `GET` | `/api/worker/jobs/{run_id}?offset=N` | Optionnelle | Logs incrémentaux, `stage`, `progress_pct`, `elapsed_sec`, `returncode` |
| `POST` | `/api/worker/jobs/{run_id}/cancel` | Optionnelle | Envoie `SIGTERM` au sous-processus `orchestrator.py` |
| `GET` | `/api/worker/jobs/{run_id}/archive` | Optionnelle | Stream en mémoire un ZIP complet de `outputs/<run_id>/` |

---

## 5. Couche de compatibilité & Patchs runtime (`patcher.py`, `runner.py`)

Pour maintenir la compatibilité entre **RFdiffusion All-Atom** (codebase 2023), **DGL 1.1.3 / 2.x**, **PyTorch 2.5+**, **NumPy 1.24+** et **Python 3.10+**, le pipeline injecte automatiquement des correctifs idempotents :

| Cible | Fonction (`patcher.py` / `runner.py`) | Problème corrigé |
| :--- | :--- | :--- |
| `sys.modules["torchdata..."]` | `patch_torchdata_stub()` | Évite `ModuleNotFoundError: torchdata.datapipes.iter.IterDataPipe` à l'import de DGL. |
| `RFdiffusion/aa_model.py` | `patch_filter_het()` | Rend `filter_het()` tolérant aux espaces/casse des noms `HETATM` (`LIG`, `DFH`, etc.) et conserve les `CONECT` intra-ligand. |
| `RFdiffusion/util.py` | `patch_util()` | Ajoute `dim=-1` à `torch.cross` et sécurise `rigid_from_3_points()` contre les vecteurs colinéaires (`det(R) <= 0`). |
| `RFdiffusion/contigs.py` | `patch_contigs()` | Re-fusionne les contigs multi-segments découpés sur les virgules par Hydra en un bloc continu. |
| `RFdiffusion/inference/utils.py` & `diffusion.py` | `patch_inference_utils()`, `patch_diffusion()` | Remplace `scipy.spatial.transform.Rotation.from_matrix` par `safe_rotation_from_matrix()` (décomposition polaire SVD) contre les matrices dégénérées. |
| `RFdiffusion/run_inference.py` & `model_runners.py` | `patch_fast_inference()` | Active TF32 / cuDNN benchmark, saute l'écriture des trajectoires lourdes (`RFDIFFUSION_SKIP_TRAJ=1`) et préserve `torch.no_grad()` (requis par `calc_chiral_grads`). |
| `se3_transformer/.../pooling.py` | `_patch_se3_pooling()` | Rétablit l'import `AvgPooling, MaxPooling` déplacé dans `dgl.nn`. |
| `LigandMPNN` / `ProteinMPNN` | `optobind_ai/utils/runner.py` | Rétablit `collections.Mapping`/`Iterable`, `np.int`/`np.float` et les alias DGL avant `exec()` du script cible. |
