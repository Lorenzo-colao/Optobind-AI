# État du Projet, Audit Technique & Feuille de Route — OptoBind-AI

> **Audit complet basé sur le code source, l'historique Git et les campagnes réelles sur NVIDIA A100-SXM4-80GB.**  
> **Date de mise à jour :** 15 Décembre 2026  
> **Version :** **v0.6.0** (`main` synchronisée avec `origin/main`)  
> **Suite de tests unitaires :** **`38 / 38` PASS** (`pytest tests/ -q` exécuté sous WSL2 `optobind-ai` en `4.50 s`)

Pour l'architecture détaillée des modules et les API REST, consulter **[ARCHITECTURE.md](ARCHITECTURE.md)**. Pour le dictionnaire complet des **73 métriques** et la checklist paillasse, consulter **[GUIDE_METRIQUES_VALIDATION.md](GUIDE_METRIQUES_VALIDATION.md)**.

---

## 1. Synthèse de l'état d'avancement réel

### 1.1 Matrice de maturité des briques

| Brique / Fonctionnalité | État réel | Preuves vérifiées |
| :--- | :---: | :--- |
| **Constructeur de cibles 3D** (`pdb_builder.py`) : RCSB, AlphaFold DB, PubChem, 3 modes, pharmacophores $\pi$–$\pi$, SMILES canonique embarqué, contigs $C\alpha$–$C\alpha$ | **Opérationnel (GPU prouvé)** | Prouvé en production A100 sur `2CBA` (`Zn²⁺ His3 + DFHBI-1T`) et `1STP` (`Biotine + DFHO` ternaire) + tests unitaires PASS. |
| **Mode Biosenseur universel + bouton `Auto`** (`pdb_builder.py`, `sequencing.py`, `validation.py`, `app.js`) | **Opérationnel (GPU prouvé)** | Validé sur `2CBA + DFHBI-1T` et `1STP Biotine + DFHO` sur Colab A100 ; défaut calibré au *sweet spot* **`105–130 AA`**. |
| **Support universel 27 ions métalliques** (`METAL_ION_SPECS`, Kabsch SVD anti-doublon élémentaire, Chai-1 FASTA & restraints) | **Opérationnel (GPU prouvé)** | Site $\text{Zn}^{2+}$ (`HIS38, HIS49, ASP51`) confirmé à **`0.78 Å`** entre Chai-1 et Boltz-2 sur `prod_2cba_autorefine_12_scaffold_000_seq_08`. |
| **Module 1 : Générateurs 3D (`RFdiffusion AA` + `BoltzGen` + `BindCraft`)** (`scaffolding.py` + `generators.py`) | **Opérationnel (GPU prouvé)** | **RFdiffusion AA** parallélisé jusqu'à **6 workers GPU** sur A100-80Go (~16 Go VRAM) ; **BoltzGen** prouvé sur A100 (`Photo 85/100`, `Kd = 756 nM` en `10m51s`) ; adaptateur **BindCraft** complet avec garde VRAM JAX. |
| **Module 2 : LigandMPNN / ProteinMPNN + Smart Pre-Filter CPU** (`sequencing.py`, `biophysics.py`) | **Opérationnel (GPU prouvé)** | Session batch GPU `--pdb_path_multi`, détection élémentaire anti-doublon `ZN` en Auto-Refine, économie GPU mesurée `75–88%`. |
| **Module 3 : Chai-1 Multi-Workers VRAM persistant** (`validation.py`) | **Opérationnel (GPU prouvé)** | Fix critique `torch.device("cuda")` + cache TorchScript VRAM + mémoïsation ESM-2 + **3 workers parallèles** (`26.4 / 80 Go` VRAM, **`~35 s/complexe`**). |
| **Module 3-Refine : Affinement Itératif Auto-Refine** (`refinement.py`) | **Opérationnel (GPU prouvé)** | Smart Lock Mask ancré sur le motif cristallin Cycle 0 (`motif_reference_pdb`) + ouverture automatique de la coquille fluorophore si `Photo < 65` ou `Burial < 75%` + fallback par squelette. Prouvé en `184.7 s` (`+23 à +32 pts`, clashes `2→0`, BUNS `4→1`). |
| **Module 3bis : Allostérie ON/OFF, Sélectivité & `ΔPhoto` TICT** (`validation.py`) | **Opérationnel (GPU prouvé)** | 3 workers Chai-1 VRAM parallèles (`diffn_steps=100`, `136.7 s` pour 6 états), mesure `apo_photophysics_score` et **`delta_photophysics_on_off`** (`+29.6` capté sur `scaffold_000_seq_08`). |
| **Module 3bis-Switch : Design Multi-États ON/OFF (Holo/Apo)** (`refinement.py`, `orchestrator.py`) | **Opérationnel (tests PASS)** | Déclenché automatiquement si `Switch < 35.0` : ouvre les stabilisateurs Apo (`≤ 4.5 Å`) et le pont allostérique motif↔fluorophore, puis re-valide en Holo + Apo avant Boltz-2. |
| **Module 3ter : Boltz-2 Orthogonal & Affinité $\Delta G / K_d$** (`boltz2.py`) | **Opérationnel (GPU prouvé)** | Session batch GPU unique (`msa: empty`, `TRITON_DEFAULT_FP_FUSION=1`, `2.8 Go` VRAM, `47 s` structures + `70 s` affinités sur Top-5) + filtre anti-hallucination **`boltz2_ligand_shift_a`** (`LigΔ`) et **`boltz2_metal_shift_a`** (`MetΔ`). |
| **Module 4 : Reporting 73 colonnes, Protein-Sol & Export ADN CAI** (`reporting.py`, `biophysics.py`) | **Opérationnel (GPU prouvé)** | Export CSV/XLSX **73 colonnes**, API Protein-Sol Top 3 (`9/9 SOLUBLE`), synthèse ADN sans sites Golden Gate. |
| **OptoBind Studio + Mol\* v5.13.1 + Pont Colab GPU** (`web/server.py`, `colab_worker.py`) | **Opérationnel (prouvé)** | Synchronisation ZIP automatique depuis Colab A100 via Cloudflare Tunnel, suivi temps réel de tous les stages (`refinement`, `allostery`, `boltz2`). |
| **Backends secondaires : ESMFold / AlphaFold 3** | **Optionnels / secondaires** | ESMFold = monomère seul ; AF3 = squelette prêt (poids propriétaires non distribués). Chai-1 + Boltz-2 couvrent 100% des besoins multi-entités. |

