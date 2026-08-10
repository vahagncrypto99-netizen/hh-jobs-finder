// Единственный читатель config.yaml.
//
// До этого модуля файл разбирали семь мест, и каждое по-своему решало, что
// делать с отсутствующей секцией. Дефолты, разъехавшиеся между вызывающими, —
// худший вид расхождения: поведение зависит от того, какой скрипт спросил.
// Здесь дефолт задан один раз и для всех.
//
// Домен конфиг не читает: правила получают уже разобранные списки параметром.
// Это граница — она и делает домен проверяемым без файловой системы.

import { readFileSync, existsSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { CONFIG_FILE } from "./paths.mjs";

/** Разобранный config.yaml. Файла нет — пустой объект, а не исключение:
 *  часть инструментов (проверка письма из stdin) работает и без конфига. */
export function loadConfig() {
  if (!existsSync(CONFIG_FILE)) return {};
  return parseYaml(readFileSync(CONFIG_FILE, "utf8")) ?? {};
}

/** Тот же файл, но для сценариев, которым без него нечего делать. */
export function requireConfig() {
  if (!existsSync(CONFIG_FILE)) {
    throw new Error(
      "нет config.yaml — заполни его кнопкой «Set resume…» или из config.yaml.example",
    );
  }
  return loadConfig();
}

// ---------- секции ----------

export const matchingRules = (cfg = loadConfig()) => cfg.matching ?? {};

/** Пре-фильтр включён, пока явно не выключен: у существующих конфигов ключа
 *  нет, и его отсутствие не должно означать «выключено». */
export const prefilterEnabled = (cfg = loadConfig()) => matchingRules(cfg).prefilter !== false;

/** Headless по умолчанию: прогон по расписанию не должен внезапно открывать
 *  окно браузера на экране. Учти при отладке, что headless — более крупный
 *  класс сигналов для антифрода, чем скорость ввода текста. */
export const browserHeadless = (cfg = loadConfig()) => cfg.browser?.headless !== false;

export const humanizeSettings = (cfg = loadConfig()) => ({
  typingDelayMs: cfg.humanize?.typing_delay_ms ?? [30, 120],
  thinkPauseMs: cfg.humanize?.think_pause_ms ?? [500, 1500],
  readPauseSec: cfg.humanize?.read_pause_sec ?? [3, 7],
});

export const customAnswers = (cfg = loadConfig()) => cfg.custom_answers ?? [];

export const telegramSettings = (cfg = loadConfig()) => ({
  botToken: cfg.telegram?.bot_token ?? "",
  chatId: cfg.telegram?.chat_id ?? "",
});

export const letterLimits = (cfg = loadConfig()) => {
  const v = cfg.letter_validation ?? {};
  const [minChars, maxChars] = v.length_range ?? [220, 550];
  return {
    minChars,
    maxChars,
    maxTechPerSentence: v.max_technologies_per_sentence ?? 3,
    maxTechTotal: v.max_technologies ?? 5,
    maxMetrics: v.max_metrics ?? 2,
  };
};

export const searchSettings = (cfg = loadConfig()) => ({
  baseUrl: cfg.search?.base_url,
  filters: cfg.search?.filters ?? {},
  queries: cfg.search?.filters?.text ?? [],
  maxPages: cfg.parsing?.max_pages ?? 10,
  count: cfg.defaults?.count ?? 20,
});
