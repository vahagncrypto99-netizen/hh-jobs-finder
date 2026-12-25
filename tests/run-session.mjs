#!/usr/bin/env node
// Сюита сессии и разбора ответов hh.ru — без сети.
//
// Три вещи здесь не проверить ничем другим, и каждая уже стоила простоя или
// могла его стоить:
//
//   1. Разбор `HH-Lux-InitialState`. Реестр наполняется из него целиком, а
//      ошибка в одном поле выглядит как «вакансия странная», а не как поломка.
//   2. `absorb`: запись банки при КАЖДОМ `Set-Cookie` переписывала бы файл по
//      кругу, а отсутствие записи при смене значения убило бы сессию молча.
//   3. `acceptCookies`: негодные cookies, легшие поверх годных, — ровно та
//      ошибка, что оставила проект без вакансий на девять дней.
//
// Без внешнего фреймворка, как и остальные сюиты: накопление провалов, чтобы
// один упавший кейс не прятал остальные.
//
//   node tests/run-session.mjs

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { extractInitialState, decodeEntities } from "../src/adapters/hh/api.mjs";
import { vacancyDetails, htmlToText, formatCompensation } from "../src/adapters/hh/vacancy-page.mjs";
import { createSession, acceptCookies, parseCookieHeader } from "../src/adapters/hh/session.mjs";
import { readVacancyState } from "../src/adapters/hh/apply-page.mjs";
import { negotiationRows, negotiationCounters } from "../src/adapters/hh/negotiations-page.mjs";
import { normalizeState, shouldNotify } from "../src/application/track-responses.mjs";
import { shouldTouch, touchSucceeded } from "../src/application/touch-resume.mjs";
import { submitTouch } from "../src/adapters/hh/resume-page.mjs";
import { searchParams } from "../src/adapters/hh/search-page.mjs";
import { readChats } from "../src/adapters/hh/chat-api.mjs";
import { upsert, render } from "../src/adapters/storage/responses.mjs";
import { entryBlocks } from "../src/adapters/storage/registry.mjs";
import { parse as parseYaml } from "yaml";
import { writeReport } from "./lib/report.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

const failures = [];
const rows = [];

function check(name, actual, want) {
  const ok = JSON.stringify(actual) === JSON.stringify(want);
  rows.push({ name, ok, actual, want });
  if (!ok) failures.push({ name, actual, want });
}

// ---------------------------------------------------------------------------
// Разбор встроенного состояния страницы
// ---------------------------------------------------------------------------

const html = readFileSync(join(REPO, "tests/fixtures/vacancy-state.html"), "utf8");
const state = extractInitialState(html, { url: "fixture" });

check("extractInitialState: достаёт vacancyView", typeof state.vacancyView, "object");

let noTemplate = null;
try {
  extractInitialState("<html><body>пусто</body></html>", { url: "fixture" });
} catch (e) {
  noTemplate = e.name;
}
// Молчаливый null здесь означал бы «вакансия без полей» и попал бы в реестр
// пустой записью — отказ обязан быть громким.
check("extractInitialState: без template — ошибка, а не null", noTemplate, "HhRequestError");

check("decodeEntities: &amp; разбирается последним", decodeEntities("&amp;quot;"), "&quot;");

// ---------------------------------------------------------------------------
// Поля вакансии: формат обязан совпадать с тем, что уже лежит в реестре
// ---------------------------------------------------------------------------

const d = vacancyDetails(state, 136954758);

check("title", d.title, "Fullstack-разработчик");
check("area", d.area, "Москва");
check("company", d.company, "Программы 93");
check("employer_id — строкой, как в реестре", d.employer_id, "9925019");
check("experience — как в 579 записях реестра", d.experience, "3–6 лет");
check("employment — страничный вариант, не словарный «Полная»", d.employment, "Полная занятость");
check("work_format — строчная буква и запятая", d.work_format, "на месте работодателя, удалённо");
check("skills — из обёртки keySkill", d.skills, ["PHP", "Laravel", "PostgreSQL"]);
check("already_responded", d.already_responded, false);

