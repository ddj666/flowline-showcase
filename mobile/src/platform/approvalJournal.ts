import * as Crypto from 'expo-crypto'
import { File } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import * as SQLite from 'expo-sqlite'
import type { Pending } from '@flowline/core/decision'

const name = 'flowline-approvals.db'
const secret = 'flowline.approvals.key.v1'
let opening: Promise<SQLite.SQLiteDatabase> | undefined

async function open() {
  const dir = SQLite.defaultDatabaseDirectory
  const file = new File(dir.startsWith('/') ? 'file://' + dir : dir, name)
  let key = await SecureStore.getItemAsync(secret)
  if (!key && !file.exists) {
    const bytes = await Crypto.getRandomBytesAsync(32)
    await SecureStore.setItemAsync(secret, Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''))
    key = await SecureStore.getItemAsync(secret)
  }
  if (!key || !/^[0-9a-f]{64}$/.test(key)) throw new Error('无法读取审批密钥')
  const db = await SQLite.openDatabaseAsync(name, { useNewConnection: true })
  try {
    const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version')
    if (!cipher?.cipher_version) throw new Error('缺少 SQLCipher')
    await db.execAsync(`PRAGMA key = "x'${key}'"`)
    await db.execAsync(
      'CREATE TABLE IF NOT EXISTS pending (owner TEXT NOT NULL, task TEXT NOT NULL, operation TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, PRIMARY KEY(owner,task))',
    )
    return db
  } catch (err) {
    await db.closeAsync()
    throw err
  }
}
function database() {
  return (opening ??= open().catch((error) => {
    opening = undefined
    throw error
  }))
}
export async function listPending(owner: string) {
  const rows = await (
    await database()
  ).getAllAsync<{ task: string; operation: string; payload: string }>(
    'SELECT task,operation,payload FROM pending WHERE owner=?',
    owner,
  )
  return rows.map((row) => {
    const p = JSON.parse(row.payload) as Pending
    if (row.task !== p.taskId || row.operation !== p.operationId) throw new Error('待确认记录异常')
    return p
  })
}
export async function savePending(owner: string, p: Pending) {
  await (
    await database()
  ).runAsync('INSERT INTO pending VALUES(?,?,?,?)', owner, p.taskId, p.operationId, JSON.stringify(p))
}
export async function removePending(owner: string, p: Pending) {
  await (
    await database()
  ).runAsync('DELETE FROM pending WHERE owner=? AND task=? AND operation=?', owner, p.taskId, p.operationId)
}
