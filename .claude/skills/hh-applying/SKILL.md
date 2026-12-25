---
name: hh-applying
description: Use when submitting a response to a hh.ru vacancy - three scenarios (modal with cover letter, chat after an instant response, employer test), verification, dry-run. Триггеры - отклик на вакансию, hh-applier stage.
---

# Applying to a hh.ru vacancy

Write every free-text `detail` in Russian — the user reads it.

Selectors only via `data-qa` and visible text (via browser_snapshot + click by ref).
Playwright tools if needed: ToolSearch `select:mcp__playwright-hh__browser_navigate,mcp__playwright-hh__browser_snapshot,mcp__playwright-hh__browser_click,mcp__playwright-hh__browser_type,mcp__playwright-hh__browser_evaluate,mcp__playwright-hh__browser_wait_for,mcp__playwright-hh__browser_take_screenshot,mcp__playwright-hh__browser_fill_form,mcp__playwright-hh__browser_press_key`.

## Detecting "already applied" — check BOTH markers

hh.ru shows the «Вы откликнулись» banner only right after submitting. Open the same vacancy
later and the banner is gone; what remains is the link to the response:
`[data-qa="vacancy-response-link-view-topic"]`. Checking the banner alone reports an applied
vacancy as fresh — verified on a live page.

```js
() => document.body.innerText.includes('Вы откликнулись')
      || !!document.querySelector('[data-qa="vacancy-response-link-view-topic"]')
```

Never use the word «Чат» as a signal: the chat activator sits in the header of every hh.ru
page (`[data-qa="chatik-activator-navi-item"]`), so it matches everywhere.

## Step 0: preparation
1. Navigate to the vacancy url. Redirected to login → `failed`, detail: login_required.
2. Run the "already applied" check above → true → status `already_applied`, stop.
3. Snapshot the page. Find the «Откликнуться» button (`[data-qa="vacancy-response-link-top"]` or by text in the snapshot).

## DRY-RUN: general rule (check BEFORE Step 1)
In dry-run mode NEVER click the «Откликнуться» button — under no circumstances, no heuristics
about "signs of a mandatory letter". It's enough to confirm from the snapshot that the «Откликнуться»
button exists (Step 0, item 3), and return `dry_run_ok`, detail: "response button found; in live mode
the letter would go through the modal or the chat". Scenarios A/B/C below are the live flow
(dry_run=false); dry-run never reaches them.

## Step 1: click «Откликнуться» (live mode)
After the click, an intermediate "vacancy from another country" modal may appear —
button `[data-qa="relocation-warning-confirm"]` / text «Всё равно откликнуться» → click it.

Then one of 3 scenarios — determine from the snapshot:

### Scenario A: modal with a cover-letter field
Signal: textarea `[data-qa="vacancy-response-popup-form-letter-input"]` (placeholder «Сопроводительное письмо»).
1. If the modal has a resume picker (multiple resumes on the account) — pick the resume named
   in config/config.yaml → resume_title (passed in the prompt as `resume_title`).
2. Type the letter into the textarea (browser_type or fill_form).
3. Click the «Откликнуться» button in the modal (`[data-qa="vacancy-response-submit-popup"]`).

### Scenario B: response sent instantly (no modal)
Signal: the "already applied" check above turns true right after the click.

The letter is NOT attached through the chat. Right on the vacancy page a success block
appears with a button to attach the cover letter (verified on a live page):

1. Click `[data-qa="responded-success-attach-cover-letter"]`.
2. A textarea appears — the same `[data-qa="vacancy-response-popup-form-letter-input"]` as in
   the modal. Type the letter into it.
3. Submit with `[data-qa="vacancy-response-letter-submit"]` (this is a different button from
   the modal's `vacancy-response-submit-popup`).

The attach button disappears once the letter is accepted — that is the confirmation. It also
lives only for a while after the response, so attach the letter in the same session.

Do NOT click the header «Чат» and do not hunt for the text «Добавить сопроводительное»: the
chat activator sits on every page, and that wording is not what the button says.

### Scenario C: employer test
Signal: after the click, a page/form with questions opened (textarea/radio with employer questions).

Before this reaches you, `apply.mjs` already tries to close simple text-only forms
deterministically: if config/config.yaml → `custom_answers` has a rule (`{ match: [keywords], answer }`)
for EVERY question on the form, it fills and submits the form itself, no agent involved. You only
see a vacancy in Scenario C when at least one question didn't match any rule (or the form has a
non-text field like radio/checkbox) — so treat every question here as genuinely unanswered, there's
nothing pre-filled to build on.

1. Use a snapshot to collect ALL questions.
2. Answer each one in the first person, professionally, honestly, based on resume.md, **in Russian**
   (or in the question's own language if it isn't Russian). Don't invent experience that isn't
   there (see the «Чего НЕТ» section in `config/resume.md`). Human style, no filler, 2-5 sentences per open question.
3. Submit the form → then the letter goes through the chat (Scenario B, steps 1-3).

## Step 2: verification (except in dry-run)
Navigate to the vacancy url again and run the same two-marker check as in Step 0:
- true → `applied`
- false → `failed`, screenshot, detail: what's visible on the page.

## Errors
- Captcha / «Доступ ограничен» → screenshot, `failed`, detail: captcha.
- Unexpected layout → screenshot, `failed` with a description. Do NOT click at random.
