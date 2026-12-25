// Линтер: ловит то, что не видит архитектурная сюита — мёртвые переменные,
// опечатки в именах, недостижимый код. Границы слоёв проверяет `make test
// architecture`: там правила предметные, их в общий линтер не уложить.

export default [
  {
    files: ["src/**/*.mjs", "tests/**/*.mjs", "*.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: {
        // Node
        process: "readonly", console: "readonly", fetch: "readonly",
        URLSearchParams: "readonly", setTimeout: "readonly", clearTimeout: "readonly",
        // Появились вместе с переходом на API: таймаут запроса и тело POST
        AbortSignal: "readonly", FormData: "readonly",
        // Код, исполняемый внутри страницы через page.evaluate
        document: "readonly", window: "readonly", location: "readonly",
        navigator: "readonly",
      },
    },
    linterOptions: { reportUnusedDisableDirectives: true },
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "no-undef": "error",
      "no-constant-condition": ["error", { checkLoops: false }],
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-duplicate-imports": "error",
      "prefer-const": "error",
      eqeqeq: ["error", "smart"],
    },
  },
];
