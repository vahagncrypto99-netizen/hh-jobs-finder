// Память о работодателе — чёрный список и окно повторного отклика.
//
// Отдельно от prefilter.mjs: этим правилам нужна история по всему реестру,
// а не одна запись, а не нужен сам разбор вакансии по стеку/заголовку.
// Чистый модуль: история приходит уже собранным `Map`, реестр не читает.

/**
 * employer_id → дата последнего отклика (`status: applied`) этому работодателю.
 *
 * Строится один раз за прогон сбора из уже распарсенного реестра, а не на
 * каждую вакансию — иначе сотня вакансий за прогон значила бы сотню проходов
 * по одному и тому же реестру ради одного результата. Несколько прошлых
 * откликов той же компании схлопываются в самый свежий: старый отклик не
 * должен продлевать окно повтора вперёд.
 *
 * Записи без `employer_id` (весь бэкфилл, которого нет) в карту не попадают —
 * `employerVerdict` для них и так молчит, ключ без пары был бы мёртвым весом.
 */
export function buildEmployerHistory(registry) {
  const history = new Map();
  for (const v of registry ?? []) {
    if (v.status !== "applied" || v.employer_id == null || !v.applied_at) continue;
    const key = String(v.employer_id);
    const prev = history.get(key);
    if (!prev || new Date(v.applied_at) > new Date(prev)) history.set(key, v.applied_at);
  }
  return history;
}

/**
 * Вердикт по памяти о работодателе — чёрный список и окно повторного отклика.
 *
 * Отдельно от `recordVerdict`: этому правилу нужна история по всему реестру,
 * а не одна запись, и тащить эту зависимость в чистую функцию, на которой
 * стоит сверка `tests/run-prefilter.mjs`, нельзя — там `recordVerdict`
 * вызывается без третьего аргумента.
 *
 * Молчит без `employer_id`: у существующих записей реестра его нет и не
 * будет (бэкфилла нет), а «нет id» сам по себе — не признак ничего.
 *
 * @returns {{rule: string, reason: string}|null}
 */
export function employerVerdict(vacancy, matching, history) {
  const m = matching ?? {};
  if (vacancy.employer_id == null) return null;
  const id = String(vacancy.employer_id);

  // Список в конфиге может быть числами или строками — сравниваем как строки,
  // чтобы формат записи в YAML не был значимым.
  const blacklist = (m.employer_blacklist ?? []).map(String);
  if (blacklist.includes(id)) {
    return { rule: "employer_blacklist", reason: `работодатель ID ${id} — в employer_blacklist` };
  }

  const windowDays = m.reapply_after_days ?? 90;
  const lastApplied = (history ?? new Map()).get(id);
  if (lastApplied) {
    const daysAgo = Math.floor((Date.now() - new Date(lastApplied).getTime()) / 86_400_000);
    if (daysAgo < windowDays) {
      return {
        rule: "reapply_after_days",
        reason:
          `отклик тому же работодателю (ID ${id}) был ${daysAgo} дн. назад — ` +
          `раньше окна reapply_after_days (${windowDays})`,
      };
    }
  }

  return null;
}
