# Guide Complet des 73 Métriques d'un Candidat — OptoBind-AI

> **Référence pratique & scientifique (v0.6.0)** pour lire un rapport `report.csv` / `report.xlsx`, comprendre le **sens biologique** de chaque colonne et décider si un candidat est **crédible pour la paillasse** (synthèse ADN Twist / IDT & expression *E. coli*).  
> Toutes les colonnes, formules et seuils ci-dessous sont vérifiés directement dans [reporting.py](optobind_ai/modules/reporting.py), [io_helpers.py](optobind_ai/utils/io_helpers.py), [biophysics.py](optobind_ai/modules/biophysics.py), [validation.py](optobind_ai/modules/validation.py), [boltz2.py](optobind_ai/modules/boltz2.py) et [default.yaml](inputs/configs/default.yaml).

---

## 0. Checklist Express « Feu Vert Paillasse » (30 secondes)

Avant de commander le gène d'un candidat, vérifie ces **8 feux verts** dans cet ordre :

| Priorité | Critère | Colonne CSV | Seuil `PASS` auto | Cible « Or / Paillasse » | Pourquoi c'est décisif |
| :-: | :--- | :--- | :---: | :---: | :--- |
| **1** | **Verdict dur (9 filtres)** | `passed` | `True` | `True` | Aucun défaut fatal (repliement, Cys, Rama, SASA…) |
| **2** | **Repliement fiable** | `plddt_mean` / `plddt_pocket` | `> 90` *(ou `> 85`)* | **`≥ 88`** (poche **`≥ 88`**) | La protéine adopte un fold unique et stable |
| **3** | **Fidélité géométrique** | `rmsd_angstrom` / `motif_rmsd_angstrom` | `< 2.0` / `< 1.5 Å` | **`< 1.5 Å`** / **`< 1.0 Å`** | Le squelette et le site actif cristallin ne dérivent pas |
| **4** | **Consensus orthogonal Boltz-2** | `boltz2_chai_rmsd` / `boltz2_ligand_shift_a` / `boltz2_metal_shift_a` | — | **`< 1.5 Å`** / **`< 2.0 Å`** / **`< 1.5 Å`** | **Tueur de faux positifs** : 2 IA indépendantes placent protéine, ligand et métal au même endroit |
| **5** | **Affinité quantitative** | `boltz2_delta_g_kcal` / `boltz2_kd_um` / `boltz2_bind_prob` | — | **`≤ -8.2 kcal/mol`** (**`< 1 µM`**), `P > 0.70` | Liaison thermodynamique forte et mesurable |
| **6** | **Fluorescence (biosenseur)** | `photophysics_score` / `ligand_burial_pct` | — | **`≥ 65 / 100`** (`twist < 20°`) & **`≥ 75%`** | Fluorophore verrouillé à plat → fort rendement quantique ($\Phi_F$) |
| **7** | **Interrupteur ON/OFF** | `allosteric_switch_score` / `delta_photophysics_on_off` / `selectivity_margin` | — | **`≥ 40 / 100`**, **`ΔPhoto ≥ +25`**, **`Sel > +0.15`** | Brille uniquement avec la cible, éteint sans cible ou avec compétiteur ($\text{Mg}^{2+}$) |
| **8** | **Exprimabilité *E. coli*** | `solubility_score` / `n_steric_clashes` / `n_buns` | `cys = 0`, `liab ≤ 1` | **`> 0.55`**, **`0` clash**, **`≤ 1` BUNS** | Protéine soluble, monomérique, facile à purifier |

---

## 1. Les 9 critères éliminatoires automatiques (`passed = True`)

