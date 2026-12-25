// Состояние резюме на диске — то, что показывает индикатор в приложении.
//
// Зачем файл, если правда есть у hh.ru: индикатор перерисовывается опросом раз в
// две секунды, и ходить за ней в сеть значило бы слать под две тысячи запросов в
// час ради двух чисел, которые меняются раз в сутки. Спрашивает тот, кто и так
// спрашивает — шаг поднятия; приложение только читает файл.
//
// Отсюда важное свойство: файл говорит не «как сейчас», а «что видел последний
// прогон». Поэтому `checked_at` — часть ответа, а не украшение: без него нельзя
// отличить свежие данные от позавчерашних, и индикатор молча врал бы.

import { writeFileSync } from "node:fs";
import { RESUME_STATE_FILE } from "../paths.mjs";

/**
 * Записать то, что hh.ru сказал о резюме.
 *
 * Имена полей — наши и в стиле остальных файлов данных (`responded_at`,
 * `last_message_at`), а не те, что пришли с провода.
 */
export function writeResumeState({ title, updated, nextTouchAt, searchable }) {
  const state = {
    title: title ?? null,
    updated_at: updated ?? null,
    next_touch_at: nextTouchAt ?? null,
    searchable: searchable === true,
    checked_at: Date.now(),
  };
  writeFileSync(RESUME_STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}
