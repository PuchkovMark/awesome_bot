import { createRequire } from 'node:module';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import { importX, createNodeResolver } from 'eslint-plugin-import-x';
import vitest from '@vitest/eslint-plugin';
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import platformImports from './scripts/eslint/platform-imports.mjs';

// Пакет Promise поставляется в CommonJS без деклараций.
/** @type {import('eslint').ESLint.Plugin} */
const promise = createRequire(import.meta.url)('eslint-plugin-promise');

// Дополнять при подключении новой платформенной библиотеки.
const platformPackages = ['vk-io', '@vkontakte/vkui', '@vkontakte/vk-bridge'];

// До выпуска ESM у скриптов стенда и исследований уже должны существовать
// исходники импортируемых модулей. Старый dist не подтверждает их наличие.
const nodeResolver = createNodeResolver();
/** @type {ReturnType<typeof createNodeResolver>} */
const buildResolver = {
  ...nodeResolver,
  resolve(name, file) {
    const source = name.replace(/^\.\.\/\.\.\/\.\.\/dist\/([^.]+)\.js$/, '../../../src/$1.ts');
    return nodeResolver.resolve(source, file);
  },
};

export default tseslint.config(
  { ignores: ['node_modules/**', 'dist/**', 'backend/dist/**', 'web/dist/**', 'coverage/**'] },
  eslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: tseslint.configs.recommended,
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'all',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          reportUsedIgnorePattern: true,
        },
      ],
    },
  },
  {
    files: [
      '**/*.{js,mjs,cjs}',
      '{src,backend}/**/*.ts',
      'tests/**/*.ts',
      '*.config.ts',
      'web/vite.config.ts',
    ],
    ignores: ['web/{src,tests}/**'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['web/{src,tests}/**/*.{ts,tsx,js,mjs}'],
    languageOptions: { globals: globals.browser },
    rules: {
      'no-restricted-globals': ['error', 'Buffer', 'process', '__dirname', '__filename', 'require'],
    },
  },
  {
    files: ['src/{core,tools,contracts}/**/*.{ts,mts,cts}'],
    plugins: { boundaries: { rules: { 'platform-imports': platformImports } } },
    rules: { 'boundaries/platform-imports': ['error', { packages: platformPackages }] },
  },
  {
    plugins: { 'import-x': importX },
    rules: { 'import-x/no-duplicates': 'error' },
    settings: { 'import-x/resolver-next': [nodeResolver] },
  },
  {
    // Четыре проверки образа копируются внутрь dist и исполняются только после упаковки.
    ignores: ['ops/bot/tests/{documents,lifecycle,service-child,sqlite}.mjs'],
    rules: { 'import-x/no-unresolved': ['error', { includeTypes: true }] },
  },
  {
    files: ['ops/{bot,stack}/tests/*.mjs', 'docs/research/*/*.mjs'],
    settings: { 'import-x/resolver-next': [buildResolver] },
  },
  {
    // Зависимость pg и абсолютный путь существуют только в образе OpenClaw.
    files: ['ops/openclaw/owner-work/database.mjs', 'ops/openclaw/tests/owner-work.mjs'],
    rules: {
      'import-x/no-unresolved': [
        'error',
        { ignore: ['^pg$', '^/app/awesome-owner-work/(database|catalog|http)\\.mjs$'] },
      ],
    },
  },
  ...['tsconfig.json', 'web/tsconfig.json'].map((project) => ({
    files:
      project === 'tsconfig.json'
        ? ['{src,backend,tests,docs}/**/*.ts', '*.config.ts']
        : ['web/**/*.{ts,tsx}'],
    settings: {
      'import-x/resolver-next': [createTypeScriptImportResolver({ project }), createNodeResolver()],
    },
  })),
  {
    files: ['{tests,web/tests}/**/*.{ts,tsx}'],
    plugins: { vitest },
    rules: { 'vitest/no-focused-tests': 'error' },
  },
  {
    files: ['{src,backend,tests}/**/*.ts', '*.config.ts', 'web/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.json', './web/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }],
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}', '{src,backend,tests}/**/*.ts', '*.config.ts', 'web/**/*.{ts,tsx}'],
    rules: { 'no-async-promise-executor': 'error', 'no-promise-executor-return': 'error' },
  },
  {
    files: ['{src,backend,tests}/**/*.ts', '*.config.ts', 'web/**/*.{ts,tsx}', '**/*.{mjs,cjs,js}'],
    plugins: { sonarjs, unicorn, promise },
    rules: {
      'sonarjs/no-all-duplicated-branches': 'error',
      'unicorn/no-invalid-fetch-options': 'error',
      'promise/no-multiple-resolved': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name='map']:matches([arguments.0.name='parseInt'],[arguments.0.object.name='Number'][arguments.0.property.name='parseInt'])",
          message:
            'map передаёт индекс как основание системы счисления. Укажите основание явно в функции преобразования.',
        },
      ],
    },
  },
  prettier,
);
