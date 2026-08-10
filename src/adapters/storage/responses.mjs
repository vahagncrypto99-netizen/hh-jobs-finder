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

const yamlString = (value) =>
  `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** Существующие записи по id — пусто, если файла ещё нет (первый прогон). */
export function readAll() {
  if (!existsSync(RESPONSES_FILE)) return new Map();
  const list = parseYaml(readFileSync(RESPONSES_FILE, "utf8")) ?? [];
  return new Map(list.map((r) => [String(r.id), r]));
}

/** Апсерт одной записи: свежие поля перезаписывают прежние; то, чего не
 *  удалось снять в этом скане (title/company/responded_at), наследуется от
 *  прежней записи, если она была. */
export function upsert(prev, fresh, checkedAt) {
  return {
    id: fresh.id,
    url: `https://hh.ru/vacancy/${fresh.id}`,
    title: fresh.title ?? prev?.title ?? null,
    company: fresh.company ?? prev?.company ?? null,
    responded_at: fresh.responded_at ?? prev?.responded_at ?? null,
    state: fresh.state,
    checked_at: checkedAt,
  };
}

function renderEntry(r) {
  return [
    `- id: ${yamlString(r.id)}`,
    `  url: ${r.url}`,
    `  title: ${r.title ? yamlString(r.title) : "null"}`,
    `  company: ${r.company ? yamlString(r.company) : "null"}`,
    `  responded_at: ${r.responded_at ? yamlString(r.responded_at) : "null"}`,
    `  state: ${r.state}`,
    `  checked_at: ${yamlString(r.checked_at)}`,
    "",
  ].join("\n");
}

/** Сериализация всего файла — отдельно от записи на диск, чтобы вызывающий
 *  сценарий мог показать dry-run предпросмотр, не трогая файл. */
export function render(list) {
  const header =
    "# Статусы откликов hh.ru — читает track-responses.mjs со страницы\n" +
    "# /applicant/negotiations. Обновляется целиком на каждом прогоне.\n\n";
  return header + list.map(renderEntry).join("\n");
}

/** Полная перезапись файла, не append — см. комментарий в шапке модуля. */
export function writeAll(list) {
  writeFileSync(RESPONSES_FILE, render(list));
}
