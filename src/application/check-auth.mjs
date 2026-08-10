// Проверка авторизации hh.ru — без ИИ: открываем тот же профиль браузера,
// которым ходит весь пайплайн, и смотрим, отдаёт ли hh.ru страницу резюме.
//
// Импортируемый сценарий: код возврата и формат вывода выбирает точка входа,
// здесь — только результат проверки.

import { launch } from "../adapters/hh/browser.mjs";
import { readAuthState } from "../adapters/hh/resume-page.mjs";

/**
 * @param {{ log?: (msg: string) => void }} [opts]
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function checkAuth({ log = () => {} } = {}) {
  let context, profile;
  try {
    // Headless всегда: это фоновая проверка, а не боевой заход, ей не место на
    // экране пользователя — тем более что config.yaml → browser.headless тут
    // ни при чём, это отдельная быстрая диагностика.
    ({ context, profile } = await launch({ headless: true }));
  } catch (e) {
    const message = String(e.message || e);
    log(message);
    return { ok: false, message };
  }

  try {
    const page = await context.newPage();
    const { loggedIn, hasResume, url } = await readAuthState(page);

    let result;
    if (loggedIn && hasResume) {
      result = { ok: true, message: `резюме доступны (профиль ${profile.name}, ${profile.cookies} cookies)` };
    } else if (loggedIn) {
      result = { ok: true, message: `сессия жива, но список резюме не отрисовался (${url})` };
    } else {
      result = { ok: false, message: "hh.ru редиректит на вход — выполни: claude → /hh:login" };
    }
    log(result.message);
    return result;
  } catch (e) {
    const message = `ошибка проверки: ${String(e.message || e).split("\n")[0]}`;
    log(message);
    return { ok: false, message };
  } finally {
    await context.close().catch(() => {});
  }
}
