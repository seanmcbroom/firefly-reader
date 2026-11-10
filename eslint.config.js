import prettierConfig from 'eslint-config-prettier';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import eslintPluginPrettier from 'eslint-plugin-prettier';
import eslintPluginUnusedImports from 'eslint-plugin-unused-imports';
import tseslint from 'typescript-eslint';

/** @type {import('eslint').Linter.Config[]} */
export default [
  // TypeScript recommended and stylistic configs
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    languageOptions: {
      parserOptions: {
        // Finds each file's tsconfig.json (server + shared, or src/web).
        projectService: { allowDefaultProject: ['eslint.config.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'import-x': importX,
      'unused-imports': eslintPluginUnusedImports,
      prettier: eslintPluginPrettier,
    },
    settings: {
      // Imports name their .ts files, so Node's own resolution finds them.
      'import-x/resolver-next': [createNodeResolver()],
    },
    rules: {
      // -------------------------
      // Prettier formatting
      // -------------------------
      // Prettier handles all code style: line length, indentation, spacing, blank lines
      'prettier/prettier': ['error', { printWidth: 80, endOfLine: 'auto' }],

      // -------------------------
      // TypeScript-specific rules
      // -------------------------
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': 'off', // handled by unused-imports

      // -------------------------
      // Unused imports / variables
      // -------------------------
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'warn',
        {
          vars: 'all',
          varsIgnorePattern: '^_',
          args: 'after-used',
          argsIgnorePattern: '^_',
        },
      ],

      // -------------------------
      // Imports
      // -------------------------
      // node: built-ins, then packages, then relative paths; A–Z, types last.
      'import-x/order': [
        'warn',
        {
          groups: ['builtin', 'external', 'internal', 'parent', 'sibling'],
          'newlines-between': 'never',
          alphabetize: { order: 'asc' },
          named: { enabled: true, types: 'types-last' },
        },
      ],
      'import-x/first': 'error',
      'import-x/newline-after-import': 'error',
      'import-x/no-duplicates': 'error',
      'import-x/no-self-import': 'error',
      'import-x/no-useless-path-segments': 'error',
      'import-x/no-mutable-exports': 'error',
      // The app ships with production node_modules only.
      'import-x/no-extraneous-dependencies': [
        'error',
        { devDependencies: ['scripts/**', 'eslint.config.js'] },
      ],
    },
  },

  // -------------------------
  // Prettier rules override
  // -------------------------
  {
    rules: {
      ...prettierConfig.rules,
    },
  },

  // -------------------------
  // Ignored files (ESLint skips node_modules by itself)
  // -------------------------
  {
    ignores: [
      'dist/',
      'release/',
      'releases/',
      'bin/',
      'data/',
      'dict/',
      'models/',
    ],
  },
];
