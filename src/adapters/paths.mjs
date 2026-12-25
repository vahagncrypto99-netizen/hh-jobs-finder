// Единственное место, где известна раскладка проекта на диске.
//
// Раньше каждый скрипт считал корень сам — `join(dirname(...), "../..")`, — и
// стоило файлу переехать на уровень глубже, как путь молча уезжал вместе с ним.
// Теперь глубину знает только этот модуль, а остальные спрашивают у него.

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/** Корень репозитория: этот файл лежит в src/adapters/. */
export const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");

export const CONFIG_FILE = join(REPO, "config/config.yaml");
export const RESUME_FILE = join(REPO, "config/resume.md");
export const REGISTRY_FILE = join(REPO, "data/vacancies-registry.yaml");
export const RESPONSES_FILE = join(REPO, "data/responses.yaml");
/** Cookies сессии hh.ru. Внутри репозитория, а не в кеше ОС: общий кеш
 *  `~/Library/Caches/ms-playwright-mcp/` затирается посторонним процессом, и
 *  однажды это уже стоило девяти дней простоя. */
export const SESSION_FILE = join(REPO, "data/session.json");
/** Что шаг поднятия узнал о резюме в последний раз — читает индикатор в
 *  приложении. Не путать с `RESUME_FILE`: там текст резюме, здесь его состояние. */
export const RESUME_STATE_FILE = join(REPO, "data/resume-state.json");
export const RUN_REPORTS_DIR = join(REPO, "data/run-reports");
export const LETTER_TEMPLATE_FILE = join(REPO, "config/letter-template.md");
export const LAUNCHD_PLIST = join(REPO, "config/launchd.plist");

/** Путь относительно корня — для сообщений пользователю без «/Users/…». */
export const relative = (absolute) => String(absolute).replace(`${REPO}/`, "");
