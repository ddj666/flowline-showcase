import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv, normalizePath } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const certFile = process.env.FLOWLINE_TLS_CERT_FILE
  const keyFile = process.env.FLOWLINE_TLS_KEY_FILE
  if (Boolean(certFile) !== Boolean(keyFile)) {
    throw new Error('本地 HTTPS 需要同时配置证书文件和私钥文件。')
  }
  const https = certFile && keyFile ? { cert: readFileSync(certFile), key: readFileSync(keyFile) } : undefined
  const ignoredDirectories = ['.local-backups', '.pnpm-store', 'logs'].map((directory) =>
    normalizePath(resolve(import.meta.dirname, directory)),
  )
  const apiProxy = {
    '/api': {
      target: env.VITE_API_TARGET || 'http://127.0.0.1:8080',
      changeOrigin: true,
    },
  }

  return {
    plugins: [react()],
    resolve: { alias: { '@': resolve(import.meta.dirname, 'src') } },
    server: {
      proxy: apiProxy,
      https,
      watch: {
        // 本地备份、依赖缓存和运行日志不参与页面热更新。
        ignored: (filePath) => {
          const path = normalizePath(filePath)
          return ignoredDirectories.some((directory) => path === directory || path.startsWith(`${directory}/`))
        },
      },
    },
    preview: { proxy: apiProxy, https },
  }
})
