#!/usr/bin/env bash
# Диспетчер тестов. Вызывается из Makefile: make test <сюита>
set -uo pipefail
cd "$(dirname "$0")/.."

SUITE=""
ARGS=()
for a in "$@"; do
  case "$a" in
    --*) ARGS+=("$a") ;;
    *)   [[ -z "$SUITE" ]] && SUITE="$a" || ARGS+=("$a") ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "не найден node — запусти ./install.sh"; exit 1; }
[[ -f data/vacancies-registry.yaml ]] || { echo "нет реестра вакансий — тесты идут на реальных данных, сначала сделай прогон"; exit 1; }

run() { echo; echo "── $1 ──"; node "tests/run-$1.mjs" ${ARGS[@]+"${ARGS[@]}"}; }

case "${SUITE:-all}" in
  lint)     run lint ;;
  letter)   run letter ;;
  ai-check) run ai-check ;;
  all)      run lint; run letter; run ai-check ;;
  history)  node tests/show-history.mjs ${ARGS[@]+"${ARGS[@]}"} ;;
  accept)   node tests/accept.mjs ${ARGS[@]+"${ARGS[@]}"} ;;
  *) echo "неизвестная сюита: $SUITE"; echo "есть: lint | letter | ai-check | all | history | accept"; exit 1 ;;
esac
