import * as Crypto from 'expo-crypto'
import { File } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import * as SQLite from 'expo-sqlite'

const database = 'flowline-check.db'
const keyName = 'flowline.check.key.v1'
const select = 'SELECT id FROM sample WHERE slot = 1'
const missing = new Error('密钥缺失，已保留原数据库')

async function read(key: string | null, create = false) {
  if (!key || !/^[a-f0-9]{64}$/.test(key)) throw missing
  const db = await SQLite.openDatabaseAsync(database, { useNewConnection: true })
  try {
    const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version')
    if (!cipher?.cipher_version) throw new Error('SQLCipher unavailable')
    await db.execAsync(`PRAGMA key = "x'${key}'"`)
    if (create) {
      await db.withTransactionAsync(async () => {
        await db.execAsync('CREATE TABLE sample (slot INTEGER PRIMARY KEY, id TEXT NOT NULL)')
        await db.runAsync('INSERT INTO sample VALUES (1, ?)', Crypto.randomUUID())
      })
    }
    const row = await db.getFirstAsync<{ id: string }>(select)
    if (!row?.id) throw new Error('Missing sample')
    return { id: row.id, version: cipher.cipher_version }
  } finally {
    await db.closeAsync()
  }
}

async function verify() {
  const directory = SQLite.defaultDatabaseDirectory
  const file = new File(directory.startsWith('/') ? 'file://' + directory : directory, database)
  const existing = file.exists
  let key = await SecureStore.getItemAsync(keyName)
  if (!existing && !key) {
    const bytes = await Crypto.getRandomBytesAsync(32)
    await SecureStore.setItemAsync(keyName, Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''))
    key = await SecureStore.getItemAsync(keyName)
  }
  if (!key) throw missing
  const first = await read(key, !existing)
  const wrong = (key.startsWith('0') ? '1' : '0') + key.slice(1)
  let rejected = false
  try {
    await read(wrong)
  } catch (error) {
    rejected = /not a database|SQLITE_NOTADB|code 26/i.test(String(error))
  }
  if (!rejected) throw new Error('Wrong key check failed')
  try {
    await read(null)
    throw new Error('Missing key check failed')
  } catch (error) {
    if (error !== missing) throw error
  }
  const reopened = await read(await SecureStore.getItemAsync(keyName))
  if (first.id !== reopened.id) throw new Error('Sample changed')
  return { ...first, existing }
}

let running: ReturnType<typeof verify> | undefined
export function verifyStorage() {
  return (running ??= verify().finally(() => {
    running = undefined
  }))
}
