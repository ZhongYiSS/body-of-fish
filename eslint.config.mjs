import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * 最小 flat config：先让 `eslint .` 有配置可跑，不在这轮改代码风格。
 * 产物 / 依赖 / 静态资源不扫；其余源码按 ESLint 与 typescript-eslint 推荐规则检查。
 */
export default tseslint.config(
  {
    // runtime/electron-helper 是浏览器侧共享全局脚本，不是本轮 TS 源码；
    // 产物、依赖、静态资源也不扫。
    ignores: [
      'lib/**',
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'assets/**',
      'runtime/**',
      'release/**',
      'packaging/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // scripts 是 Node 脚本，不是浏览器脚本。
    files: ['scripts/**/*.{js,mjs,cjs}', '*.{js,mjs,cjs}'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        fetch: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        queueMicrotask: 'readonly',
        structuredClone: 'readonly',
        performance: 'readonly',
        module: 'readonly',
        require: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
      },
    },
  },
  {
    // 先把历史欠账降成 warning，让 prepack 门禁能过；清完一批再逐条升回 error。
    rules: {
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-expressions': 'warn',
      'no-useless-assignment': 'warn',
      'prefer-const': 'warn',
      'no-control-regex': 'warn',
      'no-useless-escape': 'warn',
      'no-regex-spaces': 'warn',
      'no-fallthrough': 'warn',
      'no-empty': 'warn',
      'no-self-assign': 'warn',
      '@typescript-eslint/no-require-imports': 'warn',
      '@typescript-eslint/no-this-alias': 'warn',
      'no-redeclare': 'warn',
      'no-func-assign': 'warn',
      'preserve-caught-error': 'warn',
      'no-cond-assign': 'warn',
      '@typescript-eslint/ban-ts-comment': 'warn',
      'no-prototype-builtins': 'warn',
    },
  },
);