// Форма 25.09.2026: поля вакансии переехали в `vacancyView.vacancyFull.vacancy`,
// а навыки стали плоским массивом. Разбор обязан давать те же поля, что и
// прежняя форма — иначе сбор молча отбрасывает каждую вакансию как «без title
// и description» (так и случилось: восемь из восьми за прогон).
const wrapped = {
  ...JSON.parse(JSON.stringify(state)),
  vacancyView: {
    vacancyFull: { vacancy: { ...state.vacancyView, keySkills: ["PHP", "Laravel", "PostgreSQL"] } },
    translations: {},
    isAdv: false,
  },
};
const w = vacancyDetails(wrapped, 136954758);
check("vacancyFull: title из вложенной ветки", w.title, "Fullstack-разработчик");
check("vacancyFull: company из вложенной ветки", w.company, "Программы 93");
check("vacancyFull: description из вложенной ветки", w.description, "Ищем разработчика. опыт работы знание SQL");
check("vacancyFull: salary из вложенной ветки", w.salary, "от 200 000 до 230 000 ₽ за месяц, на руки");
check("vacancyFull: навыки плоским массивом", w.skills, ["PHP", "Laravel", "PostgreSQL"]);

// Блочные теги обязаны стать пробелом: иначе «работызнание».
check(
  "description: списки не склеиваются",
  d.description,
  "Ищем разработчика. опыт работы знание SQL",
);
check("htmlToText: <br> — пробел", htmlToText("a<br>b"), "a b");

check(
  "salary: диапазон, валюта, период, на руки",
  d.salary,
  // Пробелы ОБЫЧНЫЕ. Первая версия писала сюда неразрывные — как у hh.ru, — и
  // реестр получил 126 полей вида «до 300\\_000 ₽ за\\_месяц»: YAML сохраняет
  // U+00A0 как escape, а приложение показывает его подчёркиванием.
  "от 200 000 до 230 000 ₽ за месяц, на руки",
);
check("salary: не указана — null, а не ноль", formatCompensation({ noCompensation: {} }), null);
check(
  "salary: только верхняя граница",
  formatCompensation({ to: 100000, currencyCode: "RUR", gross: true }, null),
  "до 100 000 ₽, до вычета налогов",
);
// Проверка держит границу целиком, а не один случай: неразрывный пробел не
// должен пройти НИ через словарь площадки, ни через собственное форматирование.
check(
  "поля вакансии: неразрывных пробелов нет",
  [d.salary, d.work_format, d.employment, d.experience, d.title, d.company]
    .filter(Boolean)
    .some((v) => /[\u00a0\u202f]/.test(v)),
  false,
);

// ---------------------------------------------------------------------------
// Состояние вакансии перед откликом
// ---------------------------------------------------------------------------

/** Клиент-заглушка: getState отдаёт заранее собранное состояние. */
const clientReturning = (state) => ({ getState: async () => state });

const stateWith = (extra) => ({
  ...JSON.parse(JSON.stringify(state)),
  applicantVacancyResponseStatuses: {
    "136954758": { alreadyApplied: false, responseImpossible: false, letterMaxLength: 10000, ...extra },
  },
});

// hh.ru отдаёт `test` ВСЕГДА, и у вакансии без теста это `{hasTests: false}`.
// Проверка на истинность самого объекта объявляла тест на каждой вакансии и
// уводила в needs_llm все отклики подряд — поймано живым прогоном 07.09.2026.
check(
  "тест работодателя: {hasTests:false} — это НЕ тест",
  (await readVacancyState(clientReturning(stateWith({ test: { hasTests: false } })), "136954758")).hasTest,
  false,
);
check(
  "тест работодателя: {hasTests:true} — тест",
  (await readVacancyState(clientReturning(stateWith({ test: { hasTests: true } })), "136954758")).hasTest,
  true,
);
check(
  "тест работодателя: поля test нет вовсе — не тест",
  (await readVacancyState(clientReturning(stateWith({})), "136954758")).hasTest,
  false,
);
check(
  "архив читается из vacancyView.status.archived",
  (await readVacancyState(clientReturning(stateWith({})), "136954758")).archived,
  false,
);
check(
  "архив читается и из vacancyFull.vacancy.status.archived",
  (
    await readVacancyState(
      clientReturning({
        ...stateWith({}),
        vacancyView: { vacancyFull: { vacancy: { ...state.vacancyView, status: { archived: true } } } },
      }),
      "136954758",
    )
  ).archived,
  true,
);
check(
  "letterMaxLength пробрасывается",
  (await readVacancyState(clientReturning(stateWith({})), "136954758")).letterMaxLength,
  10000,
);

