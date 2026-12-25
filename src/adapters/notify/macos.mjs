// Системное уведомление macOS через osascript.
//
// Best-effort: любая причина не показать уведомление — работа не на macOS
// (утилиты osascript просто нет) или сбой самого вызова — гасится одинаково,
// без исключения наружу. Уведомление обслуживает человека, а не пайплайн:
// пропущенный алерт хуже, чем упавший из-за него отклик.

import { execFileSync } from "node:child_process";

const SOUND = "Sosumi";

/**
 * Показать системное уведомление со звуком.
 *
 * Звук фиксирован ("Sosumi"): уведомления этого проекта сообщают о том, что
 * требует человека — капча, мёртвая сессия, приглашение на собеседование, — и
 * должны быть услышаны при свёрнутом терминале. Понадобится другой звук
 * другому вызывающему — параметр добавляется сюда, а не обрастает копиями
 * этой функции.
 *
 * `url` делает уведомление кликабельным: по клику откроется страница, а не
 * приложение-отправитель.
 */
export function notifyDesktop(title, body, { url } = {}) {
  if (viaNotifier(title, body, url)) return;
  viaOsascript(title, body);
}

/**
 * Через terminal-notifier — если он есть в системе.
 *
 * Зачем он вообще нужен, когда `osascript` уже работает: у уведомления,
 * отправленного через AppleScript, владелец — «Редактор скриптов», и клик по
 * такому уведомлению открывает ЕГО, а не вакансию. Выглядит как поломка
 * приложения, хотя это устройство самого macOS: `display notification` не
 * умеет ни действия, ни ссылки. terminal-notifier — отдельная программа с
 * собственным бандлом, и у неё есть `-open`.
 *
 * @returns {boolean} удалось ли отправить
 */
function viaNotifier(title, body, url) {
  const args = ["-title", title, "-message", body, "-sound", SOUND];
  // Группа — чтобы приглашения не копились стопкой одинаковых баннеров:
  // новое уведомление той же группы заменяет предыдущее.
  if (url) args.push("-open", url, "-group", `hh-${url}`);
  try {
    execFileSync("terminal-notifier", args, { stdio: "ignore" });
    return true;
  } catch {
    // Нет в PATH или не запустился — не беда, ниже обычный путь.
    return false;
  }
}

/** Запасной путь: работает везде, но клик по нему бесполезен. */
function viaOsascript(title, body) {
  try {
    execFileSync("osascript", [
      "-e",
      `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)} sound name "${SOUND}"`,
    ]);
  } catch {
    // не-macOS или osascript недоступен/упал — молчим, см. комментарий выше
  }
}