Dans `ValidationResult.validate()` ([io_helpers.py](optobind_ai/utils/io_helpers.py#L153-L200)), un candidat obtient `passed = True` **uniquement** si ces 9 conditions sont satisfaites simultanément :

| # | Métrique | Clé YAML (`validation.*`) | Colonne CSV | Seuil `default.yaml` | Sens biologique du rejet |
| :-: | :--- | :--- | :--- | :---: | :--- |
| 1 | **pLDDT moyen** | `plddt_threshold` | `plddt_mean` | **`> 90.0`** *(85 en prod large)* | Repliement incertain ou régions désordonnées |
| 2 | **RMSD global $C\alpha$** | `rmsd_threshold` | `rmsd_angstrom` | **`< 2.0 Å`** | La séquence ne se replie pas sur le squelette conçu (*self-consistency*) |
| 3 | **Motif RMSD ($m\text{RMSD}$)** | `motif_rmsd_threshold` | `motif_rmsd_angstrom` | **`< 1.5 Å`** | Le site actif / métal a dérivé par rapport au motif cristallin Cycle 0 |
| 4 | **Cystéines orphelines** | `max_unpaired_cys` | `n_unpaired_cys` | **`≤ 0`** | Thiol libre `-SH` → ponts disulfures intermoléculaires, dimères et agrégation |
| 5 | **% Surface hydrophobe** | `max_hydrophobic_sasa_pct` | `hydrophobic_sasa_pct` | **`≤ 35.0 %`** | Patchs gras exposés à l'eau → corps d'inclusion insolubles dans *E. coli* |
| 6 | **% Boucles (Coil)** | `max_coil_pct` | `coil_pct` | **`≤ 45.0 %`** | Protéine trop molle (*molten globule*), dégradation protéolytique |
| 7 | **Outliers Ramachandran** | `max_ramachandran_outliers_pct` | `ramachandran_outliers_pct` | **`≤ 2.0 %`** | Angles dièdres $(\phi, \psi)$ physiquement interdits / contrainte stérique |
| 8 | **Densité liaisons H** | `min_hbond_density` | `hbond_density` | **`≥ 0.15`** *(si $\Delta\text{SASA}>0$)* | Interface purement hydrophobe « collante » et non spécifique |
| 9 | **Vulnérabilités séquence** | `max_liabilities` | `n_liabilities` | **`≤ 1`** *(0 en strict)* | Motifs chimiques instables (déamidation `NG`, clivage acide `DP`, homopolymères) |

---

## 2. Dictionnaire exhaustif des 73 colonnes (`report.csv` & `report.xlsx`)

### 2.1 Identité, Séquençage MPNN & Physico-chimie primaire (10 colonnes)

Calculés dès le **Module 2** (LigandMPNN / ProteinMPNN + `Bio.SeqUtils.ProtParam`) avant même le GPU Chai-1 :

| Colonne CSV | Sens biologique | Valeur cible |
| :--- | :--- | :---: |
| `run_id` | Identifiant unique de la campagne | — |
| `variant_name` | Nom du candidat (`scaffold_000..099` = Cycle 0 ; `scaffold_101+` = **Auto-Refine** ; `scaffold_201+` = **Switch ON/OFF**) | — |
| `scaffold_index` | Numéro du squelette 3D (`0–99` initial, `101+` affiné Cycle 1, `201+` multi-états ON/OFF) | — |
| `sequence_index` | Numéro de la séquence sur ce squelette (`0` = native filtrée, `1..N` = générées par MPNN) | `≥ 1` |
| `sequence_length` | Nombre d'acides aminés. Trop court (`< 95 AA`) = manque de volume pour 2 poches ; trop long (`> 180 AA`) = expression plus lourde | **`105–135 AA`** (biosenseur) |
| `mpnn_score` | Compatibilité séquence ↔ squelette 3D (LigandMPNN : `overall_confidence` ∈ `[0, 1]`, plus grand = mieux ; ProteinMPNN : `NLL`, plus petit = mieux ; normalisé en NLL `≤ 1.40` par le pré-filtre) | **LigandMPNN `≥ 0.35`** / **NLL `≤ 1.15`** |
| `pi` | Point isoélectrique (pH où la charge nette vaut 0). Proche du pH physiologique (`7.1–7.7`), la protéine précipite | **`< 6.5` ou `> 8.0`** *(idéal `4.8–6.2`)* |
| `charge_ph7` | Charge nette à pH 7.4 : une charge non nulle crée une répulsion électrostatique anti-agrégation | **`\|q\| ≥ 2.0`** *(ex. `-3` à `-8`)* |
| `gravy` | Hydropathicité moyenne (Kyte-Doolittle) : négatif = globalement hydrophile et soluble | **`-0.60` à `-0.10`** |
| `mw_kda` | Poids moléculaire (kDa) utile pour vérifier la bande sur gel SDS-PAGE | `11–18 kDa` (mini-protéine) |

---

### 2.2 Solubilité *E. coli* & Confiance structurale Chai-1 (7 colonnes)

| Colonne CSV | Sens biologique | Seuil / Cible |
| :--- | :--- | :---: |
| `solubility_score` | Score **Protein-Sol** (calculé via API sur le Top 3) prédisant la fraction soluble en *E. coli* BL21 (`0.45` = moyenne *E. coli*) | **`> 0.45`** *(Or : **`> 0.60`**)* |
| `solubility_percent` | Pourcentage de solubilité estimé correspondant à `solubility_score` | **`> 55%`** *(Or : **`> 70%`**)* |
| `plddt_mean` | Confiance locale moyenne de Chai-1 (0–100) sur toute la protéine : mesure la rigidité et la fiabilité du repliement | **`> 85`** *(Or : **`≥ 90`**)* |
| `plddt_pocket` | Confiance locale moyenne **dans la poche active** (motif + résidus à `≤ 6.0 Å` du ligand/métal) | **`> 85`** *(Or : **`≥ 90`**)* |
| `ptm` | *Predicted TM-score* (0–1) : confiance dans l'architecture globale 3D (topologie du fold) | **`> 0.75`** *(Or : **`≥ 0.85`**)* |
| `iptm` | *Interface predicted TM-score* (0–1) : confiance spécifique dans le positionnement relatif protéine ↔ ligand / cible | **`> 0.50`** *(Or : **`≥ 0.75`**)* |
| `pae_inter` | *Predicted Aligned Error* inter-chaînes (Å) : incertitude d'orientation entre la protéine et le ligand/cible | **`< 8.0 Å`** *(Or : **`< 5.0 Å`**)* |

---

### 2.3 Surface, Interface & Interactions non-covalentes (6 colonnes)

| Colonne CSV | Sens biologique | Seuil / Cible |
| :--- | :--- | :---: |
| `sasa` | Surface totale accessible au solvant (Å²), proportionnelle à la taille et compacité de la protéine | ~`5 500–8 000 Å²` (115 AA) |
| `delta_sasa` | Surface enfouie à l'interface ($\Delta\text{SASA}$, Å²) lors de la liaison du ligand ou de la cible | **`≥ 500 Å²`** (petite molécule) / **`≥ 1 000 Å²`** (PPI) |
| `hydrophobic_sasa_pct` | Part de la surface exposée à l'eau portée par `{V, L, I, F, W, M}`. Trop élevée → agrégation | **`≤ 35.0%`** *(Or : **`≤ 20%`**)* |
| `n_interface_hbonds` | Nombre de liaisons hydrogène (`≤ 3.5 Å`) entre la protéine et le ligand/cible → garantit la **spécificité** | **`≥ 2`** *(Or : **`≥ 3–4`**)* |
| `hbond_density` | Liaisons H par `100 Å²` de $\Delta\text{SASA}$ : distingue une vraie reconnaissance moléculaire d'un collage hydrophobe | **`≥ 0.15`** *(Or : **`≥ 0.35`**)* |
| `n_interface_salt_bridges` | Ponts salins électrostatiques (`ASP/GLU ↔ LYS/ARG/HIS ≤ 4.0 Å`) à l'interface protéine-protéine | `≥ 1` en PPI (`0` normal sur ligand neutre) |

---

### 2.4 Chimie des Cystéines, Liabilities & Polaires Enfouis (`BUNS`) (6 colonnes)

| Colonne CSV | Sens biologique | Seuil / Cible |
| :--- | :--- | :---: |
| `n_unpaired_cys` | Nombre de cystéines libres (ni coordonnées à un métal, ni engagées dans un pont disulfure `1.8–2.5 Å`) | **`0`** (tolérance zéro) |
| `unpaired_cys_details` | Position et exposition des cystéines libres (ex. `C14(exp:29Å²)`) | `-` |
| `n_liabilities` | Nombre de motifs chimiquement fragiles (`NG/NS` déamidation, `DG/DS` isomérisation, `DP` clivage acide, `N[^P][ST]` N-glycosylation, homopolymère `≥ 4`) | **`≤ 1`** *(Or : **`0`**)* |
| `liabilities_details` | Liste exacte et position des pièges (ex. `DP(pos:59:acid_cleavage)`) | `-` |
| `n_buns` | **Buried Unsatisfied Polars** : atomes polaires (`N`/`O`) enfouis (`SASA < 2.0 Å²`) **sans aucun partenaire H-bond ni métal**. Chaque BUNS coûte ~`2–4 kcal/mol` de pénalité de désolvatation ! | **`≤ 2`** *(Or : **`0`**, surtout **0 sur le ligand**)* |
| `buns_details` | Atomes BUNS exacts (ex. `ARG35:NE`, `LIG1:O1`) — utilisés directement par **Auto-Refine** pour corriger la séquence | `-` |

---

### 2.5 Photophysique du Fluorophore — Universelle TICT (4 colonnes)

Calculée en `< 1 ms` sur **n'importe quel fluorogène organique** (`DFHBI-1T`, `DFHO`, `HBC`, `HBI`, `TO1`, `Malachite Green`, etc.) sans aucun nom d'atome codé en dur :

| Colonne CSV | Sens biologique | Valeur cible |
| :--- | :--- | :---: |
| `fluorophore_planarity_rmsd` | Écart hors-plan SVD (Å) du cœur conjugué $\text{sp}^2$ (les substituants $\text{sp}^3$ comme `-CH2-CF3` sont exclus auto). Plus il est plat, plus l'émission lumineuse domine | **`< 0.15 Å`** *(Or : **`< 0.10 Å`**)* |
| `fluorophore_twist_deg` | Angle de torsion inter-cycles (`0–90°`) autour du pont méthine. À `< 15°` : fluorophore verrouillé brillant ; à `> 35°` : extinction non-radiative rapide (**TICT**, état sombre) | **`< 20°`** *(Or : **`< 12°`** en Holo ; **`> 40°`** en Apo)* |
| `fluorophore_phenolate_hbonds` | Liaisons H protéine → oxygène/azote terminal du fluorophore (`≤ 3.4 Å`). Stabilise la forme **anionique phénolate** (abaisse le $pK_a$ et augmente la brillance à pH 7.4) | **`≥ 1`** *(Or : **`1–2`**)* |
| `photophysics_score` | Score synthétique de brillance attendue (**0–100**) : `35% planarité + 30% twist + 20% confinement stérique (≤ 4.5 Å) + 15% H-bonds phénolate` | **`≥ 55 / 100`** *(Or : **`≥ 70 / 100`**)* |

---

### 2.6 Architecture 2D & Stéréochimie Ramachandran (6 colonnes)

| Colonne CSV | Sens biologique | Seuil / Cible |
| :--- | :--- | :---: |
| `helix_pct` | % de résidus en hélice $\alpha$ (runs `≥ 4` AA) | `20–75%` |
| `beta_pct` | % de résidus en feuillet $\beta$ (runs `≥ 2` AA) | `0–55%` |
| `coil_pct` | % de boucles / régions non structurées. Trop élevé → flexibilité excessive et instabilité thermique | **`≤ 45.0%`** *(Or : **`≤ 30%`**)* |
| `ramachandran_outliers_pct` | % de résidus ayant des angles dièdres $(\phi, \psi)$ dans une zone stériquement interdite | **`≤ 2.0%`** *(Or : **`0.0%`**)* |
| `n_ramachandran_outliers` | Nombre absolu d'outliers Ramachandran | **`0`** |
| `ramachandran_details` | Résidus en tension (ex. `GLY28`) — ouverts automatiquement par **Auto-Refine** | `-` |

---

### 2.7 Géométrie 3D, Clashes, Enfouissement & Coordination Métallique (6 colonnes)

| Colonne CSV | Sens biologique | Seuil / Cible |
| :--- | :--- | :---: |
| `rmsd_angstrom` | RMSD $C\alpha$ global (Å) entre le squelette conçu et la structure repliée par Chai-1 (*designability / self-consistency*) | **`< 2.0 Å`** *(Or : **`< 1.2 Å`**)* |
| `motif_rmsd_angstrom` | RMSD $C\alpha$ (Å) **strictement sur les résidus du motif fonctionnel**, toujours ancré sur le **squelette cristallin Cycle 0** (même après Auto-Refine) | **`< 1.5 Å`** *(Or : **`< 0.8 Å`**)* |
| `n_steric_clashes` | Collisions atomiques sévères ($d < 0.6 \times (R_{\text{vdw}}^i + R_{\text{vdw}}^j)$, hors liaisons covalentes, disulfures et coordination des 27 métaux). Malus `-5 pts / clash` | **`0`** *(max toléré `1–2`)* |
| `ligand_burial_pct` | % de la surface du fluorophore/ligand enfouie dans la poche protéique (`1 - SASA_lié / SASA_libre`). Protège de l'eau (extinction de fluorescence) | **`≥ 70%`** *(Or : **`≥ 80%`**)* |
| `n_metal_coord` | Nombre de liaisons de coordination protéine–métal dans le rayon physiologique de l'ion (27 métaux supportés : `Zn²⁺`, `Ca²⁺`, `Mg²⁺`, `Fe²⁺`, etc.) | **`3–4`** ($\text{Zn}^{2+}$ $T_d$) / **`5–6`** ($\text{Ca}^{2+}$ $O_h$) |
| `metal_coord_details` | Détail des atomes coordinateurs et distances (ex. `HIS38(NE2):2.48Å, ASP51(OD2):2.16Å`) | Distances **`1.9–2.5 Å`** ($\text{Zn}^{2+}$) |

---

### 2.8 Validation Différentielle Allostérique ON/OFF & Sélectivité — Module 3bis (12 colonnes)

Exécuté sur le **Top-K** en repliant chaque champion à l'état **OFF (Apo, sans cible)** et en présence d'un **compétiteur physiologique** (ex. $\text{Mg}^{2+}$ face à $\text{Zn}^{2+}$ ou $\text{Ca}^{2+}$) :

| Colonne CSV | Sens biologique | Valeur cible |
| :--- | :--- | :---: |
| `apo_plddt` | Confiance de repliement à l'état **OFF (sans cible)** : la protéine doit rester globalement repliée (pas d'agrégation en Apo) | **`70–90`** |
| `apo_iptm` | Affinité résiduelle pour le fluorophore **sans cible**. Doit être **basse** pour éviter un bruit de fond lumineux | **`< 0.30`** |
| `apo_ligand_burial_pct` | % d'enfouissement du fluorophore sans cible (doit être plus faible qu'en Holo) | **`< 55%`** |
| `apo_photophysics_score` | Score photophysique du fluorophore à l'état **OFF (Apo)** : doit être **faible** (fluorophore tordu en régime sombre TICT) | **`< 30 / 100`** |
| `holo_apo_pocket_rmsd` | Mouvement conformationnel $C\alpha$ de la poche entre Holo (ON) et Apo (OFF) (Å) | **`1.0–2.5 Å`** |
| `delta_burial_pct` | $\text{Burial}_{\text{Holo}} - \text{Burial}_{\text{Apo}}$ (%) : fermeture de la poche induite par la cible | **`> +15%`** *(Or : **`> +25%`**)* |
| `delta_iptm_on_off` | $\text{ipTM}_{\text{Holo}} - \text{ipTM}_{\text{Apo}}$ : gain d'affinité fluorophore en présence de la cible | **`> +0.15`** *(Or : **`> +0.25`**)* |
| `delta_photophysics_on_off` | **$\text{Photo}_{\text{Holo}} - \text{Photo}_{\text{Apo}}$** : contraste TICT direct (plan en Holo vs tordu en Apo). Capte les vrais interrupteurs optiques même à faible déplacement de squelette ! | **`> +20 pts`** *(Or : **`≥ +30 pts`**)* |
| `offtarget_name` | Compétiteur testé (`Mg2+`, `Ca2+`, ou SMILES/SDF utilisateur) | — |
| `offtarget_iptm` | Confiance d'interface sur le compétiteur (doit être faible) | **`< 0.30`** |
| `selectivity_margin` | $\text{ipTM}_{\text{Holo}} - \text{ipTM}_{\text{OffTarget}}$ : préférence pour la vraie cible vs leurre | **`> +0.15`** *(Or : **`> +0.25`**)* |
| `allosteric_switch_score` | Score synthétique ON/OFF & sélectivité (**0–100**) intégrant `ΔBurial (25)`, `ΔipTM (25)`, **`ΔPhoto TICT (25)`**, `PocketΔRMSD (15)` et `Selectivity (20)` | **`≥ 35 / 100`** *(Or : **`≥ 55 / 100`**)* |

