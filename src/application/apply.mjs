// Отправка откликов на hh.ru без ИИ — механические сценарии.
//
// Берёт из реестра вакансии со статусом `matched` и готовым письмом и
// откликается одним запросом. Тест работодателя требует осмысленных ответов по
// резюме и уходит агенту как `needs_llm`. Вакансия в архиве или закрытая для
// откликов получает `failed` сразу: разбирать там нечего, и звать на неё агента
// значило бы тратить его ради заведомо пустого результата.
//
// Браузера здесь больше нет. Вместе с ним ушли посимвольный ввод письма и
// имитация чтения вакансии — они маскировали браузер, а HTTP-клиент печатать не
// умеет вовсе. Паузы МЕЖДУ откликами остались: темп виден со стороны и в
// запросах ровно так же, как в кликах.
//
// Что изменилось в поведении, кроме транспорта: тест работодателя теперь
// распознаётся ДО отправки, а не после клика посреди сценария. Обратная сторона
// — форму теста мы больше не заполняем сами по `custom_answers`: ручки для её
// отправки у API не нашлось, а писать её вслепую хуже, чем отдать агенту.
// Правила `custom_answers` и `src/domain/answers.mjs` при этом сохранены — они
// нужны агенту, который такую вакансию разбирает.
//
// Без `live: true` ничего не отправляется: функция только проверяет, что отклик
// возможен, — защита от случайной массовой рассылки.

import {
  clientFromStored,
  SessionExpired,
  HhRequestError,
  ProtectionDetected,
  notifyProtection,
  notifySessionDead,
} from "../adapters/hh/api.mjs";
import { readVacancyState, checkResponseType, submitResponse } from "../adapters/hh/apply-page.mjs";
import { readResumes, pickResume } from "../adapters/hh/resume-page.mjs";
import { requireConfig } from "../adapters/config.mjs";
import { readAll, readRaw, rewriteStatus, writeRaw } from "../adapters/storage/registry.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- реестр ----------

/** Заменить статус (и приложить деталь) у одной записи реестра точечно —
 *  не трогая соседние записи и блочные скаляры писем. */
function setStatus(id, status, detail) {
  const text = readRaw();
  const patched = rewriteStatus(text, id, {
    status,
    fields: detail ? { apply_detail: detail } : {},
  });
  if (patched == null) return false;
  writeRaw(patched);
  return true;
}

// ---------- один отклик ----------

/**
 * Один отклик. Возвращает {status, detail}.
 *
 * Порядок проверок — от самых дешёвых и окончательных к дорогим: всё, что
 * решается одним прочитанным состоянием вакансии, решается до единого
 * изменяющего запроса.
 */
async function applyToVacancy(client, vacancy, resumeHash, live) {
  const state = await readVacancyState(client, vacancy.id);

  if (state.alreadyApplied) {
    return { status: "applied", detail: "отклик уже был" };
  }

  if (state.archived) {
    // Ранее отправленный отклик на архивной вакансии узнаём по реестру: сама
    // страница про него уже не говорит, и живой `applied` не должен
    // превратиться в `failed`.
    return vacancy.status === "applied"
      ? { status: "applied", detail: "вакансия в архиве, отклик был отправлен ранее" }
      : { status: "failed", detail: "вакансия в архиве — откликнуться нельзя" };
  }

  if (state.responseImpossible) {
    return { status: "failed", detail: "hh.ru не разрешает отклик на эту вакансию" };
  }

  if (state.hasTest) {
    return { status: "needs_llm", detail: "тест работодателя — нужен агент" };
  }

  const letter = vacancy.letter ?? "";
  if (state.letterMaxLength && letter.length > state.letterMaxLength) {
    return {
      status: "failed",
      detail: `письмо длиннее допустимого: ${letter.length} против ${state.letterMaxLength}`,
    };
  }

  if (!live) {
    return { status: "dry_run_ok", detail: "отклик возможен; в боевом режиме ушло бы письмо" };
  }

  // Сценарий назначает hh.ru. Нас интересует одно: не оказался ли он тестом,
  // которого не было видно в состоянии вакансии.
  const type = await checkResponseType(client, vacancy.id).catch(() => null);
  if (type && String(type).toLowerCase().includes("test")) {
    return { status: "needs_llm", detail: `hh.ru назначил сценарий «${type}» — нужен агент` };
  }

  const sent = await submitResponse(client, {
    vacancyId: vacancy.id,
    resumeHash,
    letter,
  });
  if (!sent.ok) return { status: "failed", detail: sent.detail };

  // Подтверждение — не код ответа, а состояние вакансии после отправки.
  const after = await readVacancyState(client, vacancy.id).catch(() => null);
  if (after && !after.alreadyApplied) {
    return { status: "failed", detail: "hh.ru принял запрос, но отклик на вакансии не появился" };
  }
  return { status: "applied", detail: sent.detail };
}

