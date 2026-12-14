# Guide Complet des Métriques de Validation — OptoBind-AI

Ce document est la **référence technique et scientifique** pour le pré-filtrage, le scoring et la validation *in silico* des protéines *de novo* et biosenseurs optiques conçus par **OptoBind-AI** (**RFdiffusion All-Atom $\to$ LigandMPNN / ProteinMPNN $\to$ Smart Pre-Filter CPU $\to$ Chai-1 / ESMFold / AF3**).

Chaque formule, colonne et seuil ci-dessous correspond exactement à l'implémentation vérifiée dans [io_helpers.py](optobind_ai/utils/io_helpers.py), [biophysics.py](optobind_ai/modules/biophysics.py), [validation.py](optobind_ai/modules/validation.py), [reporting.py](optobind_ai/modules/reporting.py) et [default.yaml](inputs/configs/default.yaml).

---

## 1. Tableau récapitulatif des métriques et seuils (`default.yaml`)

### 1.1 Les 9 critères éliminatoires de `ValidationResult.validate()`

Un candidat obtient `passed = True` dans [io_helpers.py](optobind_ai/utils/io_helpers.py#L124-L162) si et seulement si les **9 conditions** suivantes sont satisfaites simultanément :

| # | Domaine | Métrique | Clé YAML (`validation.*`) | Colonne CSV/XLSX | Seuil actif (`default.yaml`) | Condition exacte dans le code |
| :-: | :--- | :--- | :--- | :--- | :---: | :--- |
| 1 | **Confiance IA** | **pLDDT Moyen** | `plddt_threshold` | `plddt_mean` | **`> 90.0`** | `plddt_mean > p_thresh` |
| 2 | **Géométrie** | **RMSD Global $C\alpha$** | `rmsd_threshold` | `rmsd_angstrom` | **`< 2.0 Å`** | `rmsd < r_thresh` |
| 3 | **Site Actif** | **Motif RMSD ($m\text{RMSD}$)** | `motif_rmsd_threshold` | `motif_rmsd_angstrom` | **`< 1.5 Å`** | `motif_rmsd < m_thresh` *(si fini)* |
| 4 | **Chimie Cys** | **Cystéines Orphelines** | `max_unpaired_cys` | `n_unpaired_cys` | **`≤ 0`** | `n_unpaired_cys <= max_unpaired_cys` |
| 5 | **Solubilité** | **% Surface Hydrophobe** | `max_hydrophobic_sasa_pct` | `hydrophobic_sasa_pct` | **`≤ 35.0 %`** | `hydrophobic_sasa_pct <= max_hydro` |
| 6 | **Architecture** | **% Boucle (Coil)** | `max_coil_pct` | `coil_pct` | **`≤ 45.0 %`** | `coil_pct <= max_coil_pct` |
| 7 | **Stéréochimie** | **Ramachandran Outliers** | `max_ramachandran_outliers_pct` | `ramachandran_outliers_pct` | **`≤ 2.0 %`** | `ramachandran_outliers_pct <= max_rama` |
| 8 | **Spécificité** | **Densité Liaisons H (HBD)** | `min_hbond_density` | `hbond_density` | **`≥ 0.15`** *(si $\Delta\text{SASA}>0$)* | `hbond_density >= min_hbd` |
| 9 | **Stabilité** | **Sequence Liabilities** | `max_liabilities` | `n_liabilities` | **`≤ 1`** *(0 en strict)* | `n_liabilities <= max_liabilities` |

> [!NOTE]
> Les **clashes stériques** (`n_steric_clashes`) ne sont pas un booléen éliminatoire dans `ValidationResult.validate()`, mais pénalisent fortement le `composite_score` (**`-5.0` points par clash**). Le seuil recommandé avant synthèse reste `n_steric_clashes <= 2` (idéalement `0`).

### 1.2 Métriques informatives & classement (également calculées et exportées)

| Domaine | Métrique | Colonne CSV/XLSX | Repère recommandé | Rôle |
| :--- | :--- | :--- | :---: | :--- |
| **Confiance IA** | pLDDT Poche 3D (`6.0 Å` + motif) | `plddt_pocket` | `> 85.0` | Poids 15 pts dans `composite_score` |
| | pTM (topologie globale) | `ptm` | `> 0.70` | Fallback de `iptm` si monomère |
| | ipTM (interface complexe) | `iptm` | `> 0.70` (`> 0.80` idéal) | Poids 10 pts dans `composite_score` |
| | PAE Interface | `pae_inter` | `< 7.0 Å` (`< 5.0 Å` idéal) | Qualité d'orientation protéine–ligand/cible |
| **Interface** | SASA totale / $\Delta\text{SASA}$ enfouie | `sasa`, `delta_sasa` | $\Delta\text{SASA} \ge 500\text{ Å}^2$ | Taille physique de l'interface |
| | Enfouissement Ligand / Fluorophore | `ligand_burial_pct` | `≥ 75–80 %` (biosenseur) | Verrouillage conformationnel DFHBI-1T |
| | Liaisons H & Ponts salins | `n_interface_hbonds`, `n_interface_salt_bridges` | `≥ 2` H-bonds | Directionnalité et cinétique *on-rate* |
| **Coordination** | Liaisons métal–protéine | `n_metal_coord`, `metal_coord_details` | 4 ($T_d$) ou 6 ($O_h$) | Couvre les **27 ions** de `METAL_ION_SPECS` |
| **Stérique** | Clashes Van der Waals (`0.6 × R_vdw`) | `n_steric_clashes` | `0` (max `2`) | `-5 pts / clash` dans `composite_score` |
| **Physico-chimie** | `mpnn_score`, `pi`, `charge_ph7`, `gravy`, `mw_kda` | Idem | `pI ∉ [7.0, 7.8]`, `GRAVY < 0` | Calculés dès l'Étape 2 (ProtParam) |
| **Expression** | Solubilité *E. coli* (API Protein-Sol) | `solubility_score`, `solubility_percent` | `> 0.45` (`> 50%`) | Annoté automatiquement sur le Top 3 |
| **Classement** | Score composite multi-critères | `composite_score` | `0.0 – 100.0` | Critère de tri principal des rapports |

---

## 2. Smart Pre-Filter Universel (CPU, < 1 ms avant Chai-1)

Implémenté dans `smart_pre_filter_sequences()` ([biophysics.py](optobind_ai/modules/biophysics.py#L261-L419)), ce filtre analytique s'exécute immédiatement après **LigandMPNN / ProteinMPNN** pour éviter d'envoyer des séquences condamnées sur le GPU :

```mermaid
flowchart LR
    IN["Sequences LigandMPNN / ProteinMPNN\n(ex: N scaffolds x 8 seqs)"] --> F1["1. Native seq_00\n(filter_native=true)"]
    F1 --> F2["2. Liabilities\n(n <= max_liabilities=1)"]
    F2 --> F3["3. Parite Cys adaptative\n(cible 27 metaux ou apo)"]
    F3 --> F4["4. Precipitation\n(pI 7.1-7.7 et |q|<0.8)"]
    F4 --> F5["5. Score MPNN normalise NLL\n(NLL <= 1.40)"]
    F5 --> F6["6. Quota Top-K / scaffold\n(top_k_per_scaffold=3)"]
    F6 --> GPU["Inférence 3D Chai-1 (GPU)\n(~75-88% d'economie)"]
```

### Détails clés vérifiés dans le code
- **Normalisation unifiée du score MPNN (`_effective_nll_score`)** :
  - **LigandMPNN** exporte `overall_confidence` $\in (0, 1]$ (plus grand = meilleur) $\Rightarrow$ converti en $\text{NLL} = -\ln(\max(c, 10^{-6}))$.
  - **ProteinMPNN** exporte `global_score` (déjà une NLL, plus petit = meilleur).
- **Règle adaptative universelle des Cystéines** (compatible avec les 27 métaux de `METAL_ION_SPECS`) :
  - Compte `target_cys_count` dans `target_pdb` (ex. `2` pour un doigt de zinc `1A1L` $C_2H_2$, `0` pour un site `Ca²⁺` EF-hand `6JJU` ou un site `Zn²⁺` $His_3$ `2CBA`).
  - Si `target_cys_count > 0` : exige `c_count >= target_cys_count` ET `(c_count - target_cys_count)` pair.
  - Si `target_cys_count == 0` (avec ou sans métal) : exige `c_count` pair (toute Cys *de novo* doit pouvoir former un pont disulfure).
  - *Note :* par défaut `proteinmpnn.omit_aa: "C"` empêche déjà la génération de cystéines hors résidus verrouillés du motif.
- **Traçabilité totale** : les séquences rejetées restent dans `report.csv` / `report.xlsx` avec `passed = "False (Pre-Filter)"` et `predicted_pdb = "EXCLUDED: <raison>"`.

---

## 3. Score Composite Biophysique (`composite_score`, 0–100)

Calculé par `ValidationResult.compute_composite_score()` ([io_helpers.py](optobind_ai/utils/io_helpers.py#L101-L122)) pour classer objectivement tous les candidats validés :

$$\text{Score} = \text{clamp}_{[0,100]}\!\left(S_{\text{pLDDT}} + S_{\text{poche}} + S_{\text{RMSD}} + S_{\text{inter}} + S_{\text{hydro}} + S_{\text{Rama}} + S_{\text{coil}} - P_{\text{pénalités}}\right)$$

| Composante | Poids max | Formule exacte (avec $\text{cl}(x) = \min(1, \max(0, x))$) |
| :--- | :---: | :--- |
| $S_{\text{pLDDT}}$ | **25 pts** | $25 \cdot \text{cl}\!\left(\frac{\text{pLDDT}_{\text{mean}} - 50}{45}\right)$ |
| $S_{\text{poche}}$ | **25 pts** | $15 \cdot \text{cl}\!\left(\frac{\text{pLDDT}_{\text{pocket}} - 50}{45}\right) + 10 \cdot \text{cl}(\text{ipTM si } > 0 \text{ sinon pTM})$ |
| $S_{\text{RMSD}}$ | **20 pts** | $12 \cdot \text{cl}\!\left(1 - \frac{m\text{RMSD}}{2.5}\right) + 8 \cdot \text{cl}\!\left(1 - \frac{\text{RMSD}}{3.5}\right)$ |
| $S_{\text{inter}}$ | **15 pts** | $8 \cdot \text{cl}\!\left(\frac{\text{HBD}}{0.40}\right) + 7 \cdot \text{cl}\!\left(\frac{\text{ligand\_burial\_pct}}{80}\text{ ou }\frac{\Delta\text{SASA}}{600}\right)$ |
| $S_{\text{hydro}}$ | **5 pts** | $5 \cdot \text{cl}\!\left(1 - \frac{\max(0,\; \%\text{Hydro} - 20)}{25}\right)$ |
| $S_{\text{Rama}}$ | **5 pts** | $5 \cdot \text{cl}\!\left(1 - \frac{\%\text{Rama}}{4.0}\right)$ |
| $S_{\text{coil}}$ | **5 pts** | $5 \cdot \text{cl}\!\left(1 - \frac{\max(0,\; \%\text{Coil} - 25)}{35}\right)$ |
| $P_{\text{pénalités}}$ | **Malus** | $-5 \cdot N_{\text{clashes}} - 10 \cdot N_{\text{unpaired\_cys}} - 5 \cdot N_{\text{liabilities}} - 2 \cdot \max(0, N_{\text{BUNS}} - 2)$ |

---

## 4. Algorithmes de calcul détaillés

### 4.1 Confiance IA (`pLDDT`, `pLDDT_pocket`, `pTM`, `ipTM`, `PAE`)
- **Sélection du modèle Chai-1 (`_select_best_chai_model_idx`)** : parcourt `scores.model_idx_*.npz` et sélectionne le modèle maximisant `aggregate_score` (ou `0.8 * iptm + 0.2 * ptm`).
- **`plddt_mean`** : extrait en priorité depuis `scores.model_idx_<best>.json` ou `.npz` (`per_residue_plddt`/`plddt`/`lddt`, remis sur `[0, 100]` si $\le 1$), sinon depuis les B-factors de `pred.pdb`.
- **`plddt_pocket`** : moyenne sur les résidus identifiés par `_find_3d_pocket_residue_indices()` = union des positions du motif (`motif_positions`) et de tout résidu protéique ayant au moins un atome à **$\le 6.0\text{ Å}$** d'un atome `HETATM` (ligand/métal, via `cKDTree`).
- **`pae_inter`** : moyenne des blocs hors-diagonale protéine $\leftrightarrow$ ligand/partenaire de `pae.npy` (ou moitié N-ter $\leftrightarrow$ C-ter si monomère pur).

### 4.2 Géométrie (`RMSD`, `mRMSD`, Clashes `cKDTree`)
- **`rmsd_angstrom` & `motif_rmsd_angstrom`** : superposition SVD de Kabsch sur les $C\alpha$ entre le squelette RFdiffusion et `pred.pdb` (tous les résidus pour `RMSD`, uniquement `motif_positions` résolus via `.trb` / DFS 3D pour `mRMSD`).
- **`n_steric_clashes`** : `scipy.spatial.cKDTree.query_pairs()` en $O(N \log N)$ sur tous les atomes non adjacents ($|\Delta\text{res}| > 1$ sur une même chaîne) avec $d < 0.6 \times (R_{\text{vdw}}^i + R_{\text{vdw}}^j)$ (rayons VdW des **27 métaux** inclus). **Exemptions physiques :**
  - Ponts disulfures légitimes : `CYS SG` – `CYS SG` avec $1.8 \le d \le 2.5\text{ Å}$.
  - Liaisons de coordination métallique : tout métal $\in$ `ALL_METAL_SYMBOLS` – atome `{S, N, O}` avec $1.7 \le d \le \text{cutoff}(\text{métal})$.

### 4.3 Architecture 2D & Ramachandran (pur Python/Biopython, sans `mkdssp`)
Implémenté dans `analyze_secondary_structure_and_ramachandran()` :
- **Hélice $\alpha$ (`helix_pct`)** : runs de $\ge 4$ résidus consécutifs dans $-140^\circ \le \phi \le -30^\circ,\; -90^\circ \le \psi \le -10^\circ$.
- **Brin $\beta$ (`beta_pct`)** : runs de $\ge 2$ résidus consécutifs dans $-180^\circ \le \phi \le -50^\circ,\; \psi \ge 90^\circ \text{ ou } \psi \le -160^\circ$.
- **Ramachandran Outliers** : zones dédiées pour `GLY` (exclusion cœur $|\phi|<20^\circ, |\psi|<20^\circ$), `PRO` ($-110^\circ \le \phi \le -30^\circ, -80^\circ \le \psi \le 190^\circ$) et résidus généraux (bassins $\alpha$, $\beta$ et $\alpha_L$).

### 4.4 Surface, Enfouissement Ligand & Solubilité
- **SASA & $\Delta\text{SASA}$ (`_compute_sasa_and_burial`)** : `Bio.PDB.SASA.ShrakeRupley` en passe unique sur l'objet `Structure` partagé en RAM :
  - `hydrophobic_sasa_pct` = part de la surface protéique portée par `{VAL, LEU, ILE, PHE, TRP, MET}` (seuil éliminatoire `≤ 35.0%`).
  - `ligand_burial_pct` = $(1 - \text{SASA}_{\text{ligand lié}} / \text{SASA}_{\text{ligand isolé}}) \times 100$ (crucial pour verrouiller la rotation non-radiative du DFHBI-1T : viser `≥ 75–80%`).
  - `delta_sasa` = $\sum \text{SASA}_{\text{partenaires isolés}} - \text{SASA}_{\text{complexe}}$ (supporte aussi les monomères liés à un `HETATM` sur une seule chaîne).
- **Protein-Sol (`query_protein_sol`)** : requête HTTP asynchrone (timeout `8 s`, non bloquante) sur le Top 3 final ; `scaled_sol > 0.45` indique une bonne probabilité d'expression soluble dans *E. coli* BL21.

### 4.5 Interface & Coordination Métallique Universelle (27 ions)
- **Liaisons H (`n_interface_hbonds`)** : paires `{N, O, S}` à $\le 3.5\text{ Å}$ entre chaîne protéique et partenaires (`cKDTree`), normalisées par $\text{HBD} = 100 \times N_{\text{hbonds}} / \Delta\text{SASA}$ (seuil `≥ 0.15`).
- **Ponts salins (`n_interface_salt_bridges`)** : `ASP/GLU (OD/OE)` $\leftrightarrow$ `LYS/ARG/HIS (NZ/NH/NE/ND)` à $\le 4.0\text{ Å}$.
- **Coordination métallique (`METAL_ION_SPECS`, 27 ions)** : reconnaît les donneurs chaînes latérales (`CYS SG`, `HIS ND1/NE2`, `ASP OD1/OD2`, `GLU OE1/OE2`, `ASN OD1`, `GLN OE1`, `SER OG`, `THR OG1`, `TYR OH`, `MET SD`) **et** les oxygènes carbonyles du squelette (`O`, essentiels pour `Ca²⁺`/`Mg²⁺`) jusqu'au rayon physiologique du métal (`2.65 Å` Mg²⁺, `2.75 Å` Zn²⁺/Fe²⁺/Cu²⁺, `2.95 Å` Ca²⁺/lanthanides, jusqu'à `3.20 Å` K⁺). Réinjecte automatiquement `LINK` et `CONECT` dans `pred.pdb` via `ensure_metal_coordination_conect()`.

### 4.6 Vulnérabilités chimiques de séquence (`analyze_sequence_liabilities`)

| Motif regex | Risque biochimique | Conséquence *wet-lab* |
| :---: | :--- | :--- |
| `N[GS]` | Déamidation spontanée | Hydrolyse en Asp / iso-Asp, perte d'affinité |
| `D[GS]` | Isomérisation | Distorsion locale du squelette |
| `DP` | Clivage acide | Rupture spontanée de la chaîne à pH $\le 5.5$ |
| `N[^P][ST]` | N-glycosylation | Sucres aberrants en expression eucaryote |
| `([A-Z])\1{3,}` | Homopolymère $\ge 4$ AA | Agrégation / blocage ribosomal |

### 4.7 Polaires enfouis non satisfaits (`BUNS`) & Photophysique Fluorophore (CPU `< 1 ms`)
- **`analyze_buns()` (`0.38 ms`, `cKDTree`)** : réutilise directement la SASA atomique calculée en passe unique par `ensure_atom_and_residue_sasa()`. Détecte tout atome polaire lourd (`N`/`O` de chaîne latérale protéique ou de ligand) enfoui (`SASA < 2.0 Å²`) sans partenaire H-bond (`≤ 3.5 Å`, hors géminaux intra-résidu `< 2.60 Å`) ni ion métallique (`≤ 3.2 Å`). Un excès de BUNS (`> 2`) applique une pénalité de `-2 pts / BUNS` au `composite_score`.
- **`analyze_fluorophore_photophysics()` (`0.64 ms`, SVD NumPy + `cKDTree`)** : quantifie le verrouillage photophysique d'un chromophore conjugué (`FLR`, `HBC`, `HBI`, `DFHBI`, `LIG`, etc.) via :
  - **Planarité globale (`fluorophore_planarity_rmsd`, Å)** : $\sigma_{\min} / \sqrt{N}$ sur le cœur conjugué (cible `< 0.12 Å`).
  - **Torsion inter-cycles (`fluorophore_twist_deg`, 0–90°)** : angle dièdre entre les plans normaux SVD des deux demi-cycles le long de l'axe principal (plan `< 12°`, état sombre TICT `> 35°`).
  - **Stabilisation phénolate (`fluorophore_phenolate_hbonds`)** : donneurs protéiques à `≤ 3.4 Å` des atomes `O` / `N` terminaux.
  - **Score photophysique (`photophysics_score`, 0–100)** : pondération `35% planarité + 30% torsion + 20% confinement stérique (≤ 4.5 Å) + 15% H-bonds phénolate`.

### 4.8 Validation Orthogonale & Affinité Quantitative **Boltz-2** (`optobind_ai/modules/boltz2.py`)
Exécuté en **une seule session batch GPU** sur le **Top-5** (`boltz2.top_k: 5`, `msa: empty` pour les séquences *de novo*) :
- **Consensus structural orthogonal (`boltz2_chai_rmsd`, Å)** : RMSD $C\alpha$ entre la prédiction Chai-1 et la prédiction Boltz-2 (cible `≤ 1.5 Å` + `boltz2_iptm ≥ 0.70` pour éliminer toute hallucination d'un modèle unique).
- **Affinité thermodynamique (298.15 K, $2.303\,RT = 1.364\text{ kcal/mol}$)** à partir de `affinity_pred_value` ($y \approx \log_{10}(\text{IC}_{50}\text{ en }\mu\text{M})$) et `affinity_probability_binary` :
  - $\text{pIC}_{50} = 6 - y$
  - $\Delta G_{\text{bind}} \approx -1.364 \times (6 - y)\text{ kcal/mol}$ (`boltz2_delta_g_kcal`)
  - $K_d \approx 10^y\;\mu\text{M}$ (`boltz2_kd_um`, affiché en `nM` dans OptoBind Studio si $< 1\,\mu\text{M}$)
- **Score synthétique (`boltz2_consensus_score`, 0–100)** : `35% accord RMSD Chai↔B2 + 25% confiance B2 (ipTM/pLDDT) + 20% P(bind) + 20% puissance ΔG` (renormalisé automatiquement s'il n'y a pas de petite molécule organique).

---

## 5. Schéma exact des rapports (`report.csv` & `report.xlsx` — 69 colonnes)

Triés par `(passed == True, composite_score ↓, _rank_nll ↑)` dans [reporting.py](optobind_ai/modules/reporting.py#L30-L100) :

| Groupe | Colonnes exactes |
| :--- | :--- |
| **Identité & MPNN (10)** | `run_id`, `variant_name`, `scaffold_index`, `sequence_index`, `sequence_length`, `mpnn_score`, `pi`, `charge_ph7`, `gravy`, `mw_kda` |
| **Solubilité & Confiance IA (7)** | `solubility_score`, `solubility_percent`, `plddt_mean`, `plddt_pocket`, `ptm`, `iptm`, `pae_inter` |
| **Surface & Interface (6)** | `sasa`, `delta_sasa`, `hydrophobic_sasa_pct`, `n_interface_hbonds`, `hbond_density`, `n_interface_salt_bridges` |
| **Cystéines, Liabilities & BUNS (6)** | `n_unpaired_cys`, `unpaired_cys_details`, `n_liabilities`, `liabilities_details`, `n_buns`, `buns_details` |
| **Photophysique Fluorophore (4)** | `fluorophore_planarity_rmsd`, `fluorophore_twist_deg`, `fluorophore_phenolate_hbonds`, `photophysics_score` |
| **Architecture 2D & Rama (6)** | `helix_pct`, `beta_pct`, `coil_pct`, `ramachandran_outliers_pct`, `n_ramachandran_outliers`, `ramachandran_details` |
| **Géométrie & Métal (6)** | `rmsd_angstrom`, `motif_rmsd_angstrom`, `n_steric_clashes`, `ligand_burial_pct`, `n_metal_coord`, `metal_coord_details` |
| **Allostérie ON/OFF & Sélectivité (10)** | `apo_plddt`, `apo_iptm`, `apo_ligand_burial_pct`, `holo_apo_pocket_rmsd`, `delta_burial_pct`, `delta_iptm_on_off`, `offtarget_name`, `offtarget_iptm`, `selectivity_margin`, `allosteric_switch_score` |
| **Boltz-2 Orthogonal & Affinité (8)** | `boltz2_plddt`, `boltz2_iptm`, `boltz2_chai_rmsd`, `boltz2_bind_prob`, `boltz2_affinity_log10_ic50`, `boltz2_delta_g_kcal`, `boltz2_kd_um`, `boltz2_consensus_score` |
| **Verdict & Traçabilité (6)** | `composite_score`, `passed`, `sequence`, `scaffold_pdb`, `predicted_pdb`, `fasta_path` |

---

## 6. Synthèse ADN optimisée (`optimize_dna_sequence`)

Disponible dans l'onglet **Synthèse ADN** d'OptoBind Studio (`POST /api/dna/optimize`), basée sur [biophysics.py](optobind_ai/modules/biophysics.py#L1301-L1379) :
- **Hôtes supportés :** `ecoli` (*E. coli* BL21) et `human` (*Homo sapiens*), maximisation du CAI avec alternance locale pour équilibrer le `%GC`.
- **Étiquette N-terminale optionnelle :** `His6-TEV` (`MGSSHHHHHHSSGENLYFQG`) + codon STOP (`TAA` / `TGA`).
- **Filtrage strict :** élimination des homopolymères $\ge 5$ bases (`AAAAA`, `GGGGG`, etc.) et des **10 sites de restriction** (`BsaI` fwd/rev, `BbsI` fwd/rev, `BsmBI` fwd/rev, `EcoRI`, `BamHI`, `NdeI`, `XhoI`).

---

## 7. Exemple réel issu des campagnes GPU Colab

Sur la campagne synchronisée `run_1795602518` (test rapide Colab `T=28`, `n=3`, `contigs=auto`, `recycles=1`), le meilleur candidat (`run_1795602518_scaffold_002_seq_08`) illustre comment les métriques diagnostiquent immédiatement l'axe d'amélioration :
- **Points forts :** `hydrophobic_sasa_pct = 8.6%` ($\le 35\%$), `coil_pct = 25.7%` ($\le 45\%$), `n_unpaired_cys = 0`, `n_liabilities = 1` ($\le 1$).
- **Causes du `FAIL` :** `pLDDT = 71.4` ($< 90$), `RMSD = 8.23 Å` ($> 2.0\text{ Å}$), `mRMSD = 5.33 Å` ($> 1.5\text{ Å}$), `n_metal_coord = 2` (sur 4 attendues) — conséquence directe d'une diffusion trop courte (`num_steps = 28` au lieu de `100–200`) et d'un seul recycle Chai-1.

Pour les recommandations complètes de paramétrage production, voir **[ETAT_DU_PROJET.md §4](ETAT_DU_PROJET.md#4-feuille-de-route-technique-priorisée-roadmap)**.
