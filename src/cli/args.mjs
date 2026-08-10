// Разбор аргументов и коды возврата — общие для всех точек входа.
//
// Слой CLI существует ровно затем, чтобы сценарии ничего не знали про
// `process.argv` и коды выхода: раньше `main()` стартовал при импорте модуля,
// и сценарий нельзя было проверить, не открыв браузер.

/** Коды возврата, на которые смотрит конвейер и оболочки. */
export const EXIT = {
  ok: 0,
  error: 1,
  loginRequired: 2,
  protection: 3,
};

export function parseArgs(argv = process.argv.slice(2)) {
  const value = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
  const flag = (name) => argv.includes(`--${name}`);
  return {
    argv,
    value,
    flag,
    number: (name) => {
      const raw = value(name);
      return raw === undefined ? undefined : Number(raw);
    },
    positional: () => argv.find((a) => !a.startsWith("--")),
  };
}

/**
 * Общий запуск точки входа: печатает вывод сценария, выбирает код возврата и
 * не даёт исключению вывалиться стектрейсом в лицо пользователю.
 *
 * `json` решает, куда идёт человекочитаемый лог: при `--json` его быть не
 * должно, иначе конвейер не разберёт вывод.
 */
export async function run(scenario, { json = false, onResult } = {}) {
  const log = (msg) => {
    if (!json) console.log(msg);
  };
  try {
    const result = await scenario(log);
    if (result?.loginRequired) {
      console.log("error: login_required");
      process.exitCode = EXIT.loginRequired;
      return result;
    }
    if (result?.protectionDetected) {
      console.log("error: protection_detected — hh.ru показал проверку, прогон остановлен");
      process.exitCode = EXIT.protection;
      return result;
    }
    if (json) console.log(JSON.stringify(result, null, 2));
    else onResult?.(result, log);
    return result;
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exitCode = EXIT.error;
    return null;
  }
}
