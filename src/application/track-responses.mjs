// Трекер откликов hh.ru — только чтение, без ИИ.
//
// Читает состояние каждого отклика, дочитывает последнее сообщение чата и
// признак архива вакансии, пишет всё в data/responses.yaml. Ни одного
// действия, меняющего состояние на hh.ru: ни отказов, ни архивирования, ни
// отметок «прочитано». Это самая безопасная часть системы, такой она и
// остаётся — список `actions` у отклика (decline, trash, feedback) мы видим,
// но не трогаем.
//
// Ради чего он вообще существует: приглашение, замеченное на четвёртый день,
// чаще всего уже протухло. Поэтому переход отклика в `interview` — единственное
// событие всей воронки, о котором система обязана сказать вслух.

import { clientFromStored, SessionExpired, ORIGIN, notifySessionDead } from "../adapters/hh/api.mjs";
import { negotiationRows, negotiationCounters } from "../adapters/hh/negotiations-page.mjs";
import { vacancyBranch } from "../adapters/hh/vacancy-page.mjs";
import { readChats } from "../adapters/hh/chat-api.mjs";
import { readAll, upsert, render, writeAll } from "../adapters/storage/responses.mjs";
import { nowStamp } from "../adapters/storage/registry.mjs";
import { notifyDesktop } from "../adapters/notify/macos.mjs";
import { sendNotification } from "../adapters/notify/telegram.mjs";

// ---------- состояния ----------

/**
 * Состояния hh.ru, они же наши.
 *
 * Прежде здесь стоял словарь из четырёх собственных имён
 * (`invited/rejected/viewed/sent`), и существовал он ровно потому, что hh.ru
 * отдавал русские подписи тегов, а не значения. Теперь отдаёт значения —
 * и промежуточный перевод стал бы третьим местом, где состояние может
 * разойтись с правдой.
 *
 * Три из четырёх подтверждены на 46 откликах аккаунта: RESPONSE 25,
 * DISCARD 17, INTERVIEW 4.
 */
const STATES = {
  RESPONSE: "response",
  DISCARD: "discard",
  DISCARD_BY_APPLICANT: "discard",
  INTERVIEW: "interview",
  HIRED: "hired",
};

/** Состояния, о которых человеку сообщают. Отказы и просмотры — никогда. */
const NOTIFY_STATES = ["interview", "hired"];

/**
 * Слать ли уведомление об этом отклике.
 *
 * Решает ПЕРЕХОД, а не состояние: уведомление по факту наличия `interview`
 * приходило бы каждое утро об одном и том же, и его перестали бы читать —
 * а ради него всё и делается.
 *
 * Первый прогон (`prev === null`) считается переходом и уведомляет: сегодня
 * у аккаунта четыре приглашения, два из которых человек ни разу не видел.
 */
export function shouldNotify(prevState, nextState) {
  if (!NOTIFY_STATES.includes(nextState)) return false;
  return prevState !== nextState;
}

/**
 * Наше состояние по значению `lastState`.
 *
 * Незнакомое значение НЕ сводится к ближайшему по смыслу: hh.ru мог завести
 * статус, которого не было на разведке, и тихо назвать его «ответом» значит
 * соврать. Отдаём как есть и просим вызывающего записать предупреждение.
 *
 * @returns {{state: string, unknown: string|null}}
 */
export function normalizeState(lastState) {
  if (!lastState) return { state: STATES.RESPONSE, unknown: null };
  const known = STATES[lastState];
  if (known) return { state: known, unknown: null };
  return { state: String(lastState).toLowerCase(), unknown: String(lastState) };
}

// ---------- уведомления ----------

/** Ссылка на чат отклика — уведомление без неё бесполезно: текст последнего
 *  сообщения часто оказывается шаблонным напоминанием самого hh.ru. */
const chatUrl = (chatId) => `https://chatik.hh.ru/chat/${chatId}`;

/**
 * Сообщить о приглашении. Best-effort по обоим каналам: сбой доставки не
 * должен менять исход прогона, который свою работу уже сделал.
 */
function notifyInvitation(record) {
  const title = "hh.ru: приглашение";
  const parts = [record.title ?? `вакансия ${record.id}`];
  if (record.company) parts.push(record.company);
  if (record.last_message) parts.push(`«${record.last_message.slice(0, 200)}»`);
  const url = record.chat_id ? chatUrl(record.chat_id) : record.url;
  parts.push(url);

  const body = parts.join(" — ");
  // Ссылка идёт и в тексте, и отдельным параметром: в тексте её видно в
  // Telegram, а параметром она делает клик по баннеру осмысленным — открывает
  // переписку с работодателем вместо приложения-отправителя.
  notifyDesktop(title, body, { url });
  sendNotification(title, body).catch(() => {});
}

// ---------- основной проход ----------

/**
 * @param {{ dryRun?: boolean, log?: (msg: string) => void }} opts
 */