// ---------------------------------------------------------------------------
// Отклики: разбор списка
// ---------------------------------------------------------------------------

const negoState = extractInitialState(
  readFileSync(join(REPO, "tests/fixtures/negotiations-state.html"), "utf8"),
  { url: "fixture" },
);
const nego = negotiationRows(negoState);
const byId = Object.fromEntries(nego.rows.map((r) => [r.id, r]));

check("откликов разобрано", nego.rows.length, 6);
check("pageCount берётся у сервера", nego.pageCount, 1);
check("название подставляется из vacanciesShort", byId["111"].title, "Backend-разработчик");
check("компания подставляется из vacanciesShort", byId["111"].company, "Ромашка");
check("topicId для дедупликации", byId["111"].topicId, "1");

// Состояние читается из lastState. Рядом лежит lastEmployerState, и на всех 46
// откликах аккаунта он null — взять его значит получить пустоту везде.
check("RESPONSE → response", normalizeState(byId["111"].lastState).state, "response");
check("DISCARD → discard", normalizeState(byId["222"].lastState).state, "discard");
check("INTERVIEW → interview", normalizeState(byId["333"].lastState).state, "interview");
check("HIRED → hired", normalizeState(byId["444"].lastState).state, "hired");

// Незнакомое значение не сводится к ближайшему по смыслу — иначе новый статус
// hh.ru молча стал бы «ответом».
check("незнакомое состояние отдаётся как есть", normalizeState(byId["555"].lastState).state, "something_new");
check("незнакомое состояние помечается", normalizeState(byId["555"].lastState).unknown, "SOMETHING_NEW");
check("отсутствие lastState видно вызывающему", byId["666"].lastState, null);

// Просмотр и отказ — независимые факты. Прежде подпись тега была одна, и
// «Просмотрен» вытесняло «Отказ»: терялось то, что отказу предшествовал просмотр.
check("viewed — признак, а не состояние", byId["222"].viewed, true);
check("viewed не мешает состоянию discard", normalizeState(byId["222"].lastState).state, "discard");
check("непрочитанные сообщения видны", byId["333"].hasNewMessages, true);
check("chatId из communicationContext, когда прямого нет", byId["222"].chatId, "9002");
check("chatId прямым полем", byId["333"].chatId, "9003");

check("счётчики берутся у сервера", negotiationCounters(negoState).total.all, 6);

// ---------------------------------------------------------------------------
// Уведомления: решает переход, а не состояние
// ---------------------------------------------------------------------------

check("response → interview уведомляет", shouldNotify("response", "interview"), true);
check("interview → interview НЕ уведомляет", shouldNotify("interview", "interview"), false);
check("response → discard не уведомляет", shouldNotify("response", "discard"), false);
check("discard → discard не уведомляет", shouldNotify("discard", "discard"), false);
check("первый прогон с приглашением уведомляет", shouldNotify(null, "interview"), true);
check("первый прогон с ответом не уведомляет", shouldNotify(null, "response"), false);
check("interview → hired уведомляет", shouldNotify("interview", "hired"), true);

// ---------------------------------------------------------------------------
// Чаты
// ---------------------------------------------------------------------------

const chatPage = (items, nextFrom) => ({
  chats: { items, found: 99, nextFrom },
  chatsDisplayInfo: Object.fromEntries(
    items.map((i) => [String(i.id), { title: `вакансия ${i.id}`, subtitle: "Компания" }]),
  ),
});
const chatItem = (id, text) => ({ id, unreadCount: 2, lastMessage: { text, creationTime: "2026-09-03T08:31:02+03:00" } });

