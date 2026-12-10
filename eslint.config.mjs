import comments from '@eslint-community/eslint-plugin-eslint-comments';
import js from '@eslint/js';
import i18n from '@intlify/eslint-plugin-vue-i18n';
import prettier from 'eslint-config-prettier';
import vue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import vueParser from 'vue-eslint-parser';

const tsFiles = ['**/*.{ts,tsx,mts,cts}'];
const sourceFiles = [...tsFiles, '**/*.vue'];

const noEnum = {
  selector: 'TSEnumDeclaration',
  message: 'Use a string-literal union built from an as const list.',
};

// Row security reads these settings, so only TenantDb and SystemDb may write them.
const TENANT_SETTING_PATTERN = '/set_config|app\\.institution_id|app\\.actor/i';
const TENANT_SETTING_OWNERS = [
  'apps/api/src/platform/db/tenant-db.ts',
  'apps/api/src/platform/db/system-db.ts',
];
const tenantSettingMessage =
  'Only TenantDb and SystemDb may use set_config or the tenant settings app.institution_id and app.actor.';
const noTenantSettings = [
  { selector: `Literal[value=${TENANT_SETTING_PATTERN}]`, message: tenantSettingMessage },
  {
    selector: `TemplateElement[value.raw=${TENANT_SETTING_PATTERN}]`,
    message: tenantSettingMessage,
  },
];

const strictRules = {
  '@typescript-eslint/no-explicit-any': 'error',
  '@typescript-eslint/no-unsafe-argument': 'error',
  '@typescript-eslint/no-unsafe-assignment': 'error',
  '@typescript-eslint/no-unsafe-call': 'error',
  '@typescript-eslint/no-unsafe-member-access': 'error',
  '@typescript-eslint/no-unsafe-return': 'error',
  '@typescript-eslint/no-unsafe-unary-minus': 'error',
  '@typescript-eslint/no-unsafe-enum-comparison': 'error',
  '@typescript-eslint/no-unsafe-type-assertion': 'error',
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
  '@typescript-eslint/no-non-null-assertion': 'error',
  '@typescript-eslint/consistent-type-imports': 'error',
  '@typescript-eslint/switch-exhaustiveness-check': 'error',
  '@typescript-eslint/explicit-module-boundary-types': 'error',
  '@typescript-eslint/explicit-function-return-type': ['error', { allowExpressions: true }],
  '@typescript-eslint/no-unnecessary-condition': 'error',
  '@typescript-eslint/ban-ts-comment': [
    'error',
    { 'ts-expect-error': 'allow-with-description', 'ts-ignore': true, 'ts-nocheck': true },
  ],
  '@typescript-eslint/no-unsafe-function-type': 'error',
  '@typescript-eslint/no-wrapper-object-types': 'error',
  '@typescript-eslint/no-empty-object-type': 'error',
  '@typescript-eslint/naming-convention': [
    'error',
    { selector: 'typeLike', format: ['PascalCase'] },
    { selector: 'variable', format: ['camelCase', 'UPPER_CASE', 'PascalCase'] },
    { selector: 'function', format: ['camelCase', 'PascalCase'] },
  ],
  'no-console': 'error',
  'no-restricted-syntax': ['error', noEnum, ...noTenantSettings],
  'no-restricted-imports': [
    'error',
    {
      paths: ['process', 'node:process'].map((name) => ({
        name,
        message: 'Read the environment only through the typed config object.',
      })),
    },
  ],
  'no-restricted-properties': [
    'error',
    {
      object: 'process',
      property: 'env',
      message: 'Read the environment only through the typed config object.',
    },
  ],
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '.superpowers/**',
      '**/generated/**',
      'eslint.config.mjs',
      '.dependency-cruiser.cjs',
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['**/*'],
    plugins: { '@eslint-community/eslint-comments': comments },
    rules: {
      '@eslint-community/eslint-comments/require-description': ['error', { ignore: [] }],
      '@eslint-community/eslint-comments/no-unlimited-disable': 'error',
    },
  },
  {
    files: ['apps/**/*.{js,jsx,mjs}', 'packages/**/*.{js,jsx,mjs}'],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Program',
          message: 'Source files are TypeScript (docs/CODE-RULES.md section 1).',
        },
      ],
    },
  },
  js.configs.recommended,
  {
    files: sourceFiles,
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: strictRules,
  },
  {
    files: tsFiles,
    languageOptions: { globals: globals.node },
  },
  ...vue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      globals: globals.browser,
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      'vue/block-lang': ['error', { script: { lang: 'ts' } }],
      'vue/component-api-style': ['error', ['script-setup']],
      'vue/define-props-declaration': ['error', 'type-based'],
      'vue/define-emits-declaration': ['error', 'type-based'],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx,vue}'],
    plugins: { '@intlify/vue-i18n': i18n },
    rules: { '@intlify/vue-i18n/no-raw-text': 'error' },
  },
  {
    files: ['apps/api/src/config/config.ts'],
    rules: { 'no-restricted-properties': 'off', 'no-restricted-imports': 'off' },
  },
  {
    files: TENANT_SETTING_OWNERS,
    rules: { 'no-restricted-syntax': ['error', noEnum] },
  },
  {
    files: ['**/*.config.{ts,mts,cts}', 'apps/web/src/**/*.vue'],
    rules: { 'no-restricted-exports': 'off' },
  },
  {
    files: tsFiles,
    ignores: ['**/*.config.{ts,mts,cts}', '**/*.d.{ts,mts,cts}'],
    rules: {
      'no-restricted-exports': [
        'error',
        {
          restrictDefaultExports: {
            direct: true,
            named: true,
            defaultFrom: true,
            namedFrom: true,
            namespaceFrom: true,
          },
        },
      ],
    },
  },
  prettier,
);
