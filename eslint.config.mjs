import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import platformImports from './scripts/eslint/platform-imports.mjs';

// Дополнять при подключении новой платформенной библиотеки.
const platformPackages = ['vk-io', '@vkontakte/vkui', '@vkontakte/vk-bridge'];

export default tseslint.config(
  { ignores: ['node_modules/**', 'dist/**', 'web/dist/**', 'coverage/**'] },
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
      'src/**/*.ts',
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
  prettier,
);
