#!/usr/bin/env bash
# Установка/перезагрузка агента поднятия резюме.
#   ./bin/install-touch-schedule.sh            # поставить (интервал берётся из plist)
#   ./bin/install-touch-schedule.sh --interval=16200
#   ./bin/install-touch-schedule.sh --off      # снять
#
# Агент отдельный от расписания прогона нарочно: прогон стоит запросов к модели,
# поднятие — один HTTP-запрос. Их частоты не обязаны совпадать.
set -euo pipefail

LABEL="com.hh-snipe-work.touch"
DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$DIR/.." && pwd)"
PLIST_SRC="$REPO_ROOT/config/launchd-touch.plist"
PLIST_TEMPLATE="$REPO_ROOT/config/launchd-touch.plist.example"
PLIST_LINK="$HOME/Library/LaunchAgents/${LABEL}.plist"
DOMAIN="gui/$(id -u)"

INTERVAL=""
for a in "$@"; do
  case "$a" in
    --interval=*) INTERVAL="${a#*=}" ;;
    --off)
      launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
      rm -f "$PLIST_LINK"
      echo "OK: $LABEL снят — резюме будет подниматься только на прогоне"
      exit 0 ;;
    *) echo "неизвестный аргумент: $a" >&2; exit 1 ;;
  esac
done

if [[ ! -f "$PLIST_SRC" ]]; then
  [[ -f "$PLIST_TEMPLATE" ]] || { echo "нет ни $PLIST_SRC, ни шаблона $PLIST_TEMPLATE" >&2; exit 1; }
  sed -e "s|__REPO_ROOT__|$REPO_ROOT|g" -e "s|__HOME__|$HOME|g" "$PLIST_TEMPLATE" > "$PLIST_SRC"
  echo "создан $PLIST_SRC из шаблона"
fi

# Интервал живёт в plist и только там: приложение читает его оттуда же, чтобы
# показать, когда резюме поднимут в следующий раз.
if [[ -n "$INTERVAL" ]]; then
  [[ "$INTERVAL" =~ ^[0-9]+$ ]] || { echo "интервал — целое число секунд" >&2; exit 1; }
  /usr/libexec/PlistBuddy -c "Set :StartInterval $INTERVAL" "$PLIST_SRC"
  echo "интервал: $INTERVAL с"
fi

plutil -lint "$PLIST_SRC" >/dev/null

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
ln -sf "$PLIST_SRC" "$PLIST_LINK"
launchctl bootstrap "$DOMAIN" "$PLIST_LINK"

SECS="$(/usr/libexec/PlistBuddy -c "Print :StartInterval" "$PLIST_SRC")"
printf 'OK: %s загружен — поднятие каждые %s ч %s мин\n' \
  "$LABEL" "$(( SECS / 3600 ))" "$(( SECS % 3600 / 60 ))"
launchctl list | grep "$LABEL" || true
