#!/usr/bin/env bash
# Ручной вход в hh.ru: открывает ОКНО браузера на том же профиле, которым ходит
# пайплайн, и ждёт, пока ты войдёшь. Окно закроется само.
#
# Это единственный скрипт проекта, которому положено показывать окно: пароль
# вводит человек. Все остальные ходят без окна.
#
# Коды выхода: 0 — вход выполнен, 1 — нет.
set -uo pipefail
cd "$(dirname "$0")/.."

command -v node >/dev/null 2>&1 || { echo "LOGIN_FAIL не найден node — запусти ./install.sh"; exit 1; }
[[ -d node_modules/playwright-core ]] || { echo "LOGIN_FAIL нет playwright-core — запусти ./install.sh"; exit 1; }

exec node src/cli/login.mjs "$@"