// ---------- основной проход ----------

/**
 * @param {{
 *   live?: boolean,
 *   limit?: number,
 *   id?: string|number,
 *   log?: (msg: string) => void,
 * }} opts
 */
export async function applyToVacancies({ live = false, limit, id, log = () => {} } = {}) {
  const registry = readAll();
  const queue = registry
    .filter((v) => (id ? String(v.id) === String(id) : v.status === "matched" && v.letter))
    .slice(0, limit ?? Infinity);

  const empty = {
    applied: 0, needsLlm: [], failed: [], results: [], dryRun: !live,
    warnings: [], loginRequired: false, protectionDetected: false,
  };

  if (!queue.length) {
    log("нечего отправлять");
    return empty;
  }

  const cfg = requireConfig();
  const [minPause, maxPause] = cfg.pause_between_applies_sec ?? [5, 15];

  let client;
  let resumeHash;
  try {
    ({ client } = clientFromStored());
    // Резюме читается один раз на прогон: внутри прогона оно не меняется, а
    // отклик без верного хеша ушёл бы от чужого имени.
    resumeHash = pickResume(await readResumes(client), cfg.resume_title).hash;
  } catch (e) {
    if (e instanceof SessionExpired) {
      log(e.message);
      notifySessionDead(e.message);
      return { ...empty, loginRequired: true };
    }
    throw e;
  }

  log(`резюме: ${resumeHash}${live ? "" : " · DRY-RUN, отклики не отправляются"}`);

  const results = [];
  const warnings = [];
  let loginRequired = false;
  let protectionDetected = false;

  for (const [i, vacancy] of queue.entries()) {
    let r;
    try {
      r = await applyToVacancy(client, vacancy, resumeHash, live);
    } catch (e) {
      // Капча — сигнал «сбавь темп» для всей сессии, а не для одной вакансии:
      // продолжать с уже отмеченной сессии значит углублять проблему.
      if (e instanceof ProtectionDetected) {
        protectionDetected = true;
        warnings.push(`обнаружена защита hh.ru — ${e.message}`);
        notifyProtection(e.message);
        break;
      }
      // Отказ площадки по одной вакансии не должен ронять очередь: остальные
      // записи к нему отношения не имеют.
      if (e instanceof HhRequestError) {
        r = { status: "failed", detail: e.message };
      } else {
        throw e;
      }
    }

    // Сессия могла умереть посреди прогона — это состояние всей очереди, а не
    // одной записи. Судим только по явному «аноним»: отсутствие роли значит
    // «сервер о ней не говорил», а не «сессии нет».
    if (client.sessionExpired()) {
      const message = "сессия hh.ru перестала действовать посреди прогона — нужен вход: ./bin/login.sh";
      loginRequired = true;
      warnings.push(message);
      notifySessionDead(message);
      break;
    }

    log(`${vacancy.id} ${vacancy.title ?? ""} → ${r.status}: ${r.detail}`);
    results.push({ id: vacancy.id, title: vacancy.title ?? null, status: r.status, detail: r.detail });

    if (live && (r.status === "applied" || r.status === "failed")) {
      const ok = setStatus(vacancy.id, r.status, r.detail);
      if (!ok) warnings.push(`${vacancy.id}: не удалось точечно обновить статус в реестре`);
    }

    if (i < queue.length - 1) {
      const pause = minPause + Math.random() * (maxPause - minPause);
      await sleep(pause * 1000);
    }
  }

  const applied = results.filter((r) => r.status === "applied").length;
  const needsLlm = results.filter((r) => r.status === "needs_llm").map((r) => ({ id: r.id, detail: r.detail }));
  const failed = results.filter((r) => r.status === "failed").map((r) => ({ id: r.id, detail: r.detail }));

  log(`\nотправлено: ${applied} · передать агенту: ${needsLlm.length} · ошибок: ${failed.length}`);

  return { applied, needsLlm, failed, results, dryRun: !live, warnings, loginRequired, protectionDetected };
}