// Обход прекращается, как только собраны нужные чаты: тянуть 460 чатов ради
// двух приглашений незачем.
let chatCalls = 0;
const pagedClient = {
  getJson: async (_url, params) => {
    chatCalls++;
    return params?.from
      ? chatPage([chatItem(9003, "второй экран")], null)
      : chatPage([chatItem(9001, "первый экран")], "cursor-1");
  },
};
const found = await readChats(pagedClient, new Set(["9003"]));
check("чат со второй страницы найден", found.get("9003").text, "второй экран");
check("для этого хватило двух запросов", chatCalls, 2);
check("название чата из chatsDisplayInfo", found.get("9003").title, "вакансия 9003");
check("счётчик непрочитанных", found.get("9003").unread, 2);

let stopCalls = 0;
const singleClient = {
  getJson: async () => { stopCalls++; return chatPage([chatItem(9001, "есть")], "cursor-1"); },
};
await readChats(singleClient, new Set(["9001"]));
check("нужное найдено на первой странице — второго запроса нет", stopCalls, 1);

let broken = null;
try {
  await readChats({ getJson: async () => ({ chats: {} }) }, new Set(["9001"]));
} catch (e) {
  broken = e.message.includes("chats.items");
}
check("ответ без chats.items — громкий отказ", broken, true);

// ---------------------------------------------------------------------------
// Хранилище откликов
// ---------------------------------------------------------------------------

const rec = upsert(
  { id: "1", state: "response", viewed: true, chat_id: "9001", archived: true, title: "Прежнее" },
  { id: "1", state: "interview", viewed: false, has_new_messages: true, chat_id: null },
  "2026-09-07T10:00:00Z",
);
check("состояние обновляется свежим", rec.state, "interview");
// false — это факт «не просмотрен», а не отсутствие данных, и он должен
// перезаписывать прежний true.
check("viewed=false перезаписывает прежний true", rec.viewed, false);
check("chat_id наследуется, когда свежего нет", rec.chat_id, "9001");
check("архив наследуется — закрытая вакансия не открывается обратно", rec.archived, true);
check("название наследуется", rec.title, "Прежнее");

// Текст сообщения из чата приходит с настоящими переносами внутри. Сырой
// перенос рвёт YAML на середине значения, и файл перестаёт читаться ЦЕЛИКОМ —
// вместе со всеми остальными записями. Поймано боевым прогоном 07.09.2026:
// 43 записи стали нечитаемыми из-за одного неэкранированного \n.
const multiline = render([
  {
    id: "1", url: "u", title: "т", company: "к", responded_at: null, state: "interview",
    viewed: true, has_new_messages: true, chat_id: "9", archived: null,
    last_message: "\n\nПервая строка\nвторая\t с табом и \"кавычкой\"\n",
    last_message_at: "t", checked_at: "c",
  },
]);
let parsedBack = null;
try {
  parsedBack = parseYaml(multiline);
} catch {
  parsedBack = null;
}
check("многострочное сообщение не ломает YAML", Array.isArray(parsedBack), true);
check(
  "текст сообщения сохраняется дословно",
  parsedBack?.[0]?.last_message,
  "\n\nПервая строка\nвторая\t с табом и \"кавычкой\"\n",
);

// Пустого текста в файле быть не должно: пустая строка выглядела бы как
// «работодатель прислал пустоту», а это не так.
const noMessage = parseYaml(render([
  { id: "2", url: "u", title: null, company: null, responded_at: null, state: "response",
    viewed: false, has_new_messages: false, chat_id: null, archived: null,
    last_message: null, last_message_at: null, checked_at: "c" },
]));
check("без сообщения поле не пишется", "last_message" in noMessage[0], false);
check("archived: null остаётся null, а не false", noMessage[0].archived, null);

// ---------------------------------------------------------------------------
// Банка cookies
// ---------------------------------------------------------------------------

/** Ответ-заглушка: нужен только `headers.getSetCookie()`. */
const responseWith = (...cookies) => ({ headers: { getSetCookie: () => cookies } });

const stored = parseCookieHeader("hhtoken=A; hhuid=B; hhul=C");

let rotations = 0;
const session = createSession({ stored, onRotate: () => rotations++ });

check("cookieHeader собирается из банки", session.cookieHeader(), "hhtoken=A; hhuid=B; hhul=C");
check("до первого ответа авторизация не подтверждена", session.authorized(), false);

