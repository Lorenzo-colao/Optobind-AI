# OptoBind-AI — Plateforme de Design Protéique *De Novo* & Biosenseurs Optiques

> **Statut :** **v0.6.0** (Générateurs **RFdiffusion All-Atom 6 workers / BoltzGen / BindCraft** + **Chai-1 multi-workers VRAM** + **Module 3-Refine Auto-Refine** + **Module 3bis Allostérie ON/OFF & ΔPhoto TICT** + **Module 3bis-Switch Multi-États** + **Module 3ter Boltz-2 ΔG/Kd & LigΔ/MetΔ**, OptoBind Studio + Mol\* v5.13.1, Pont Colab GPU A100 prouvé, **`38/38` tests unitaires PASS**, **73 colonnes**)  
> **Branche active :** `main`

**OptoBind-AI** est une plateforme modulaire d'ingénierie protéique *de novo* conçue pour générer, séquencer, pré-filtrer, replier, affiner itérativement et valider de façon orthogonale des mini-protéines liantes (**sites métalliques** sur 27 ions, **poches de petites molécules**, **binders protéine-protéine**) ainsi que des **biosenseurs optiques allostériques ON/OFF** couplés à tout fluorogène organique (`DFHBI-1T`, `DFHO`, `HBC`, etc.).

---

## Navigation de la documentation

| Document | Rôle & contenu |
| :--- | :--- |
| **[README.md](README.md)** *(ce fichier)* | Vue d'ensemble, démarrage rapide, commandes exactes, guide de reproductibilité |
| **[GUIDE_METRIQUES_VALIDATION.md](GUIDE_METRIQUES_VALIDATION.md)** | **Guide complet des 73 métriques** : checklist « Feu Vert Paillasse », sens biologique, seuils `PASS`, valeurs cibles Or & exemple A100 réel |
| **[ETAT_DU_PROJET.md](ETAT_DU_PROJET.md)** | Audit technique exhaustif, état d'avancement réel, benchmarks A100-80Go (dont premiers `PASS`) & roadmap |
| **[ARCHITECTURE.md](ARCHITECTURE.md)** | Carte complète du dépôt, flux inter-modèles (*Data Lineage*), contrats Entrées/Sorties, API REST & patchs runtime |
| **[validation_metrics.md](validation_metrics.md)** | Spécification concise (orientée agents & CI) des filtres, seuils et contrôles anti-hallucination |
| **[DESIGN.md](DESIGN.md)** | Système de design UI d'**OptoBind Studio** (architecture instrument scientifique, palette OKLCH, Mol\* WebGL2) |

---

## Architecture globale du pipeline

```mermaid
flowchart LR
    S0["0. Target Builder\npdb_builder.py\n(RCSB / AlphaFold / PubChem)"]
    M1["1. Generateur 3D\nRFdiffusion AA (6W) / BoltzGen / BindCraft\nscaffolding.py + generators.py"]
    M2["2. Sequence Design\nLigandMPNN / ProteinMPNN\nsequencing.py"]
    PF["2.5. Smart Pre-Filter CPU\nLiabilities / Cys / pI / Top-K\nbiophysics.py"]
    M3["3. Chai-1 Multi-Workers\n3W VRAM persistants + BUNS + Photo\nvalidation.py"]
    MR["3-Refine Auto-Refine\nSmart Lock + Pocket-Closing\nrefinement.py"]
    M3B["3bis. Allosterie ON/OFF\nApo + Off-Target + DeltaPhoto\n+ 3bis-Switch Multi-Etats"]
    M3T["3ter. Boltz-2 Orthogonal\nRMSD + LigDelta + MetDelta\n+ DeltaG / Kd (boltz2.py)"]
    M4["4. Reporting & DNA\n73 colonnes CSV/XLSX\nProtein-Sol + CAI DNA"]

    S0 -->|"PDB cible + REMARK OPTOBIND\n+ SDF ligand"| M1
    M1 -->|"Scaffolds PDB + .trb"| M2
    M2 -->|"FASTA + ProtParam"| PF
    PF -->|"Top-K qualifiees"| M3
    M3 -->|"Top-3 champions"| MR
    MR -->|"Cycle 1 ancre cristal"| M3B
    M3B -->|"Top-5 (+ Switch Cycle 2)"| M3T
    M3T -->|"ValidationResult (73 cols)"| M4
```

