// Системное уведомление macOS через osascript.
//
// Best-effort: любая причина не показать уведомление — работа не на macOS
// (утилиты osascript просто нет) или сбой самого вызова — гасится одинаково,
// без исключения наружу. Уведомление обслуживает человека, а не пайплайн:
// пропущенный алерт хуже, чем упавший из-за него отклик.

import { execFileSync } from "node:child_process";

/**
 * Показать системное уведомление со звуком.
 *
 * Звук фиксирован ("Sosumi") — единственный сегодняшний вызывающий
 * (`notifyProtection` в hh/browser.mjs) сигнализирует о капче, и уведомление
 * должно быть услышано, даже если терминал свёрнут. Понадобится другой звук
 * другому вызывающему — параметр добавляется сюда, а не обрастает копиями
 * этой функции.
 */
export function notifyDesktop(title, body) {
  try {
    execFileSync("osascript", [
      "-e",
      `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)} sound name "Sosumi"`,
    ]);
  } catch {
    // не-macOS или osascript недоступен/упал — молчим, см. комментарий выше
  }
}
