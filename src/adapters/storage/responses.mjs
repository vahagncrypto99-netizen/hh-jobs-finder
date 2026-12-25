// Единственный читатель и писатель data/responses.yaml.
//
// В отличие от реестра вакансий, этот файл — снимок текущего состояния, а не
// журнал: у записи меняется `state`, а не дописывается новая строка. Апсерт
// по id, полная перезапись файла на каждом прогоне — записей немного и
// блочных скаляров с письмами тут нет, точечный патч, как у реестра
// вакансий, не нужен.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { RESPONSES_FILE } from "../paths.mjs";

/**
 * Строка в двойных кавычках для YAML.
 *
 * Переносы строк экранируются наравне с кавычками и слэшем, и это не
 * перестраховка: текст последнего сообщения чата приходит с настоящими
 * `\n` внутри, и сырой перенос рвёт документ на середине значения — файл
 * перестаёт читаться целиком, вместе со всеми остальными записями.
 */
const yamlString = (value) =>
  `"${String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")}"`;

/** Существующие записи по id — пусто, если файла ещё нет (первый прогон). */
export function readAll() {
  if (!existsSync(RESPONSES_FILE)) return new Map();
  const list = parseYaml(readFileSync(RESPONSES_FILE, "utf8")) ?? [];
  return new Map(list.map((r) => [String(r.id), r]));
}

/** Апсерт одной записи: свежие поля перезаписывают прежние; то, чего не
 *  удалось снять в этом скане (title/company/responded_at), наследуется от
 *  прежней записи, если она была.
 *
 *  Признаки (`viewed`, `has_new_messages`) наследуются иначе, чем текст: у них
 *  `false` — это факт, а не отсутствие данных, поэтому `??` вместо `||` и
 *  наследование только при `undefined`. */
export function upsert(prev, fresh, checkedAt) {
  return {
    id: fresh.id,
    url: `https://hh.ru/vacancy/${fresh.id}`,
    title: fresh.title ?? prev?.title ?? null,
    company: fresh.company ?? prev?.company ?? null,
    responded_at: fresh.responded_at ?? prev?.responded_at ?? null,
    state: fresh.state,
    viewed: fresh.viewed ?? prev?.viewed ?? false,
    has_new_messages: fresh.has_new_messages ?? prev?.has_new_messages ?? false,
    chat_id: fresh.chat_id ?? prev?.chat_id ?? null,
    // Архив читается не у всех откликов (только у тех, где это ещё не
    // известно), поэтому прежнее значение здесь важнее свежего отсутствия.
    archived: fresh.archived ?? prev?.archived ?? null,
    last_message: fresh.last_message ?? prev?.last_message ?? null,
    last_message_at: fresh.last_message_at ?? prev?.last_message_at ?? null,
    checked_at: checkedAt,
  };
}

function renderEntry(r) {
  const lines = [
    `- id: ${yamlString(r.id)}`,
    `  url: ${r.url}`,
    `  title: ${r.title ? yamlString(r.title) : "null"}`,
    `  company: ${r.company ? yamlString(r.company) : "null"}`,
    `  responded_at: ${r.responded_at ? yamlString(r.responded_at) : "null"}`,
    `  state: ${r.state}`,
    `  viewed: ${r.viewed === true}`,
    `  has_new_messages: ${r.has_new_messages === true}`,
    `  chat_id: ${r.chat_id ? yamlString(r.chat_id) : "null"}`,
    `  archived: ${r.archived === null || r.archived === undefined ? "null" : r.archived === true}`,
  ];
  // Текст сообщения пишем только когда он есть: пустая строка в файле
  // выглядела бы как «работодатель прислал пустоту», а это не так.
  if (r.last_message) {
    lines.push(`  last_message: ${yamlString(r.last_message)}`);
    lines.push(`  last_message_at: ${r.last_message_at ? yamlString(r.last_message_at) : "null"}`);
  }
  lines.push(`  checked_at: ${yamlString(r.checked_at)}`, "");
  return lines.join("\n");
}

/** Сериализация всего файла — отдельно от записи на диск, чтобы вызывающий
 *  сценарий мог показать dry-run предпросмотр, не трогая файл. */
export function render(list) {
  const header =
    "# Статусы откликов hh.ru — читает track-responses.mjs со страницы\n" +
    "# /applicant/negotiations. Обновляется целиком на каждом прогоне.\n" +
    "#\n" +
    "# state: response — ждём реакции · discard — отказ · interview — приглашение\n" +
    "#        hired — выход на работу\n" +
    "# viewed — работодатель открыл отклик (независимо от state)\n\n";
  return header + list.map(renderEntry).join("\n");
}

/** Полная перезапись файла, не append — см. комментарий в шапке модуля. */
export function writeAll(list) {
  writeFileSync(RESPONSES_FILE, render(list));
}
