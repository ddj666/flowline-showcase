const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const enhance = config.server.enhanceMiddleware
const paths = new Set(['/api/health', '/api/ready', '/api/status/redis'])

// Expo Go 仅通过本机开发服务器读取公开探针，不转发请求头或凭证。
config.server.enhanceMiddleware = (middleware, server) => {
  const next = enhance ? enhance(middleware, server) : middleware
  return async (req, res, done) => {
    if (!req.url.startsWith('/flowline/')) return next(req, res, done)
    const path = req.url.slice('/flowline'.length)
    if (req.method !== 'GET' || !paths.has(path)) {
      res.writeHead(404).end()
      return
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    try {
      const response = await fetch('http://127.0.0.1:8080' + path, {
        redirect: 'error',
        signal: AbortSignal.timeout(4500),
      })
      const { status, code } = await response.json()
      res.writeHead(response.status).end(JSON.stringify({ status, code }))
    } catch {
      res.writeHead(502).end('{}')
    }
  }
}

module.exports = config
