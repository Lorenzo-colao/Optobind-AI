@echo off
chcp 65001 > nul
title OptoBind-AI - Pipeline de Design de Biosenseurs Optiques

echo ======================================================================
echo   OptoBind-AI - Pipeline de Design De Novo de Biosenseurs Optiques
echo   Cible: Zn2+  ^|  Fluorophore: DFHBI-1T  ^|  pH: 7.4
echo ======================================================================
echo.

set "WIN_DIR=%~dp0"
if "%WIN_DIR:~-1%"=="\" set "WIN_DIR=%WIN_DIR:~0,-1%"
wsl -d Ubuntu -e bash -c "PROJ_DIR=$(wslpath -a '%WIN_DIR%') && WSL_PY=\"${OPTOBIND_WSL_PYTHON:-}\" && for d in \"$HOME/miniconda3\" \"$HOME/miniforge3\" \"$HOME/anaconda3\" \"/opt/conda\"; do [ -z \"$WSL_PY\" ] && [ -x \"$d/envs/optobind-ai/bin/python\" ] && WSL_PY=\"$d/envs/optobind-ai/bin/python\"; done && WSL_PY=\"${WSL_PY:-python3}\" && ln -sfn \"$PROJ_DIR\" /tmp/optobind_project && cd /tmp/optobind_project && PYTHONIOENCODING=utf-8 \"$WSL_PY\" orchestrator.py %*"

echo.
echo ======================================================================
echo   Execution terminee.
echo ======================================================================
pause
