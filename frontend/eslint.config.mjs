import js from '@eslint/js'
import { defineConfig } from 'eslint/config'
import prettier from 'eslint-config-prettier/flat'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import { dirname, relative, resolve, sep } from 'node:path'
import tseslint from 'typescript-eslint'

const noTypeScriptSuffix = {
  regex: '^(?:\\.{1,2}/|@/).+\\.tsx?$',
  message: '省略项目 TypeScript 导入的文件后缀。',
}

const sourceRoot = resolve(import.meta.dirname, 'src')

const moduleBoundary = {
  meta: {
    messages: {
      shared: 'shared 不能依赖 feature 或 app。',
      app: 'feature 不能依赖 app，组装由 app 层完成。',
      feature: '跨 feature 只能从 @/features/<name> 入口导入。',
    },
  },
  create(context) {
    const filename = context.physicalFilename
    const [sourceLayer, sourceFeature] = relative(sourceRoot, filename).split(sep)

    function checkSource(node) {
      const source =
        node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : node?.value
      if (typeof source !== 'string') return
      const [pathname] = source.split(/[?#]/)
      let target
      if (pathname.startsWith('@/')) target = resolve(sourceRoot, `.${pathname.slice(1)}`)
      else if (pathname.startsWith('/src/')) target = resolve(import.meta.dirname, `.${pathname}`)
      else if (pathname.startsWith('./') || pathname.startsWith('../')) target = resolve(dirname(filename), pathname)
      else return

      const [targetLayer, targetFeature] = relative(sourceRoot, target).split(sep)
      if (sourceLayer === 'shared' && (targetLayer === 'features' || targetLayer === 'app')) {
        context.report({ node, messageId: 'shared' })
      } else if (sourceLayer === 'features' && targetLayer === 'app') {
        context.report({ node, messageId: 'app' })
      } else if (
        sourceLayer === 'features' &&
        targetLayer === 'features' &&
        sourceFeature !== targetFeature &&
        source !== `@/features/${targetFeature}`
      ) {
        context.report({ node, messageId: 'feature' })
      }
    }

    const check = (node) => checkSource(node.source)
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
      TSExternalModuleReference: (node) => checkSource(node.expression),
    }
  },
}

export default defineConfig(
  {
    files: [
      'src/**/*.{ts,tsx}',
      '*.config.{mjs,ts}',
      'build-checked.mjs',
      'scripts/sync-contract.mjs',
      'e2e/browser.mjs',
    ],
    extends: [js.configs.recommended, tseslint.configs.recommended, prettier],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true, argsIgnorePattern: '^_' }],
      'no-restricted-imports': ['error', { patterns: [noTypeScriptSuffix] }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  {
    files: ['src/{shared,features}/**/*.{ts,tsx}'],
    plugins: { flowline: { rules: { 'module-boundary': moduleBoundary } } },
    rules: { 'flowline/module-boundary': 'error' },
  },
  {
    files: ['*.config.{mjs,ts}', 'build-checked.mjs', 'scripts/sync-contract.mjs', 'e2e/browser.mjs'],
    languageOptions: { globals: globals.node },
  },
)
