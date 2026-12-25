#!/usr/bin/env bash
# Установка/перезагрузка launchd-задачи hh-snipe-work.
# Реальный plist генерируется из config/launchd.plist.example (пути машины
# подставляются) и в git не попадает. Запускать после правки расписания:
#   ./bin/install-schedule.sh
set -euo pipefail

LABEL="com.hh-snipe-work"
DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$DIR/.." && pwd)"
PLIST_SRC="$REPO_ROOT/config/launchd.plist"
PLIST_TEMPLATE="$REPO_ROOT/config/launchd.plist.example"
PLIST_LINK="$HOME/Library/LaunchAgents/${LABEL}.plist"
DOMAIN="gui/$(id -u)"

# Первый запуск: развернуть шаблон под текущую машину.
if [[ ! -f "$PLIST_SRC" ]]; then
  [[ -f "$PLIST_TEMPLATE" ]] || { echo "нет ни $PLIST_SRC, ни шаблона $PLIST_TEMPLATE" >&2; exit 1; }
  sed -e "s|__REPO_ROOT__|$REPO_ROOT|g" -e "s|__HOME__|$HOME|g" "$PLIST_TEMPLATE" > "$PLIST_SRC"
  echo "создан $PLIST_SRC из шаблона"
fi

plutil -lint "$PLIST_SRC"


# Выгрузить старую версию (если была), обновить symlink, загрузить заново
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
ln -sf "$PLIST_SRC" "$PLIST_LINK"
launchctl bootstrap "$DOMAIN" "$PLIST_LINK"

echo "OK: $LABEL перезагружен (symlink -> $PLIST_SRC)"
launchctl list | grep -E "[[:space:]]${LABEL}$" || true

# --- Догоняющий агент ---------------------------------------------------------
# Ставится вместе с основным и снимается вместе с ним: он исполняет слоты,
# которые основной пропустил из-за отсутствия сети, и в одиночку не нужен.
CATCHUP_LABEL="${LABEL}.catchup"
CATCHUP_SRC="$REPO_ROOT/config/launchd-catchup.plist"
CATCHUP_TEMPLATE="$REPO_ROOT/config/launchd-catchup.plist.example"
CATCHUP_LINK="$HOME/Library/LaunchAgents/${CATCHUP_LABEL}.plist"

if [[ ! -f "$CATCHUP_SRC" && -f "$CATCHUP_TEMPLATE" ]]; then
  sed -e "s|__REPO_ROOT__|$REPO_ROOT|g" -e "s|__HOME__|$HOME|g" "$CATCHUP_TEMPLATE" > "$CATCHUP_SRC"
  echo "создан $CATCHUP_SRC из шаблона"
fi

if [[ -f "$CATCHUP_SRC" ]]; then
  plutil -lint "$CATCHUP_SRC" >/dev/null
  launchctl bootout "$DOMAIN/$CATCHUP_LABEL" 2>/dev/null || true
  ln -sf "$CATCHUP_SRC" "$CATCHUP_LINK"
  launchctl bootstrap "$DOMAIN" "$CATCHUP_LINK"
  echo "OK: $CATCHUP_LABEL перезагружен — догоняет пропущенные слоты каждые 30 мин"
else
  echo "внимание: нет $CATCHUP_TEMPLATE — пропущенные слоты догоняться не будут" >&2
fi

# --- Пробуждение машины к запуску ---------------------------------------------
# launchd не будит Mac ради StartCalendarInterval: если в назначенный час машина
# спала, задача стартует при ближайшем пробуждении — «утренний» прогон приезжает
# вечером. `pmset repeat` заводит повторяющееся событие пробуждения за
# WAKE_LEAD_MIN минут до самого раннего слота расписания.
#
# Ограничение pmset: повторяющееся событие пробуждения ровно одно на систему,
# поэтому при нескольких слотах будим только к первому — остальные отработают,
# если машина к тому моменту не успела уснуть. pmset repeat заменяет расписание
# целиком, так что повторный вызов идемпотентен.
WAKE_LEAD_MIN="${HH_WAKE_LEAD_MIN:-5}"

WAKE_AT="$(python3 - "$PLIST_SRC" "$WAKE_LEAD_MIN" <<'PY' || true
import plistlib, sys

path, lead = sys.argv[1], int(sys.argv[2])
with open(path, "rb") as fh:
    slots = plistlib.load(fh).get("StartCalendarInterval") or []
if isinstance(slots, dict):      # один слот launchd хранит словарём, не списком
    slots = [slots]
minutes = [int(s.get("Hour", 0)) * 60 + int(s.get("Minute", 0))
           for s in slots if "Hour" in s]
if not minutes:                  # расписание «по событию», будить не к чему
    sys.exit(1)
at = (min(minutes) - lead) % (24 * 60)
print(f"{at // 60:02d}:{at % 60:02d}:00")
PY
)"

if [[ -z "$WAKE_AT" ]]; then
  echo "в plist нет StartCalendarInterval — пробуждение не настраиваю"
  exit 0
fi

PMSET_ARGS=(pmset repeat wakeorpoweron MTWRFSU "$WAKE_AT")

if sudo -n true 2>/dev/null; then
  sudo "${PMSET_ARGS[@]}"
  echo "пробуждение: ежедневно в $WAKE_AT (за $WAKE_LEAD_MIN мин до первого слота)"
elif [[ -t 0 ]]; then
  echo "для пробуждения в $WAKE_AT нужен sudo:"
  if sudo "${PMSET_ARGS[@]}"; then
    echo "пробуждение: ежедневно в $WAKE_AT (за $WAKE_LEAD_MIN мин до первого слота)"
  else
    echo "пробуждение НЕ настроено, выполни вручную: sudo ${PMSET_ARGS[*]}" >&2
  fi
else
  # Скрипт вызван из приложения (таб Run → Schedule): tty нет, интерактивный
  # sudo повесил бы UI намертво — печатаем команду и выходим успешно.
  echo "пробуждение НЕ настроено (нет tty для sudo). Выполни вручную:"
  echo "  sudo ${PMSET_ARGS[*]}"
fi
