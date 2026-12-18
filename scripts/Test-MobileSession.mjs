import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

const env = parseEnv(readFileSync('backend/.env', 'utf8'))
if (!env.FLOWLINE_DB_NAME.endsWith('_test') || env.FLOWLINE_HTTP_ADDR !== '127.0.0.1:8080') throw Error('仅用于本机测试环境')
const origin = env.FLOWLINE_FRONTEND_ORIGIN
const credentials = { account: 'manager', password: env.FLOWLINE_DEMO_PASSWORD }
const web = '/session'
const app = '/mobile/session'
async function call(path, code, body, headers = {}) {
  const res = await fetch('http://127.0.0.1:8080/api' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error',
    body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers },
  })
  if (res.status !== code) throw Error(path.split('/').at(-1) + ' expected ' + code + ' got ' + res.status)
  const data = res.status === 204 ? {} : await res.json()
  if (path.startsWith(app) && res.headers.has('set-cookie')) throw Error('mobile cookie')
  if (path.startsWith(web) && 'refreshToken' in data) throw Error('web refresh leak')
  const cookie = res.headers.get('set-cookie')?.match(/flowline_refresh=([^;]+)/)?.[1]
  return { ...data, refreshToken: cookie ?? data.refreshToken }
}
function bearer(s) {
  return { Authorization: 'Bearer ' + s.accessToken, 'X-Environment-Generation': s.environmentGeneration }
}
function mutate(base, s, action, code, access = s) {
  const token = s.refreshToken
  return call(base + '/' + s.sessionId + '/' + action, code,
    base === app ? { refreshToken: token } : {},
    { ...(action === 'logout' ? bearer(access) : {}), ...(base === web ? { origin, cookie: 'flowline_refresh=' + token } : {}) })
}
await call(web + '/login', 403, credentials)
await call(web + '/login', 403, credentials, { origin: 'https://example.invalid' })
const w = await call(web + '/login', 200, credentials, { origin })
const a = await call(app + '/login', 200, credentials)
await call(app + '/' + w.sessionId + '/refresh', 400, {}, { cookie: 'flowline_refresh=' + w.refreshToken })
for (const action of ['refresh', 'logout']) {
  await mutate(web, a, action, 401)
  await mutate(app, w, action, 401)
}
await mutate(app, a, 'logout', 401, w)
await call(web + '/' + a.sessionId + '/logout', 401, {}, { origin, ...bearer(a) })
await call(app + '/' + w.sessionId + '/logout', 401, {}, bearer(w))
for (const [base, old] of [[web, w], [app, a]]) {
  const s = await mutate(base, old, 'refresh', 200)
  if (!s.refreshToken || s.refreshToken === old.refreshToken || s.user.id !== old.user.id) throw Error('rotation')
  await call('/tasks', 200, undefined, bearer(s))
  await mutate(base, s, 'logout', 204)
  await call('/tasks', 401, undefined, bearer(s))
  await mutate(base, s, 'refresh', 401)
}
console.log('A02 OK')