session.absorb(responseWith("hhrole=applicant; Path=/", "_xsrf=zzz; Path=/"));
check("hhrole из ответа делает сессию авторизованной", session.authorized(), true);
check("_xsrf берётся из ответа", session.xsrf(), "zzz");
// Сессионные cookies не хранятся, значит и записывать файл из-за них незачем.
check("сессионные cookies не вызывают запись", rotations, 0);

session.absorb(responseWith("hhtoken=A; Path=/"));
check("то же значение хранимой cookie — записи нет", rotations, 0);

session.absorb(responseWith("hhtoken=NEW; Path=/"));
check("смена значения хранимой cookie — одна запись", rotations, 1);
check("значение обновилось в банке", session.cookieHeader().includes("hhtoken=NEW"), true);

// ---------------------------------------------------------------------------
// Приём cookies из окна входа
// ---------------------------------------------------------------------------

const good = parseCookieHeader("hhtoken=T; hhuid=U; hhul=L");

let written = null;
await acceptCookies(good, async () => true, (jar) => (written = [...jar.keys()].sort()));
check("живые cookies записываются", written, ["hhtoken", "hhuid", "hhul"]);

written = null;
let rejected = null;
try {
  await acceptCookies(good, async () => false, (jar) => (written = jar));
} catch {
  rejected = "отказ";
}
// Главный кейс сюиты: непрошедшая проверку банка НЕ должна лечь поверх годной.
check("мёртвые cookies не пишутся", written, null);
check("мёртвые cookies дают ошибку", rejected, "отказ");

written = null;
let missing = null;
try {
  await acceptCookies(parseCookieHeader("hhtoken=T"), async () => true, (jar) => (written = jar));
} catch (e) {
  missing = e.message.includes("hhuid") && e.message.includes("hhul");
}
check("неполный набор — ошибка до всякой проверки", missing, true);
check("неполный набор ничего не пишет", written, null);

// Сессионные cookies из окна входа отбрасываются: сохранённые, они выглядели бы
// свежими и молча не работали бы после перезапуска.
written = null;
await acceptCookies(
  parseCookieHeader("hhtoken=T; hhuid=U; hhul=L; _xsrf=X; hhrole=applicant"),
  async () => true,
  (jar) => (written = [...jar.keys()].sort()),
);
check("сессионные cookies не сохраняются", written, ["hhtoken", "hhuid", "hhul"]);

// ---------------------------------------------------------------------------
// Поднятие резюме
// ---------------------------------------------------------------------------
//
// Проверяются два решения, а не сам запрос: слишком ранний вызов лупил бы по
// площадке чаще разрешённого, а неверная сверка «до/после» рапортовала бы об
// успехе при поднятии, которого не было (hh.ru отвечает `200` в обоих случаях).

check("shouldTouch: площадка разрешила", shouldTouch({ canTouch: true }), true);
// Тот самый случай «запрос не шлётся»: сценарий спрашивает только эту функцию.
check("shouldTouch: поднимать рано — запрос не шлётся", shouldTouch({ canTouch: false }), false);
// Непрочитанный признак — не разрешение.
check("shouldTouch: признака нет вовсе", shouldTouch({}), false);

check(
  "touchSucceeded: updated сдвинулся — поднято",
  touchSucceeded({ updated: 1787000000000 }, { updated: 1788769378218 }),
  true,
);
check(
  "touchSucceeded: updated не сдвинулся — неудача",
  touchSucceeded({ updated: 1788769378218 }, { updated: 1788769378218 }),
  false,
);
// Подтверждения нет — значит не вышло: «не знаю» не должно выглядеть успехом.
check(
  "touchSucceeded: updated неизвестен",
  touchSucceeded({ updated: 1788769378218 }, { updated: null }),
  false,
);

let touchCall = null;
const touchAnswer = await submitTouch(
  {
    // `_xsrf` и заголовок `X-Xsrftoken` подставляет сам `postForm` — здесь
    // проверяется то, что знает про поднятие только этот модуль.
    postForm: async (url, fields) => {
      touchCall = { url, fields };
      return { text: async () => "<?xml version='1.0' encoding='utf-8'?><doc/>\n" };
    },
  },
  "HASH",
);
check("submitTouch: адрес", touchCall.url, "https://hh.ru/applicant/resumes/touch");
check("submitTouch: поля запроса", touchCall.fields, { resume: "HASH", undirectable: true });
check(
  "submitTouch: тело ответа отдаётся для объяснения неудачи",
  touchAnswer,
  "<?xml version='1.0' encoding='utf-8'?><doc/>",
);

