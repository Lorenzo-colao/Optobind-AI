# OptoBind-AI — Plateforme de Design Protéique *De Novo* & Biosenseurs Optiques

> **Statut :** v0.4.0 (Générateurs **BoltzGen / BindCraft / RFdiffusion All-Atom** + **Module 3bis Allostérie ON/OFF & Sélectivité**, OptoBind Studio + Mol\* v5.13.1, Pont Colab GPU, `31/31` tests unitaires PASS)  
> **Branche active :** `main`

**OptoBind-AI** est une plateforme modulaire d'ingénierie protéique *de novo* conçue pour générer, séquencer, pré-filtrer, replier et valider *in silico* des mini-protéines liantes (**sites métalliques** sur 27 ions, **poches de petites molécules**, **binders protéine-protéine**) ainsi que des **biosenseurs optiques allostériques ON/OFF** couplés à un fluorophore (ex. **DFHBI-1T**).

---

## Navigation de la documentation

| Document | Rôle & contenu |
| :--- | :--- |
| **[README.md](README.md)** *(ce fichier)* | Vue d'ensemble, démarrage rapide, commandes exactes, guide de reproductibilité |
| **[ARCHITECTURE.md](ARCHITECTURE.md)** | Carte complète du dépôt, flux inter-modèles (*Data Lineage*), contrats Entrées/Sorties, API REST & patchs runtime |
| **[ETAT_DU_PROJET.md](ETAT_DU_PROJET.md)** | Audit technique exhaustif, état d'avancement réel, bilan des 42 runs, dettes techniques & roadmap priorisée |
| **[GUIDE_METRIQUES_VALIDATION.md](GUIDE_METRIQUES_VALIDATION.md)** | Référence scientifique des métriques biophysiques, Smart Pre-Filter CPU, formule `composite_score` (0–100) et seuils exacts |
| **[validation_metrics.md](validation_metrics.md)** | Spécification concise et structurée (orientée agents & CI) des filtres de validation et de leur ordre d'exécution |
| **[DESIGN.md](DESIGN.md)** | Système de design UI d'**OptoBind Studio** (architecture instrument scientifique, palette OKLCH, Mol\* WebGL2) |

---

## Architecture globale du pipeline

```mermaid
flowchart LR
    S0["0. Target Builder\npdb_builder.py\n(RCSB / AlphaFold / PubChem)"]
    M1["1. Generateur 3D\nBoltzGen / BindCraft / RFdiffusion AA\nscaffolding.py + generators.py"]
    M2["2. Sequence Design\nLigandMPNN / ProteinMPNN\nsequencing.py"]
    PF["2.5. Smart Pre-Filter CPU\nLiabilities / Cys / pI / Top-K\nbiophysics.py"]
    M3["3. Structure Folding\nChai-1 Batch / ESMFold / AF3\nvalidation.py"]
    BP["3.5. Scoring & Solubilite\ncKDTree / SASA / Rama / Protein-Sol\nbiophysics.py + validation.py"]
    M4["4. Reporting & DNA\nreport.csv + report.xlsx + CAI DNA\nreporting.py + OptoBind Studio"]

    S0 -->|"PDB cible + REMARK OPTOBIND\n+ SDF ligand"| M1
    M1 -->|"Scaffolds PDB + .trb"| M2
    M2 -->|"FASTA + ProtParam"| PF
    PF -->|"Top-K sequences qualifiees"| M3
    M3 -->|"pred.pdb / .cif + scores.npz + pae.npy"| BP
    BP -->|"ValidationResult (45 colonnes)"| M4
```

### Capacités clés vérifiées dans le code

