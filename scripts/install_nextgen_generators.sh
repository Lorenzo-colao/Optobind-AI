#!/usr/bin/env bash
# =============================================================================
# scripts/install_nextgen_generators.sh
# Installation isolée des moteurs nouvelle génération pour OptoBind-AI :
#   - Boltz-2   (MIT — Validation orthogonale & Affinité ΔG / Kd, Python 3.12 isolé)
#   - BoltzGen  (MIT Jameel Clinic — Diffusion tout-atome multi-ligands, Python 3.12 isolé)
#   - BindCraft (Pacesa et al., Nature 2025 — dépôt officiel + env isolé)
#
# Usage (WSL2 / Linux / Google Colab) :
#   bash scripts/install_nextgen_generators.sh --boltz2
#   bash scripts/install_nextgen_generators.sh --boltzgen
#   bash scripts/install_nextgen_generators.sh --bindcraft
#   bash scripts/install_nextgen_generators.sh --all
# =============================================================================

set -euo pipefail

INSTALL_BOLTZ2=0
INSTALL_BOLTZGEN=0
INSTALL_BINDCRAFT=0

if [ $# -eq 0 ]; then
    INSTALL_BOLTZ2=1
    INSTALL_BOLTZGEN=1
    INSTALL_BINDCRAFT=1
fi

for arg in "$@"; do
    case "$arg" in
        --boltz2)    INSTALL_BOLTZ2=1 ;;
        --boltzgen)  INSTALL_BOLTZGEN=1 ;;
        --bindcraft) INSTALL_BINDCRAFT=1 ;;
        --all)       INSTALL_BOLTZ2=1; INSTALL_BOLTZGEN=1; INSTALL_BINDCRAFT=1 ;;
        *)
            echo "Option inconnue : $arg (utilisez --boltz2, --boltzgen, --bindcraft ou --all)"
            exit 1
            ;;
    esac
done

# Sourcing conda si présent
if ! command -v conda &>/dev/null; then
    for cand in "$HOME/miniconda3" "$HOME/miniforge3" "$HOME/anaconda3" "/opt/conda"; do
        if [ -f "$cand/etc/profile.d/conda.sh" ]; then
            # shellcheck disable=SC1091
            source "$cand/etc/profile.d/conda.sh"
            export PATH="$cand/bin:$PATH"
            break
        fi
    done
fi

if [ "$INSTALL_BOLTZ2" -eq 1 ]; then
    echo "================================================================"
    echo "  [1/3] Installation isolée de Boltz-2 (Affinité ΔG/Kd + Consensus)"
    echo "================================================================"
    if command -v conda &>/dev/null; then
        if ! conda env list | grep -qE '^boltz2\s'; then
            conda create -y -n boltz2 python=3.12
        fi
        conda run -n boltz2 pip install --upgrade pip
        conda run -n boltz2 pip install "boltz[cuda]"
        B2_BIN="$(conda run -n boltz2 which boltz)"
        echo "  ✓ Boltz-2 installé : $B2_BIN"
    else
        PY312="$(command -v python3.12 || command -v python3.11 || true)"
        if [ -z "$PY312" ]; then
            echo "  ✗ Python >= 3.11 requis pour Boltz-2. Installez Miniconda ou python3.12."
            exit 1
        fi
        "$PY312" -m venv /content/boltz2_env
        /content/boltz2_env/bin/pip install --upgrade pip "boltz[cuda]"
        echo "  ✓ Boltz-2 installé : /content/boltz2_env/bin/boltz"
    fi
fi

if [ "$INSTALL_BOLTZGEN" -eq 1 ]; then
    echo "================================================================"
    echo "  [2/3] Installation isolée de BoltzGen (Python 3.12 + PyPI)"
    echo "================================================================"
    if command -v conda &>/dev/null; then
        if ! conda env list | grep -qE '^boltzgen\s'; then
            conda create -y -n boltzgen python=3.12
        fi
        conda run -n boltzgen pip install --upgrade pip
        conda run -n boltzgen pip install boltzgen
        BG_BIN="$(conda run -n boltzgen which boltzgen)"
        echo "  ✓ BoltzGen installé : $BG_BIN"
    else
        # Fallback Google Colab / Linux sans conda (venv isolé)
        PY312="$(command -v python3.12 || command -v python3.11 || true)"
        if [ -z "$PY312" ]; then
            echo "  ✗ Python >= 3.11 requis pour BoltzGen. Installez Miniconda ou python3.12."
            exit 1
        fi
        "$PY312" -m venv /content/boltzgen_env
        /content/boltzgen_env/bin/pip install --upgrade pip boltzgen
        echo "  ✓ BoltzGen installé : /content/boltzgen_env/bin/boltzgen"
    fi
fi

if [ "$INSTALL_BINDCRAFT" -eq 1 ]; then
    echo "================================================================"
    echo "  [3/3] Installation isolée de BindCraft (Nature 2025)"
    echo "================================================================"
    if [ ! -d "BindCraft" ]; then
        git clone --depth 1 https://github.com/martinpacesa/BindCraft.git BindCraft
    fi
    if [ -f "BindCraft/install_bindcraft.sh" ]; then
        echo "  -> Dépôt BindCraft prêt dans ./BindCraft"
        echo "  -> Pour terminer l'installation CUDA/JAX/PyRosetta sur machine GPU :"
        echo "     cd BindCraft && bash install_bindcraft.sh --cuda 12.1 --pkg_manager conda"
    fi
fi

echo "✓ Terminé."
