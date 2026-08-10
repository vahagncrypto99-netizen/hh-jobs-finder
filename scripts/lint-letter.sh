#!/usr/bin/env bash
# Стоп-лист и плотность фактов для сопроводительного письма (без ИИ).
#   ./scripts/lint-letter.sh <файл|->   — проверить один текст
#   ./scripts/lint-letter.sh --registry — проверить все письма реестра
# Коды выхода: 0 — чисто, 1 — есть нарушения.
set -uo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null 2>&1 || { echo "не найден node — запусти ./install.sh"; exit 1; }
exec node app/scripts/lint-letter.mjs "$@"