// ---------------------------------------------------------------------------
// Границы записей реестра
// ---------------------------------------------------------------------------
//
// Стиль кавычек у YAML не один, и реестр правят несколько рук: writer пайплайна
// пишет двойные, сторонний проход через `yaml.dump` — одинарные. Пока regex знал
// только двойные, такой проход молча выключил и дедупликацию, и точечную запись
// статусов: `entryBlocks` находил ноль записей в файле из 723.

const mixedQuotes = [
  '- id: "111"',
  "  status: skipped",
  "- id: 222",
  "  status: applied",
  "- id: '333'",
  "  status: pending",
  "",
].join("\n");

check(
  "entryBlocks: кавычки любые — двойные, никаких, одинарные",
  entryBlocks(mixedQuotes).map((b) => b.id),
  ["111", "222", "333"],
);
check(
  "entryBlocks: границы записей не съезжают",
  entryBlocks(mixedQuotes).map((b) => mixedQuotes.slice(b.start, b.end).trim().split("\n").length),
  [2, 2, 2],
);

// ---------------------------------------------------------------------------
// Фильтры поиска: список значений → повторённый параметр
// ---------------------------------------------------------------------------
//
// Ради одной строки проверки. hh.ru объединяет повторённый параметр по «или»
// (`experience=between3And6&experience=moreThan6` → 77 = 58 + 19 на замере
// 22.09.2026), а значение через ЗАПЯТУЮ не понимает и молча выбрасывает вместе
// со всем фильтром: выдача становится такой же, как без фильтра вовсе.
// Отключившийся фильтр не видно ни в логах, ни в отчёте — он выглядит удачей.

const qs = (filters) => decodeURIComponent(searchParams(filters, "Laravel").toString());

check(
  "список опыта уходит повторённым параметром",
  qs({ experience: ["between3And6", "moreThan6"] }).includes(
    "experience=between3And6&experience=moreThan6",
  ),
  true,
);
check(
  "и НЕ склеивается запятой",
  qs({ experience: ["between3And6", "moreThan6"] }).includes(","),
  false,
);
check("одиночное значение остаётся одиночным", qs({ work_format: "REMOTE" }).includes("work_format=REMOTE"), true);
check("пустой список не уходит вовсе", qs({ experience: [] }).includes("experience"), false);
check("null не уходит вовсе", qs({ experience: null }).includes("experience"), false);
check("пустая строка не уходит вовсе", qs({ work_format: "" }).includes("work_format"), false);
check(
  "пустое значение внутри списка выбрасывается",
  qs({ work_format: ["REMOTE", "", null] }),
  "text=Laravel&work_format=REMOTE&items_on_page=100",
);

// ---------------------------------------------------------------------------

const total = rows.length;
const passed = total - failures.length;

const body = [
  "## Проверки",
  "",
  ...rows.map((r) => `- ${r.ok ? "✅" : "❌"} ${r.name}`),
  "",
  "## Провалы",
  "",
  failures.length
    ? failures
        .map(
          (f) =>
            `- ❌ ${f.name}\n  ожидалось: \`${JSON.stringify(f.want)}\`\n  получено:  \`${JSON.stringify(f.actual)}\``,
        )
        .join("\n")
    : "нет",
].join("\n");

const result = writeReport("session", { passed, total }, body);

console.log(`session: ${passed} из ${total} проверок пройдено`);
console.log(`эталон: ${result.verdict}`);
if (failures.length) {
  console.log("\nПРОВАЛИВШИЕСЯ ПРОВЕРКИ:");
  for (const f of failures) {
    console.log(`  ❌ ${f.name}`);
    console.log(`     ожидалось: ${JSON.stringify(f.want)}`);
    console.log(`     получено:  ${JSON.stringify(f.actual)}`);
  }
}
process.exitCode = failures.length ? 1 : 0;