### Capacités clés vérifiées dans le code

- **Constructeur 3D automatisé ([pdb_builder.py](optobind_ai/modules/pdb_builder.py))** : téléchargement direct depuis **RCSB PDB**, **AlphaFold DB** (UniProt) et **PubChem 3D** ; 3 modes d'extraction (`metal_site`, `ligand_pocket` avec sélection pharmacophorique $\pi$–$\pi$ et SMILES canonique embarqué `REMARK OPTOBIND TARGET_LIGAND_SMILES:`, `protein_binder`), **Mode Biosenseur** universel avec placement sans clash (`≥ 4.0 Å`) et bouton **Auto** de distance allostérique, synthèse mathématique des `contigs` multi-boucles (défaut calibré **`105–130 AA`**).
- **Support universel de 27 ions métalliques ([biophysics.py](optobind_ai/modules/biophysics.py))** : `Zn²⁺`, `Ca²⁺`, `Mg²⁺`, `Fe²⁺/³⁺`, `Cu⁺/²⁺`, `Mn²⁺`, `Ni²⁺`, `Co²⁺`, `Cd²⁺`, `Na⁺`, `K⁺`, `Hg²⁺`, `Pt²⁺`, `Au⁺`, `Mo⁶⁺`, `Sr²⁺`, `Ba²⁺`, `La³⁺`, `Gd³⁺`, `Eu³⁺`, `Tb³⁺`, `Pb²⁺`, `V³⁺`, `W⁶⁺` (projection Kabsch SVD anti-doublon élémentaire, SMILES & contraintes CSV dynamiques pour Chai-1).
- **Moteurs génératifs 3D multi-backends ([generators.py](optobind_ai/modules/generators.py), [scaffolding.py](optobind_ai/modules/scaffolding.py))** : routage intelligent (`auto`, `rfdiffusion`, `boltzgen`, `bindcraft`) entre **RFdiffusion All-Atom** (jusqu'à **6 workers GPU parallèles** sur A100-80Go avec partitionnement `OMP/MKL/OPENBLAS`), **BoltzGen** (diffusion tout-atome conjointe multi-ligands/métaux, `Kd = 756 nM` & `Photo = 85/100` validés sur A100) et **BindCraft** (`XLA_PYTHON_CLIENT_PREALLOCATE=false`).
- **Validation multi-workers Chai-1 + Affinement itératif & Multi-États ([validation.py](optobind_ai/modules/validation.py), [refinement.py](optobind_ai/modules/refinement.py), [boltz2.py](optobind_ai/modules/boltz2.py))** :
  - **Chai-1 VRAM persistant** : jusqu'à **3 workers GPU parallèles** (`26,4 Go` sur A100-80Go, cache VRAM TorchScript + mémoïsation ESM-2 → `~35 s/complexe`).
  - **Module 3-Refine (Auto-Refine)** : Smart Lock Mask (verrouille le motif cristallin ancré Cycle 0 + résidus `pLDDT ≥ 85`, ré-échantillonne défauts `BUNS/Rama/Liab` + coquille fluorophore ouverte si `Photo < 65` ou `Burial < 75%`), prouvé en production A100 (`+23 à +32 pts` de score en `185 s`).
  - **Module 3bis (Allostérie ON/OFF & Sélectivité)** + **Module 3bis-Switch (Design Multi-États Holo/Apo)** : repliement différentiel Apo + compétiteur (`Mg²⁺`, etc.), contraste photophysique TICT **`ΔPhoto = Photo(Holo) − Photo(Apo)`**, et cycle ciblé ON/OFF automatique si `Switch < 35`.
  - **Module 3ter (Boltz-2 Orthogonal & Affinité)** : session batch GPU unique (`msa: empty`, `TRITON_DEFAULT_FP_FUSION=1`) sur le Top-5 avec filtre anti-hallucination **`RMSD Cα`**, **`LigΔ`** (décalage ligand), **`MetΔ`** (décalage métal), probabilité de liaison `P(bind)` et thermodynamique $\Delta G / K_d$.
  - **Biophysique `< 1 ms`** : SASA passe unique, **BUNS** (`0.38 ms`), **Photophysique universelle tout fluorophore** (`0.64 ms`), clashes `cKDTree`, solubilité **Protein-Sol** (Top 3), rapport **73 colonnes** CSV/XLSX.
- **Interface Web OptoBind Studio ([web/server.py](optobind_ai/web/server.py))** : serveur ASGI Starlette/Uvicorn local (`http://127.0.0.1:8080`), visualiseur 3D **Mol\* v5.13.1** WebGL2 local, pont HTTPS temps réel vers **Google Colab GPU** ([colab_worker.py](optobind_ai/colab_worker.py) + Cloudflare Tunnel), et générateur d'ADN optimisé CAI sans sites Golden Gate.

---

## Démarrage rapide & Reproductibilité

### Prérequis environnementaux

| Environnement | Rôle | Stack vérifiée |
| :--- | :--- | :--- |
| **Windows 10/11 (natif)** | Interface Web **OptoBind Studio**, `build_pdb.py`, `--dry-run` | Python 3.10+, `starlette`, `uvicorn`, `pyyaml`, `requests`, `numpy`, `scipy`, `biopython`, `openpyxl` |
| **WSL2 Ubuntu (`optobind-ai`)** | Tests `pytest`, exécution locale Linux/GPU, redirection auto depuis `orchestrator.py` | Conda env `optobind-ai` (Python 3.10.22, PyTorch CUDA 11.8, DGL 1.1.3, `chai-lab`, `rdkit`, `prody>=2.6.0`, `gemmi`) |
| **Google Colab GPU (T4 / L4 / A100)** | Exécution production RFdiffusion All-Atom + LigandMPNN + Chai-1 | Notebook [OptoBind_AI_Colab.ipynb](OptoBind_AI_Colab.ipynb) (env isolé `/content/optobind_env`, cache poids sur Google Drive + `/content/chai_ssd`) |

### 1. Installation locale (WSL2 / Linux)

```bash
cd "Projet protéine"
chmod +x setup_env.sh && ./setup_env.sh
conda activate optobind-ai

# Vérifier les imports critiques (PyTorch, RFdiffusion, SE3Transformer, Chai-1, BioPython, RDKit)
python test_env.py
```

[envs/environment.yaml](envs/environment.yaml) inclut désormais `prody>=2.6.0`, `starlette`, `uvicorn`, `openpyxl`, `requests` et `gemmi`.

### 2. Lancer l'interface Web **OptoBind Studio v2** (commande unique)

```powershell
cd "c:\Users\colao\Desktop\Projet protéine"
python web_server.py --port 8080 --open-browser
```

Ou double-cliquez sur [lancer_interface_web.bat](lancer_interface_web.bat), puis ouvrez `http://127.0.0.1:8080`.

- **Mode Production (défaut)** : `web_server.py` sert directement le build compilé `optobind_ai/web/dist/` + `Mol* v5.13.1` local + API FastAPI/Starlette (`/api/schema`, `/api/presets`, `/api/jobs/{id}/stream` SSE, `/api/runs/{id}/variant/{name}/diagnostics`, `/api/runs/{id}/export`).
- **Mode Démo (sans GPU)** : activez **Mode Démo (mock)** dans le pied de la barre latérale (ou via `Ctrl+K`) pour explorer 520 candidats synthétiques, PAE/pLDDT, Mol* 3D et une simulation live des 11 étapes.
- **Fallback Legacy** : l'ancien dashboard reste disponible à `http://127.0.0.1:8080/?legacy=1`.
- **Mode Développement frontend (HMR)** :
  ```powershell
  cd frontend
  npm install
  npm run dev   # Proxy automatique /api et /static vers http://127.0.0.1:8080
  npm run test  # Tests unitaires Vitest (schémas Zod & contigs)
  npm run build # Compile TypeScript strict + Vite vers optobind_ai/web/dist/
  ```
- **Documentation Design System** : voir [DESIGN.md](DESIGN.md) (tokens Dark/Light, `Geist` + `Geist Mono tabular-nums`, conventions Motion 60 fps).

### 3. Préparer une cible PDB en CLI ([build_pdb.py](build_pdb.py))

```bash
# Inspecter une structure RCSB PDB (chaînes, métaux, géométrie, ligands)
python build_pdb.py --inspect 1A1L

# Extraire un site métallique Zn²⁺ (1A1L) + co-positionner le fluorophore DFHBI-1T à 8.5 Å
python build_pdb.py \
  --source 1A1L --mode metal_site --metal ZN \
  --reporter inputs/ligands/DFHBI-1T.sdf --reporter-dist 8.5 \
  --min-len 70 --max-len 100 \
  --out inputs/targets/zn2+_1a1l_auto.pdb

# Extraire une poche ligand (ex: 6JJU / ACP) avec 4 ancres pharmacophoriques et rayon 4.5 Å
python build_pdb.py --source 6JJU --mode ligand_pocket --ligand ACP --max-anchors 4 --pocket-radius 4.5 --out inputs/targets/6jju_acp.pdb

# Extraire un domaine cible depuis AlphaFold DB (UniProt)
python build_pdb.py --source P00918 --mode protein_binder --chain A --range 10-120 --out inputs/targets/ca2_target.pdb
```

### 4. Lancer le pipeline complet en CLI ([orchestrator.py](orchestrator.py))

```bash
# Test rapide sans GPU (~2 secondes)
python orchestrator.py \
  --target inputs/targets/zn2+_1a1l_auto.pdb \
  --ligand inputs/ligands/DFHBI-1T.sdf \
  --config inputs/configs/default.yaml \
  --dry-run --verbose

# Exécution réelle sur GPU (WSL2 Linux ou Google Colab)
python orchestrator.py \
  --target inputs/targets/zn2+_1a1l_auto.pdb \
  --ligand inputs/ligands/DFHBI-1T.sdf \
  --config inputs/configs/default.yaml \
  --output-dir outputs/
```

| Option CLI (`orchestrator.py`) | Défaut | Effet |
| :--- | :--- | :--- |
| `--target`, `-t` | `cfg.inputs.target` (`inputs/targets/zn2+_1a1l_auto.pdb`) | Fichier PDB de la cible (motif, poche ou domaine) |
| `--ligand`, `-l` | `cfg.inputs.ligand` (`inputs/ligands/DFHBI-1T.sdf`) | Fichier SDF/PDB du ligand ou fluorophore |
| `--config`, `-c` | `inputs/configs/default.yaml` | Configuration YAML fusionnée avec `DEFAULT_CONFIG` |
| `--output-dir`, `-o` | `outputs` | Répertoire racine des runs et logs |
| `--run-id` | `run_<unix_timestamp>` | Identifiant explicite de la campagne |
| `--skip-validation` | `False` | Saute le Smart Pre-Filter, Chai-1 et Protein-Sol |
| `--dry-run` | `False` | Simulation complète hors-GPU (génère des hélices 3D factices) |
| `--verbose`, `-v` | `False` | Logs niveau `DEBUG` en console |

### 5. Exécution GPU distante via Google Colab + Pont OptoBind Studio

1. **Synchroniser le dépôt distant** (indispensable car le Worker Colab fait un `git pull origin main` avant chaque job) :
   ```bash
   git push origin main
   ```
2. Ouvrir [OptoBind_AI_Colab.ipynb](OptoBind_AI_Colab.ipynb) sur Google Colab (GPU T4 / L4 / A100) et exécuter les **Étapes 1 → 3**.
3. Exécuter l'**Étape 4A** (lance `/content/optobind_env/bin/python -m optobind_ai.colab_worker --port 8000 --cloudflare`).
4. Copier l'URL `https://*.trycloudflare.com` dans **OptoBind Studio** (`http://127.0.0.1:8080`) → carte GPU de la barre latérale. Les jobs sont pilotés depuis le navigateur local et les archives ZIP de résultats sont rapatriées automatiquement dans `outputs/<run_id>/`.

### 6. Suite de tests unitaires

```bash
# Sous WSL2 / Linux (environnement optobind-ai)
pytest tests/ -v
# Résultat vérifié : 38 passed in ~4.5s
```

---

## Arborescence synthétique du dépôt

```text
Projet protéine/
├── orchestrator.py                 # Point d'entrée CLI du pipeline complet (redirection auto Windows → WSL2)
├── build_pdb.py                    # CLI de préparation de cibles PDB (RCSB / AlphaFold / PubChem)
├── web_server.py                   # Lanceur Uvicorn de l'interface Web OptoBind Studio (port 8080)
├── OptoBind_AI_Colab.ipynb         # Notebook Google Colab GPU (setup, install BoltzGen/Boltz-2, bridge 4A, run, export)
├── setup_env.sh                    # Installation Conda + clonage RFdiffusion/ProteinMPNN/LigandMPNN + poids
├── scripts/install_nextgen_generators.sh  # Installation isolée uv/venv de Boltz-2, BoltzGen et BindCraft
├── envs/environment.yaml           # Définition Conda de base (optobind-ai)
├── requirements_rfdiffusion.txt    # Dépendances Python exactes de rf_diffusion_all_atom
├── inputs/
│   ├── configs/default.yaml        # Hyperparamètres (105–130 AA, Auto-Refine, Switch ON/OFF, Boltz-2, seuils)
│   ├── ligands/                    # DFHBI-1T.sdf (suivi) + ligands PubChem téléchargés
│   └── targets/                    # zn2+_site.pdb, zn2+_1a1l_auto.pdb (suivis) + cibles générées + _cache/
├── optobind_ai/
│   ├── colab_worker.py             # Démon HTTP stdlib distant + tunnel Cloudflare (port 8000 sur Colab)
│   ├── modules/                    # pdb_builder, scaffolding, generators, sequencing, biophysics, validation, refinement, boltz2, reporting
│   ├── utils/                      # config, io_helpers, logger, compat, runner, patcher
│   └── web/                        # Serveur Starlette (server.py) + frontend (index.html, app.js, mol_views.js, styles.css, Mol* v5.13.1)
├── tests/test_pipeline.py          # 38 tests unitaires (config, 27 métaux, biosenseur, BoltzGen, Boltz-2 LigΔ/MetΔ, Auto-Refine, Multi-State Switch)
├── weights/                        # Poids locaux (.gitignored) : RFDiffusionAA, LigandMPNN, ProteinMPNN
├── RFdiffusion/ ProteinMPNN/ LigandMPNN/  # Dépôts tiers clonés (.gitignored)
└── outputs/ & Output google colab/ # Archives des campagnes (.gitignored — dont prod_2cba_autorefine_12 avec 3 PASS)
```

Pour la cartographie exhaustive de chaque fichier, fonction, format intermédiaire et endpoint REST, consulter **[ARCHITECTURE.md](ARCHITECTURE.md)**.

---

## Références scientifiques

- Watson, J. L. et al. (2023). *De novo design of protein structure and function with RFdiffusion.* Nature, 620, 1089–1100.
- Krishna, R. et al. (2024). *Generalized biomolecular modeling and design with RoseTTAFold All-Atom.* Science, 384(6693).
- Dauparas, J. et al. (2022). *Robust deep learning-based protein sequence design using ProteinMPNN.* Science, 378(6615), 49–56.
- Dauparas, J. et al. (2023). *Atomic context-conditioned protein sequence design using LigandMPNN.* bioRxiv / Nature Methods (2025).
- Chai Discovery (2024). *Chai-1: Decoding the molecular interactions of life.* bioRxiv.
- Hebditch, M. et al. (2017). *Protein-Sol: a web tool for predicting protein solubility from sequence.* Bioinformatics, 33(19), 3098–3100.