---

## 2. Bilan des campagnes réelles sur NVIDIA A100-SXM4-80GB (Décembre 2026)

| Run ID | Backend & Config clé | Cible | Durée | VRAM Chai-1 | Meilleur candidat & métriques clés | `PASS` |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: |
| **`prod_2cba_autorefine_12`** | **RFdiffusion AA** (`4W`, `n=12`, `T=75`, **`105–130 AA`**) + **Chai-1** (`3W`) + **Auto-Refine** + **Allostérie** + **Boltz-2** | `2CBA` $\text{Zn}^{2+}$ $\text{His}_3$ + `DFHBI-1T` | **30m39s** | `26.4 Go` | **`scaffold_000_seq_08`** : `pLDDT 85.5`, `RMSD 1.93 Å`, **`mRMSD 0.75 Å`**, `3 Zn`, `Photo 55.5 → 25.9 (Apo) → 15.9 (Mg²⁺)`, **Boltz-2 `RMSD 1.33 Å`, `MetΔ 0.78 Å`**, `ipTM 0.880`, `Kd 6.19 µM`, `Solub 76.7%` *(+ 2 Auto-Refine `PASS` : `pLDDT 91.5 / 90.5`, `RMSD 1.00 / 0.91 Å`)* | **3** |
| **`audit_1stp_dfho_turbo`** | **RFdiffusion AA** (`4W`, `n=4`, `T=50`, `80–100 AA`) + **Chai-1** (`3W`) | `1STP` `Biotine` + `DFHO` (ternaire) | **16m22s** | `27.2 Go` | `8` complexes ternaires validés en `280 s` (`35 s/complexe`), SMILES Biotine embarqué validé de bout en bout | 0 *(pilote 80–100 AA)* |
| **`audit_boltzgen_vram_test`** | **BoltzGen** (`n=4`, `80–100 AA`) + **Chai-1** + **Boltz-2** | `2CBA` $\text{Zn}^{2+}$ + `DFHBI-1T` | **10m51s** | `9.4 Go` | **`Photo = 85.0/100`**, **`Kd = 756 nM`** (`ΔG = -8.35 kcal/mol`), `pLDDT 87.3`, `Solub 74.6%` | 0 *(pilote 80–100 AA)* |
| **`audit_boltzgen_2cba`** | **RFdiffusion AA** (`n=4`, `80–100 AA`, avant patch VRAM) | `2CBA` $\text{Zn}^{2+}$ + `DFHBI-1T` | 43m40s | `0.7 Go` *(avant fix)* | `pLDDT 88.5`, `RMSD 1.86 Å`, **`Switch 54.8/100`**, **`Sel(Mg²⁺) +0.25`** | 0 *(pilote 80–100 AA)* |

