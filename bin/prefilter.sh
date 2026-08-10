#!/usr/bin/env bash
# Детерминированный отсев вакансий по спискам config.yaml — без ИИ.
#   ./bin/prefilter.sh --registry    # вердикты по всему реестру
#   ./bin/prefilter.sh --sweep       # разобрать pending-бэклог
#   ./bin/prefilter.sh --self-test   # калибровка на известных случаях
# Коды выхода: 0 — успех, 1 — ошибка либо провал калибровки.
set -uo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null 2>&1 || { echo "не найден node — запусти ./install.sh"; exit 1; }
exec node src/cli/prefilter.mjs "$@"
