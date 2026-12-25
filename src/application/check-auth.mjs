// Проверка авторизации hh.ru — один HTTP-запрос, без браузера и без ИИ.
//
// Раньше здесь запускался headless Chrome и разбиралась разметка кабинета:
// секунды работы и целый браузер ради булева значения. Причина была в том, что
// адрес /applicant/resumes сам по себе ничего не доказывал — hh.ru отдаёт его и
// разлогиненному, без редиректа на форму входа, — и приходилось искать сигналы
// присутствия в DOM.
//
// Признак нашёлся дешевле: cookie `hhrole`. Замер 07.09.2026 — у анонима
// `anonymous`, у вошедшего соискателя `applicant`, и сервер выставляет её сам на
// любом ответе. Одно значение вместо двух ожиданий разметки.
//
// Заодно это закрывает старую беду, описанную в отчёте о простое: профиль без
// входа и отсутствующий профиль давали один код выхода при разных причинах.
// Теперь причины разные и называются по-разному.
//
// Импортируемый сценарий: код возврата и формат вывода выбирает точка входа,
// здесь — только результат проверки.

import { clientFromStored, SessionExpired, HhRequestError } from "../adapters/hh/api.mjs";

/**
 * @param {{ log?: (msg: string) => void }} [opts]
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function checkAuth({ log = () => {} } = {}) {
  let result;
  try {
    const { client, session } = clientFromStored();
    result = (await client.authorized())
      ? { ok: true, message: "сессия жива (hhrole=applicant)" }
      : {
          ok: false,
          message:
            `hh.ru не признаёт сессию (hhrole=${session.role() ?? "не выдана"}) — ` +
            "нажми «Авторизация» или ./bin/login.sh",
        };
  } catch (e) {
    // Три разные причины отказа, и каждая называется своим именем: отсутствие
    // сессии лечится входом, отказ сети — повтором, всё прочее — разбором.
    if (e instanceof SessionExpired) result = { ok: false, message: e.message };
    else if (e instanceof HhRequestError) result = { ok: false, message: e.message };
    else result = { ok: false, message: `ошибка проверки: ${String(e.message || e).split("\n")[0]}` };
  }

  log(result.message);
  return result;
}
