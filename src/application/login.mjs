// Ручной вход в hh.ru — единственное место в проекте, где открывается окно
// браузера: логин и пароль вводит человек, автоматизировать тут нечего.
//
// Дальше браузер не нужен вовсе. Раньше вход просто оставлял cookies в профиле
// Chrome, и весь пайплайн ходил этим профилем; теперь вход СНИМАЕТ cookies и
// кладёт их в data/session.json, после чего окно закрывается, а работа идёт
// запросами. Профиль браузера перестаёт быть носителем сессии — именно его
// затирание посторонним процессом однажды остановило проект на девять дней.
//
// Импортируемый сценарий: код возврата и формат вывода выбирает точка входа,
// здесь — только результат.

import { launchForLogin, newPage, checkLogin, open } from "../adapters/hh/browser.mjs";
import { readAuthState } from "../adapters/hh/resume-page.mjs";
import { acceptCookies } from "../adapters/hh/session.mjs";
import { probeCookies } from "../adapters/hh/api.mjs";

const LOGIN_URL = "https://hh.ru/account/login";

/** Как часто спрашиваем страницу, вошёл ли человек. */
const POLL_MS = 3_000;

/** Сколько ждём вход. Десять минут — с запасом на СМС-код и смену пароля. */
const DEADLINE_MS = 10 * 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Снять cookies hh.ru из окна входа.
 *
 * Фильтр по домену обязателен: в профиле лежат cookies всех сайтов, куда этим
 * браузером ходили, и отдать их банке значило бы хранить чужое.
 */
async function grabCookies(context) {
  const cookies = await context.cookies();
  return cookies
    .filter((c) => String(c.domain).includes("hh.ru"))
    .map((c) => [c.name, c.value]);
}

/**
 * @param {{ log?: (msg: string) => void, deadlineMs?: number }} [opts]
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function login({ log = () => {}, deadlineMs = DEADLINE_MS } = {}) {
  let context;
  try {
    ({ context } = await launchForLogin());
  } catch (e) {
    const message = String(e.message || e);
    log(message);
    return { ok: false, message };
  }

  try {
    const page = await newPage(context);
    await open(page, LOGIN_URL, { timeout: 60_000 }).catch(() => {});
    log("Окно открыто. Войди в hh.ru — оно закроется само, как только вход пройдёт.");

    const until = Date.now() + deadlineMs;
    while (Date.now() < until) {
      await sleep(POLL_MS);

      // Окно закрыли руками — ждать больше нечего. Файл сессии не трогаем:
      // прежняя сессия, если она была, обязана пережить неудачную попытку.
      if (context.pages().length === 0) {
        const message = "окно закрыто до того, как вход состоялся";
        log(message);
        return { ok: false, message };
      }

      // Страница может быть в середине навигации — тогда evaluate падает, и это
      // не «не вошёл», а «спросили не вовремя». Пробуем на следующем круге.
      const seen = await checkLogin(page).catch(() => null);
      if (!seen?.loggedIn) continue;

      // Подтверждаем разметкой кабинета, прежде чем снимать cookies: снять их с
      // полузагруженной страницы значит записать заведомо неполную банку.
      const state = await readAuthState(page).catch(() => null);
      if (!state?.loggedIn) continue;

      const pairs = await grabCookies(context);
      try {
        // Проверка живым запросом идёт ДО записи. Разметка кабинета говорит, что
        // человек вошёл; она не говорит, что снятых cookies достаточно для
        // работы без браузера — а это разные утверждения.
        await acceptCookies(pairs, probeCookies);
      } catch (e) {
        const message = String(e.message || e);
        log(message);
        return { ok: false, message };
      }

      const message = "вход выполнен, сессия сохранена";
      log(message);
      return { ok: true, message };
    }

    const message = `вход не дождался за ${Math.round(deadlineMs / 60000)} минут`;
    log(message);
    return { ok: false, message };
  } finally {
    await context.close().catch(() => {});
  }
}
