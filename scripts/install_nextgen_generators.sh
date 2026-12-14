#!/usr/bin/env bash
# =============================================================================
# scripts/install_nextgen_generators.sh
# Installation isolée des moteurs génératifs nouvelle génération pour OptoBind-AI :
#   - BoltzGen  (MIT Jameel Clinic — Python 3.12 isolé, zéro conflit avec DGL 3.10)
#   - BindCraft (Pacesa et al., Nature 2025 — dépôt officiel + env isolé)
#
# Usage (WSL2 / Linux / Google Colab) :
#   bash scripts/install_nextgen_generators.sh --boltzgen
#   bash scripts/install_nextgen_generators.sh --bindcraft
#   bash scripts/install_nextgen_generators.sh --all
# =============================================================================

set -euo pipefail

INSTALL_BOLTZGEN=0
INSTALL_BINDCRAFT=0

if [ $# -eq 0 ]; then
    INSTALL_BOLTZGEN=1
    INSTALL_BINDCRAFT=1
fi

for arg in "$@"; do
    case "$arg" in
        --boltzgen)  INSTALL_BOLTZGEN=1 ;;
        --bindcraft) INSTALL_BINDCRAFT=1 ;;
        --all)       INSTALL_BOLTZGEN=1; INSTALL_BINDCRAFT=1 ;;
        *)
            echo "Option inconnue : $arg (utilisez --boltzgen, --bindcraft ou --all)"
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

if [ "$INSTALL_BOLTZGEN" -eq 1 ]; then
    echo "================================================================"
    echo "  [1/2] Installation isolée de BoltzGen (Python 3.12 + PyPI)"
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
    echo "  [2/2] Installation isolée de BindCraft (Nature 2025)"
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