- **Constructeur 3D automatisé ([pdb_builder.py](optobind_ai/modules/pdb_builder.py))** : téléchargement direct depuis **RCSB PDB**, **AlphaFold DB** (UniProt) et **PubChem 3D** ; 3 modes d'extraction (`metal_site`, `ligand_pocket` avec sélection pharmacophorique préservant le $\pi$–$\pi$ stacking, `protein_binder`), **Mode Biosenseur** universel avec placement sans clash (`≥ 4.0 Å` bord-à-bord) et bouton **Auto** de distance allostérique, synthèse mathématique des `contigs` multi-boucles à partir des distances $C\alpha$–$C\alpha$.
- **Support universel de 27 ions métalliques ([biophysics.py](optobind_ai/modules/biophysics.py))** : `Zn²⁺`, `Ca²⁺`, `Mg²⁺`, `Fe²⁺/³⁺`, `Cu⁺/²⁺`, `Mn²⁺`, `Ni²⁺`, `Co²⁺`, `Cd²⁺`, `Na⁺`, `K⁺`, `Hg²⁺`, `Pt²⁺`, `Au⁺`, `Mo⁶⁺`, `Sr²⁺`, `Ba²⁺`, `La³⁺`, `Gd³⁺`, `Eu³⁺`, `Tb³⁺`, `Pb²⁺`, `V³⁺`, `W⁶⁺` (donneurs chaînes latérales + oxygènes carbonyles `O`, projection Kabsch SVD pour LigandMPNN, SMILES & contraintes CSV dynamiques pour Chai-1).
- **Séquençage intelligent ([sequencing.py](optobind_ai/modules/sequencing.py))** : routage automatique `detect_optimal_mpnn_model()` entre **LigandMPNN** (session batch GPU `--pdb_path_multi`) et **ProteinMPNN Vanilla**, verrouillage exact du motif (`.trb` → arithmétique → alignement 3D), exclusion des cystéines hors motif (`omit_aa: "C"`).
- **Moteurs génératifs 3D multi-backends ([generators.py](optobind_ai/modules/generators.py), [scaffolding.py](optobind_ai/modules/scaffolding.py))** : routage intelligent (`auto`, `rfdiffusion`, `boltzgen`, `bindcraft`) entre **RFdiffusion All-Atom**, **BoltzGen** (diffusion tout-atome conjointe multi-ligands/métaux, conversion CIF→PDB parallélisée) et **BindCraft** (AF2-Multimer + MPNNsol avec garde VRAM JAX `XLA_PYTHON_CLIENT_PREALLOCATE=false`).
- **Validation haute performance ([validation.py](optobind_ai/modules/validation.py), [boltz2.py](optobind_ai/modules/boltz2.py))** : session batch VRAM persistante **Chai-1** (avec `low_memory=False` sur GPU $\ge 20\text{ Go}$ et TF32), **Module 3bis Allostérie ON/OFF & Sélectivité** en streaming temps réel (Apo vs Holo & compétiteur), **Module 3ter Boltz-2** (validation orthogonale Top-5 `RMSD Chai-1 ↔ Boltz-2` + affinité quantitative $\Delta G / K_d / P_{\text{bind}}$ en 1 session batch GPU avec `msa: empty`), SASA **passe unique atome + résidu** (`ensure_atom_and_residue_sasa`), détecteur vectorisé **BUNS** (`cKDTree`, `0.38 ms`), scoreur **Photophysique Fluorophore** SVD (`0.64 ms`), clashes $O(N \log N)$, solubilité **Protein-Sol** (Top 3), rapport **69 colonnes** CSV/XLSX.
- **Interface Web **OptoBind Studio** ([web/server.py](optobind_ai/web/server.py))** : serveur ASGI Starlette/Uvicorn local (`http://127.0.0.1:8080`), visualiseur 3D **Mol\* v5.13.1** WebGL2 local (sans CDN), pont HTTPS temps réel vers **Google Colab GPU** ([colab_worker.py](optobind_ai/colab_worker.py) + Cloudflare Tunnel), et générateur d'ADN optimisé CAI (*E. coli* BL21 / *Homo sapiens*) sans sites de restriction Golden Gate.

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

### 2. Lancer l'interface Web **OptoBind Studio** (recommandé)

```powershell
cd "c:\Users\colao\Desktop\Projet protéine"
python web_server.py --port 8080 --open-browser
```

Ou double-cliquez sur [lancer_interface_web.bat](lancer_interface_web.bat), puis ouvrez `http://127.0.0.1:8080`.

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
# Résultat vérifié : 31 passed in ~4.1s
```

---

## Arborescence synthétique du dépôt

```text
Projet protéine/
├── orchestrator.py                 # Point d'entrée CLI du pipeline complet (redirection auto Windows → WSL2)
├── build_pdb.py                    # CLI de préparation de cibles PDB (RCSB / AlphaFold / PubChem)
├── web_server.py                   # Lanceur Uvicorn de l'interface Web OptoBind Studio (port 8080)
├── OptoBind_AI_Colab.ipynb         # Notebook Google Colab GPU (17 cellules : setup, bridge 4A, run 4, export 5)
├── setup_env.sh                    # Installation Conda + clonage RFdiffusion/ProteinMPNN/LigandMPNN + poids
├── envs/environment.yaml           # Définition Conda de base (optobind-ai)
├── requirements_rfdiffusion.txt    # Dépendances Python exactes de rf_diffusion_all_atom
├── inputs/
│   ├── configs/default.yaml        # Hyperparamètres RFdiffusion, MPNN, Pre-Filter, Chai-1 et seuils de validation
│   ├── ligands/                    # DFHBI-1T.sdf (suivi) + ligands PubChem téléchargés
│   └── targets/                    # zn2+_site.pdb, zn2+_1a1l_auto.pdb (suivis) + cibles générées + _cache/
├── optobind_ai/
│   ├── colab_worker.py             # Démon HTTP stdlib distant + tunnel Cloudflare (port 8000 sur Colab)
│   ├── modules/                    # Cœur scientifique (pdb_builder, scaffolding, sequencing, biophysics, validation, reporting)
│   ├── utils/                      # config, io_helpers, logger, compat, runner, patcher
│   └── web/                        # Serveur Starlette (server.py) + frontend (index.html, app.js, mol_views.js, styles.css, Mol* v5.13.1)
├── tests/test_pipeline.py          # 28 tests unitaires couvrant config, I/O, dry-run, 27 métaux, biosenseur, MSE, contigs, Chai-1
├── weights/                        # Poids locaux (.gitignored) : RFDiffusionAA (1.34 Go), LigandMPNN (10.5 Mo), ProteinMPNN (6.7 Mo)
├── RFdiffusion/ ProteinMPNN/ LigandMPNN/  # Dépôts tiers clonés (.gitignored)
└── outputs/ & Output google colab/ # Archives des campagnes (.gitignored — 42 runs indexés)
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