---

### 2.9 Validation Orthogonale & Affinité Quantitative **Boltz-2** — Module 3ter (10 colonnes)

Exécuté en **une seule session GPU** (`msa: empty`) sur le **Top-5** avec un modèle 100% indépendant de Chai-1 (MIT **Boltz-2**) :

| Colonne CSV | Sens biologique | Valeur cible |
| :--- | :--- | :---: |
| `boltz2_plddt` | Confiance structurale globale prédite par Boltz-2 (0–100) | **`≥ 85`** |
| `boltz2_iptm` | Confiance d'interface complexe prédite par Boltz-2 (0–1) | **`≥ 0.75`** *(Or : **`≥ 0.85`**)* |
| `boltz2_chai_rmsd` | **RMSD $C\alpha$ protéine entre Chai-1 et Boltz-2 (Å)** : confirme que le fold n'est pas une hallucination d'un modèle unique | **`< 1.8 Å`** *(Or : **`< 1.2 Å`**)* |
| `boltz2_ligand_shift_a` | **Décalage 3D du centroïde du ligand** entre Chai-1 et Boltz-2 après superposition $C\alpha$ (Å). **Filtre anti-hallucination critique** : si `> 4 Å`, les 2 modèles ne placent pas le ligand dans la même poche ! | **`< 2.0 Å`** *(danger si **`> 4.0 Å`**)* |
| `boltz2_metal_shift_a` | **Décalage 3D de l'ion métallique** entre Chai-1 et Boltz-2 après superposition $C\alpha$ (Å). Confirme que les 2 modèles prédisent le même site de coordination | **`< 1.5 Å`** *(danger si **`> 3.0 Å`**)* |
| `boltz2_bind_prob` | Probabilité binaire de liaison (`affinity_probability_binary`, 0–1) : probabilité que la petite molécule lie réellement la protéine | **`≥ 0.60`** *(Or : **`≥ 0.80`**)* |
| `boltz2_affinity_log10_ic50` | Affinité brute Boltz-2 $y \approx \log_{10}(\text{IC}_{50}\text{ en }\mu\text{M})$ *(plus c'est négatif, plus l'affinité est forte : `0` = 1 µM, `-1` = 100 nM, `-2` = 10 nM)* | **`≤ 0.0`** *(Or : **`≤ -0.5`**)* |
| `boltz2_delta_g_kcal` | Énergie libre de liaison estimée à 298.15 K : $\Delta G \approx -1.364 \times (6 - y)$ kcal/mol *(plus négatif = plus stable)* | **`≤ -8.2 kcal/mol`** *(1 µM)* / Or : **`≤ -9.5`** *(100 nM)* |
| `boltz2_kd_um` | Constante de dissociation estimée $K_d \approx 10^y\;\mu\text{M}$ | **`< 5 µM`** *(Or : **`< 1 µM`** / sub-µM)* |
| `boltz2_consensus_score` | Score orthogonal global (**0–100**) pondérant `RMSD Cα (25)`, **`LigΔ (20)`**, **`MetΔ (15)`**, `Conf B2 (20)`, `P(bind) (10)`, `ΔG (10)` avec **malus anti-faux-positif** si `LigΔ > 4 Å` ou `MetΔ > 3 Å` | **`≥ 65 / 100`** *(Or : **`≥ 80 / 100`**)* |

