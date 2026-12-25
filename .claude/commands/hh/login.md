---
description: One-time hh.ru login - opens a browser window, cookies are saved in the pipeline profile
---

Log the user into hh.ru. This is the one place in the project where a browser window is supposed to
appear: a human types the password.

Do NOT drive this with Playwright MCP tools. The login lives in a script, so that the app's
«Авторизация» button and this command are the same code path — two implementations of login would
drift, and a drifting login is the one failure that stops everything else.

1. Run it and stream the output to the user:

```bash
./bin/login.sh
```

2. The script opens the window itself and waits up to ten minutes. Tell the user (in Russian):
   «Окно браузера открыто — залогинься в hh.ru вручную. Окно закроется само, как только вход
   пройдёт». Then wait for the command to finish — don't poll, don't click anything.

3. Read the last line of its output:
   - `LOGIN_OK …` → tell the user (in Russian) «Логин сохранён, система готова. Запускай
     ./bin/hh-snipe-work» and stop.
   - `LOGIN_FAIL …` → report the reason verbatim. «окно закрыто до того, как вход состоялся» and
     «вход не дождался за 10 минут» both mean simply: run it again. «профиль занят» means a run is
     in progress — wait for it to finish first.