### Enseignements majeurs des tests GPU
1. **Résolution du goulot VRAM Chai-1 (`7854cf1` + `158d65f`)** : la correction de `torch.device("cuda") != torch.device("cuda:0")` + la mise en cache VRAM persistante des 6 modules TorchScript + 3 workers parallèles a fait passer Chai-1 de `0.7 Go` (`73–96 s/seq`) à **`26.4 Go` (`~35 s/complexe`)**.
2. **Déblocage des premiers `PASS` (`105–130 AA` + Auto-Refine)** : passer de `80–100 AA` à `105–130 AA` avec `n = 12` squelettes et **Module 3-Refine** a immédiatement produit **3 candidats `PASS`** dont un vrai site $\text{Zn}^{2+}$ validé de façon orthogonale (`MetΔ = 0.78 Å`) avec switch TICT réel (`Photo 55.5 → 25.9 → 15.9`).
3. **Intégrité scientifique anti-hallucination (`6681a58` + `92c3e33` + `dba1784`)** :
   - Ancrage strict de `mRMSD` sur le squelette cristallin Cycle 0 (`motif_reference_pdb`) pour éviter toute dérive en Auto-Refine.
   - Suppression du doublon `ZN` lors d'Auto-Refine (détection de l'élément en cols 77–78 sur les PDB Chai-1 `LIG C ... ZN`).
   - Ajout de **`boltz2_ligand_shift_a` (`LigΔ`)**, **`boltz2_metal_shift_a` (`MetΔ`)** et **`delta_photophysics_on_off` (`ΔPhoto`)** pour éliminer les faux positifs où le squelette concorde mais pas la pose du ligand.

---

## 3. Feuille de route priorisée (*Roadmap* vers la paillasse)

1. **Campagne production v0.6.0 sur A100 (prochaine exécution)** :
   - Lancer `n_variants = 16–24` en **`115–135 AA`** (comparatif **RFdiffusion 6 workers** vs **BoltzGen**) avec **Auto-Refine (pocket-closing)** + **Module 3bis-Switch (ON/OFF)** + **Boltz-2 (`LigΔ < 2.0 Å`, `MetΔ < 1.5 Å`, `Kd < 1 µM`)**.
   - Objectif : constituer un mini-panel de **5 à 8 candidats `PASS` « Feu Vert Paillasse »** avant commande de gènes synthétiques (Twist / IDT).
2. **Relaxation énergétique rapide optionnelle (OpenMM / Rosetta FastRelax)** :
   - Minimisation locale des chaînes latérales de la poche sur le Top-3 final pour affiner les distances de liaisons H et éliminer le dernier `BUNS` résiduel.
3. **Support multi-ligands explicite pour la photophysique (mode double petite molécule)** :
   - Étiqueter explicitement la chaîne rapporteur (`FLR`) dans Chai-1 afin de garantir que la photophysique score toujours le fluorophore même si une molécule cible organique est plus volumineuse que le fluorogène.