---

### 2.10 Verdict global & Traçabilité fichiers (6 colonnes)

| Colonne CSV | Rôle |
| :--- | :--- |
| `composite_score` | Score global biophysique Chai-1 (**0–100**, formule exacte §3) servant au tri principal |
| `passed` | `True` (les 9 critères durs passent), `False` (validé mais ≥ 1 critère dur échoué), ou `False (Pre-Filter)` |
| `sequence` | Séquence complète en code 1 lettre (prête pour l'onglet **Synthèse ADN**) |
| `scaffold_pdb` | Chemin vers le squelette 3D d'entrée (RFdiffusion / BoltzGen / Auto-Refine) |
| `predicted_pdb` | Chemin vers la structure 3D repliée `pred.pdb` (ou raison du rejet `EXCLUDED: ...`) |
| `fasta_path` | Chemin vers le fichier FASTA généré par LigandMPNN / ProteinMPNN |

---

## 3. Formules exactes des 4 scores synthétiques (0–100)

### 3.1 Score Composite Biophysique (`composite_score` — [io_helpers.py](optobind_ai/utils/io_helpers.py#L125-L152))

$$\text{Score} = \text{cl}_{[0,100]}\!\left(S_{\text{pLDDT}} + S_{\text{poche}} + S_{\text{RMSD}} + S_{\text{inter}} + S_{\text{hydro}} + S_{\text{Rama}} + S_{\text{coil}} - P_{\text{malus}}\right)$$

- $S_{\text{pLDDT}} = 25 \cdot \text{cl}\!\left(\frac{\text{pLDDT} - 50}{45}\right)$
- $S_{\text{poche}} = 15 \cdot \text{cl}\!\left(\frac{\text{pLDDT}_{\text{poche}} - 50}{45}\right) + 10 \cdot \text{cl}(\text{ipTM ou pTM})$
- $S_{\text{RMSD}} = 12 \cdot \text{cl}\!\left(1 - \frac{m\text{RMSD}}{2.5}\right) + 8 \cdot \text{cl}\!\left(1 - \frac{\text{RMSD}}{3.5}\right)$
- $S_{\text{inter}} = 8 \cdot \text{cl}\!\left(\frac{\text{HBD}}{0.40}\right) + 7 \cdot \text{cl}\!\left(\frac{\text{Burial}}{80}\text{ ou }\frac{\Delta\text{SASA}}{600}\right)$
- $S_{\text{hydro}} + S_{\text{Rama}} + S_{\text{coil}} = 5 + 5 + 5 = 15\text{ pts}$
- $P_{\text{malus}} = 5 \cdot N_{\text{clashes}} + 10 \cdot N_{\text{cys}} + 5 \cdot N_{\text{liab}} + 2 \cdot \max(0, N_{\text{BUNS}} - 2)$

### 3.2 Score Photophysique (`photophysics_score` — [biophysics.py](optobind_ai/modules/biophysics.py#L1507-L1680))
`35% planarité (< 0.12 Å) + 30% torsion (< 12°) + 20% confinement cage (≤ 4.5 Å) + 15% H-bonds phénolate (≤ 3.4 Å)`

### 3.3 Score Allostérique ON/OFF (`allosteric_switch_score` — [validation.py](optobind_ai/modules/validation.py#L2234-L2277))
Renormalisé sur 100 selon les composantes disponibles : `25 pts ΔBurial (+30%) + 25 pts ΔipTM (+0.35) + 25 pts ΔPhoto TICT (+35 pts) + 15 pts PocketΔRMSD (2.5 Å × facteur fold Apo) + 20 pts Sélectivité (+0.30)`

### 3.4 Score Consensus Orthogonal Boltz-2 (`boltz2_consensus_score` — [boltz2.py](optobind_ai/modules/boltz2.py#L183-L250))
Renormalisé sur 100 : `25 pts RMSD Cα (< 3.5 Å) + 20 pts LigΔ (< 4.5 Å) + 15 pts MetΔ (< 3.5 Å) + 20 pts Confiance B2 + 10 pts P(bind) + 10 pts ΔG (-5 à -11 kcal/mol)` + **malus multiplicatif anti-faux-positif** si `LigΔ > 4.0 Å` ou `MetΔ > 3.0 Å`.

---

## 4. Exemple concret d'interprétation (Campagne A100 `prod_2cba_autorefine_12`)

Ce cas réel montre **pourquoi les métriques orthogonales `LigΔ / MetΔ` et `ΔPhoto` sont indispensables** :

| Métrique clé | `scaffold_000_seq_08` *(Vrai champion)* | `scaffold_103_seq_02` *(Leurre sans Boltz-2)* | Lecture rapide |
| :--- | :---: | :---: | :--- |
| `passed` / `composite_score` | **`True`** / `70.4` | `True` / `83.8` | En ne regardant que Chai-1, `103_02` semblait meilleur… |
| `plddt_mean` / `rmsd` / `mRMSD` cristallin | `85.5` / `1.93 Å` / **`0.75 Å`** | `91.5` / `1.00 Å` / `2.32 Å` | `000_08` préserve intact le motif cristallin `< 1 Å` |
| `n_metal_coord` ($\text{Zn}^{2+}$) | **`3 liaisons`** (`HIS38, HIS49, ASP51`) | `2 liaisons` | Site $\text{His}_2\text{Asp}$ complet sur `000_08` |
| `boltz2_chai_rmsd` (squelette) | **`1.33 Å`** | `1.21 Å` | Les deux folds protéiques sont validés |
| **`boltz2_metal_shift_a` (`MetΔ`)** | **`0.78 Å`** *(mêmes 3 résidus !)* | **`5.71 Å`** ❌ | **Verdict sans appel** : seul `000_08` a un vrai site $\text{Zn}^{2+}$ consensuel |
| **`boltz2_ligand_shift_a` (`LigΔ`)** | `4.83 Å` ⚠️ | `6.16 Å` ❌ | Indique l'axe à améliorer : fermer davantage la poche `DFHBI-1T` (`< 2 Å`) |
| `photophysics_score` (Holo → Apo → $\text{Mg}^{2+}$) | **`55.5 → 25.9 → 15.9`** (**`ΔPhoto = +29.6`**) | `22.0` (déjà tordu) | Vrai mécanisme TICT ON/OFF et rejet complet du $\text{Mg}^{2+}$ sur `000_08` |
| `solubility_score` (Protein-Sol) | **`0.662` (`76.7%`)** | `0.804` (`92.1%`) | Exprimable soluble dans *E. coli* |

---

## 5. Synthèse ADN optimisée (`optimize_dna_sequence`)

Une fois un candidat validé au vert sur les 8 critères de la checklist §0, l'onglet **Synthèse ADN** d'OptoBind Studio (`POST /api/dna/optimize`, [biophysics.py](optobind_ai/modules/biophysics.py)) génère le gène prêt à commander (Twist / IDT) :
- **Hôtes :** `ecoli` (*E. coli* BL21) ou `human` (*Homo sapiens*), optimisation CAI + `%GC` équilibré.
- **Étiquette N-ter optionnelle :** `His6-TEV` (`MGSSHHHHHHSSGENLYFQG`) + codon STOP.
- **Filtres stricts :** `0` homopolymère $\ge 5$ bases et `0` site de restriction (`BsaI`, `BbsI`, `BsmBI`, `EcoRI`, `BamHI`, `NdeI`, `XhoI`).