export async function trackResponses({ dryRun = false, log = () => {} } = {}) {
  const known = readAll();
  const seen = new Map(); // то, что прочитано в этом прогоне
  const warnings = [];
  let counters = null;

  let client;
  try {
    ({ client } = clientFromStored());
  } catch (e) {
    if (e instanceof SessionExpired) {
      log(e.message);
      notifySessionDead(e.message);
      return { total: 0, changes: [], byState: {}, counters: null, dryRun, warnings: [], loginRequired: true };
    }
    throw e;
  }

  // Авторизацию спрашиваем до обхода и отдельным сигналом: мёртвая сессия —
  // не «нет откликов», и человек должен узнать о ней сразу.
  if (!(await client.authorized())) {
    const message = "hh.ru не признаёт сессию — нужен вход: ./bin/login.sh";
    log(message);
    notifySessionDead(message);
    return { total: 0, changes: [], byState: {}, counters: null, dryRun, warnings: [], loginRequired: true };
  }

  const topics = new Set(); // дедупликация по id отклика, а не вакансии
  let pages = null;

  for (let pageNum = 0; pages === null || pageNum < pages; pageNum++) {
    const state = await client.getState(`${ORIGIN}/applicant/negotiations`, { page: pageNum });

    if (pageNum === 0) counters = negotiationCounters(state);

    const { rows, pageCount } = negotiationRows(state);
    // Глубину обхода задаёт сервер, а не наш предохранитель: он знает, сколько
    // страниц есть на самом деле.
    if (pages === null) pages = pageCount ?? 1;
    if (!rows.length) break;

    for (const row of rows) {
      if (!row.id) {
        warnings.push(`строка без распознанного id вакансии: «${row.title ?? "без заголовка"}»`);
        continue;
      }
      if (row.topicId && topics.has(row.topicId)) continue;
      if (row.topicId) topics.add(row.topicId);

      if (!row.lastState) {
        warnings.push(`${row.id}: сервер не дал lastState — прежнее состояние сохранено`);
      }
      const { state: normalized, unknown } = normalizeState(row.lastState);
      if (unknown) {
        warnings.push(`${row.id}: незнакомое состояние «${unknown}» — записано как есть`);
      }

      seen.set(row.id, {
        id: row.id,
        title: row.title,
        company: row.company,
        responded_at: row.responded_at,
        // Состояния нет вовсе — прежнее не перетираем (спека: «прежнее
        // состояние сохраняется»).
        state: row.lastState ? normalized : (known.get(row.id)?.state ?? normalized),
        viewed: row.viewed,
        has_new_messages: row.hasNewMessages,
        chat_id: row.chatId,
      });
    }

    log(`стр.${pageNum + 1}: ${rows.length} откликов`);
  }

  // ---------- чаты ----------
  //
  // Только для тех откликов, где есть чат и что-то происходит: тянуть 460
  // чатов ради полного среза незачем.
  const wanted = new Set(
    [...seen.values()]
      .filter((r) => r.chat_id && (NOTIFY_STATES.includes(r.state) || r.has_new_messages))
      .map((r) => r.chat_id),
  );
  if (wanted.size) {
    try {
      const chats = await readChats(client, wanted);
      for (const record of seen.values()) {
        const chat = record.chat_id && chats.get(record.chat_id);
        if (!chat) continue;
        record.last_message = chat.text;
        record.last_message_at = chat.at;
        record.title = record.title ?? chat.title;
        record.company = record.company ?? chat.company;
      }
    } catch (e) {
      // Отдельный хост — его недоступность не должна ронять синхронизацию
      // состояний, которая уже сделана.
      warnings.push(`чаты недоступны (${String(e.message || e).split("\n")[0]}) — состояния синхронизированы без текстов`);
    }
  }

  // ---------- архив вакансий ----------
  //
  // Спрашиваем только там, где ещё не знаем: закрытая вакансия остаётся
  // закрытой, и перечитывать её каждый прогон незачем.
  for (const record of seen.values()) {
    const prev = known.get(record.id);
    if (prev?.archived === true) { record.archived = true; continue; }
    if (record.state !== STATES.RESPONSE || record.viewed) continue;
    try {
      const state = await client.getState(`${ORIGIN}/vacancy/${record.id}`);
      record.archived = vacancyBranch(state)?.status?.archived === true;
    } catch {
      // Карточка недоступна — признак не выставляем, синхронизация идёт дальше.
    }
  }

  // ---------- слияние и переходы ----------

  const checkedAt = nowStamp();
  const merged = new Map(known);
  const changes = [];
  const invitations = [];

  for (const [id, fresh] of seen) {
    const prev = known.get(id);
    const record = upsert(prev, fresh, checkedAt);
    merged.set(id, record);

    const from = prev?.state ?? null;
    if (from !== record.state) changes.push({ id, title: record.title, from, to: record.state });
    if (shouldNotify(from, record.state)) invitations.push(record);
  }

  const finalList = [...merged.values()];
  const byState = {};
  for (const r of finalList) byState[r.state] = (byState[r.state] ?? 0) + 1;

  if (!dryRun) {
    writeAll(finalList);
    for (const record of invitations) notifyInvitation(record);
  } else {
    log("\n--- что было бы записано в data/responses.yaml ---");
    log(render(finalList));
    if (invitations.length) log(`--- ушло бы уведомлений о приглашении: ${invitations.length} ---`);
  }

  log(`\nвсего откликов: ${finalList.length}${dryRun ? " (dry-run, файл не тронут)" : ""}`);
  log(
    "  " +
      Object.entries(byState)
        .map(([s, n]) => `${s}: ${n}`)
        .join(" · "),
  );
  if (counters?.total) {
    log(`  по данным hh.ru: всего ${counters.total.all}, новых ${counters.new?.all ?? 0}`);
  }
  if (changes.length) {
    log(`изменения с прошлой проверки: ${changes.length}`);
    for (const c of changes) log(`  ${c.id} ${c.title ?? ""} — ${c.from ?? "новый"} → ${c.to}`);
  } else {
    log("изменений с прошлой проверки нет");
  }
  if (invitations.length) log(`приглашений, о которых сообщено: ${invitations.length}`);
  for (const w of warnings) log(`внимание: ${w}`);

  return {
    total: finalList.length,
    scanned: seen.size,
    byState,
    counters,
    changes,
    invitations: invitations.map((r) => ({ id: r.id, title: r.title, chat_id: r.chat_id })),
    warnings,
    dryRun,
    // Сюда доходим только с живой сессией: мёртвая отсекается ранним
    // возвратом выше, вместе с уведомлением.
    loginRequired: false,
  };
}
