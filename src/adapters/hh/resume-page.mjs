// Страница резюме — по ней проверяется, жива ли сессия hh.ru.
//
// Признаков два, и оба нужны: hh.ru при протухших куках не всегда редиректит на
// форму входа, иногда отдаёт страницу-заглушку с тем же адресом. Поэтому кроме
// адреса смотрим, отрисовался ли хоть один элемент личного кабинета.

import { open } from "./browser.mjs";

const RESUME_URL = "https://hh.ru/applicant/resumes";

/** @returns {{loggedIn: boolean, hasResume: boolean, url: string}} */
export async function readAuthState(page) {
  const url = await open(page, RESUME_URL);
  const loggedIn = !url.includes("/account/login") && !url.includes("/auth");
  const hasResume = await page
    .locator('[data-qa="resume-title"], [data-qa="mainmenu_applicantResumes"]')
    .first()
    .isVisible()
    .catch(() => false);
  return { loggedIn, hasResume, url };
}
