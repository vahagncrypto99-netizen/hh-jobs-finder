#!/usr/bin/env python3
"""Форматтер stream-json вывода `claude -p` в читаемый лог пайплайна.

Заодно единственное место, где виден сорванный прогон. `claude -p` на обрыве
связи с API печатает «API Error: ...» в транскрипт и выходит с кодом 0 —
launchd такой прогон засчитывает как успешный, хотя не собрано и не отправлено
ничего. Поэтому форматтер сам решает, состоялся прогон или нет, и возвращает
1, если нет: код доходит до launchd через pipefail в bin/hh-snipe-work и
всплывает в `launchctl print` как `last exit code`.
"""
import sys
import json

# Префиксы текста, которыми CLI сообщает о нештатном завершении сессии.
FAILURE_PREFIXES = ("API Error", "Credit balance is too low",
                    "Invalid API key", "OAuth token has expired")

failures = []
saw_result = False


def note(reason):
    """Запомнить причину провала, не прерывая разбор потока."""
    if reason not in failures:
        failures.append(reason)


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        e = json.loads(line)
    except json.JSONDecodeError:
        continue

    t = e.get("type")
    if t == "system" and e.get("subtype") == "init":
        print("[init] headless-сессия запущена", flush=True)
    elif t == "assistant":
        for b in e.get("message", {}).get("content", []):
            if b.get("type") == "text" and b.get("text", "").strip():
                text = b["text"].strip()
                print(text, flush=True)
                if text.startswith(FAILURE_PREFIXES):
                    note(text.splitlines()[0][:160])
            elif b.get("type") == "tool_use":
                name = b.get("name", "?")
                inp = b.get("input", {}) or {}
                brief = ""
                for key in ("subagent_type", "description", "skill", "url",
                            "command", "file_path", "prompt"):
                    if key in inp:
                        val = str(inp[key]).replace("\n", " ")[:110]
                        brief = f" [{key}: {val}]"
                        break
                print(f"  → {name}{brief}", flush=True)
    elif t == "result":
        saw_result = True
        cost = e.get("total_cost_usd") or 0
        subtype = e.get("subtype", "")
        print(f"[done] {subtype} | turns: {e.get('num_turns')} "
              f"| cost: ${cost:.2f}", flush=True)
        if e.get("is_error") or (subtype and subtype != "success"):
            note(f"result: {subtype or 'is_error'}")

if not saw_result:
    # Поток кончился без события result — сессия оборвалась на середине.
    note("поток stream-json оборвался без result")

if failures:
    for reason in failures:
        print(f"[fail] {reason}", flush=True)
    sys.exit(1)
