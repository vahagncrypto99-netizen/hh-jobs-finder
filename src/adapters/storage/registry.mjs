// Единственный читатель и писатель реестра вакансий.
//
// Реестр — журнал: он дописывается в конец и почти никогда не переписывается
// целиком. Отсюда две разные операции с разной ценой ошибки: `append` просто
// добавляет текст, а `rewriteEntry` правит одну запись точечно, не трогая
// соседние. Полный re-dump через YAML-сериализатор здесь запрещён — он
// перелопатил бы блочные скаляры писем и комментарии в шапке файла.
//
// До этого модуля реестр разбирали восемь мест, включая тесты; у каждого была
// своя копия правил «как достать id» и «как дописать без склейки».

import { readFileSync, appendFileSync, writeFileSync, existsSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { REGISTRY_FILE } from "../paths.mjs";

/** Сырой текст реестра. Файла нет — пустая строка, а не исключение: первый
 *  прогон на чистой машине это нормальный сценарий. */
export const readRaw = () => (existsSync(REGISTRY_FILE) ? readFileSync(REGISTRY_FILE, "utf8") : "");

/** Разобранный реестр списком записей. */
export const readAll = () => parseYaml(readRaw()) ?? [];

/**
 * Начало записи в сыром тексте — единственное место, где известен её вид.
 *
 * Кавычки допускаются любые, и это не вольность: YAML законно пишет строку из
 * цифр и двойными, и одинарными, а реестр правят несколько рук — writer
 * пайплайна и разовые скрипты. Пока regex знал только двойные, сторонний проход
 * через `yaml.dump` перевёл все 723 записи в одинарные и молча выключил
 * дедупликацию вместе с точечной правкой статусов: `entryBlocks` находил ноль
 * записей, а `knownIds` возвращал пустое множество — то есть прогон собрал бы
 * заново весь реестр и не смог записать ни одного статуса.
 */
const ID_LINE = /^- id: ["']?(\d+)["']?/gm;

/** id всех известных вакансий — по ним идёт дедупликация между прогонами.
 *  Regex по сырому тексту, а не разбор YAML: файл под 300 КБ, а нужен один
 *  столбец. */
export const knownIds = () =>
  new Set([...readRaw().matchAll(ID_LINE)].map((m) => m[1]));

/** Экранирование строки для YAML в том же виде, в каком реестр писался всегда. */
export const yamlString = (value) =>
  `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** UTC без миллисекунд — тот же вид, в каком реестр хранит `applied_at`. */
export const nowStamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/** Дописать готовые блоки записей в конец файла.
 *  Реестр однажды уже склеился из-за отсутствия перевода строки в конце. */
export function append(blocks) {
  if (!blocks.length) return;
  const existing = readRaw();
  const separator = existing && !existing.endsWith("\n") ? "\n" : "";
  appendFileSync(REGISTRY_FILE, separator + blocks.join("\n"));
}

/** Границы записей в сыром тексте — чтобы править точечно, не переписывая файл. */
export function entryBlocks(text = readRaw()) {
  const starts = [...text.matchAll(ID_LINE)];
  return starts.map((match, i) => ({
    id: match[1],
    start: match.index,
    end: i + 1 < starts.length ? starts[i + 1].index : text.length,
  }));
}

/**
 * Заменить строку `status: <старый>` внутри одной записи на новый статус с
 * дополнительными полями. Возвращает новый текст либо `null`, если запись не
 * нашлась или статус в ней записан не отдельной строкой — молча испортить
 * файл хуже, чем ничего не сделать.
 */
export function rewriteStatus(text, id, { status, fields = {} }) {
  const block = entryBlocks(text).find((b) => b.id === String(id));
  if (!block) return null;

  const body = text.slice(block.start, block.end);
  const replacement = [
    `  status: ${status}`,
    ...Object.entries(fields).map(([key, value]) =>
      value === "" || value == null ? `  ${key}: null` : `  ${key}: ${yamlString(value)}`,
    ),
  ].join("\n");

  const patched = body.replace(/^ {2}status: \w+[^\n]*$/m, replacement);
  if (patched === body) return null;
  return text.slice(0, block.start) + patched + text.slice(block.end);
}

export const writeRaw = (text) => writeFileSync(REGISTRY_FILE, text);

/** Счётчики по статусам — общая метрика для отчётов и тестов. */
export function countByStatus(entries = readAll()) {
  const counts = {};
  for (const v of entries) counts[v.status] = (counts[v.status] ?? 0) + 1;
  return counts;
}
