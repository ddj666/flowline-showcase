import type { CreationClaim, RecoveryRecord, RecoveryScope, RecoveryStore } from './types'

/** 独立保存客户端恢复输入，按用户和环境隔离；这里不是业务数据库。 */

function createBrowserRecoveryStore(databaseName = 'flowline-client-recovery'): RecoveryStore {
  let connection: Promise<IDBDatabase> | undefined
  function open() {
    if (!connection) {
      connection = new Promise<IDBDatabase>((resolve, reject) => {
        if (!globalThis.indexedDB) {
          reject(new Error('浏览器本地恢复存储不可用，未发送本次操作。'))
          return
        }
        const request = indexedDB.open(databaseName, 1)
        request.onupgradeneeded = () => {
          const store = request.result.createObjectStore('recoveries', { keyPath: 'storageKey' })
          store.createIndex('by-scope', ['userId', 'environmentGeneration'])
        }
        request.onsuccess = () => {
          const db = request.result
          db.onversionchange = () => {
            db.close()
            connection = undefined
          }
          resolve(db)
        }
        request.onerror = () => reject(request.error ?? new Error('恢复存储打开失败。'))
        request.onblocked = () => reject(new Error('恢复存储升级被其他标签页阻止。'))
      }).catch((error: unknown) => {
        connection = undefined
        throw error
      })
    }
    return connection
  }
  function validate(scope: RecoveryScope) {
    if (!scope.userId || !scope.environmentGeneration) throw new Error('缺少当前用户或环境信息，不能访问恢复记录。')
  }
  // 使用结构化组合键，防止不同用户或环境下相同记录编号互相覆盖。
  function storageKey(scope: RecoveryScope, id: string) {
    return JSON.stringify([scope.userId, scope.environmentGeneration, id])
  }
  function creationKey(scope: RecoveryScope, action: string, editorId: string) {
    return JSON.stringify([scope.userId, scope.environmentGeneration, action, editorId])
  }
  // 等事务整体提交成功才返回，不能把单个写入请求成功当作输入已经可靠保存。
  async function transaction<T>(
    scope: RecoveryScope,
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore, done: (value: T) => void) => void,
  ): Promise<T> {
    validate(scope)
    const db = await open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('recoveries', mode)
      let result: T
      tx.oncomplete = () => resolve(result)
      tx.onerror = () => reject(tx.error ?? new Error('恢复存储事务失败。'))
      tx.onabort = () => reject(tx.error ?? new Error('恢复存储事务已中止。'))
      try {
        run(tx.objectStore('recoveries'), (value) => {
          result = value
        })
      } catch (error) {
        tx.abort()
        reject(error)
      }
    })
  }
  return {
    list: (scope) =>
      transaction<RecoveryRecord[]>(scope, 'readonly', (store, done) => {
        const request = store.index('by-scope').getAll([scope.userId, scope.environmentGeneration])
        request.onsuccess = () =>
          done(
            (request.result as Array<RecoveryRecord & { storageKey: string }>).map(
              ({ storageKey: _key, ...record }) => record,
            ),
          )
      }),
    put: (record) =>
      transaction<void>(record, 'readwrite', (store) => {
        store.put({ ...record, storageKey: storageKey(record, record.id) })
      }),
    claimCreation: (record, editorId) =>
      transaction<CreationClaim>(record, 'readwrite', (store, done) => {
        // The reservation has no by-scope index fields, so it stays out of the recovery list.
        const key = creationKey(record, record.action, editorId)
        const request = store.get(key)
        request.onsuccess = () => {
          const previous = request.result as Pick<CreationClaim, 'id' | 'operationId'> | undefined
          if (previous) {
            done({ id: previous.id, operationId: previous.operationId, acquired: previous.id === record.id })
            return
          }
          const { id, operationId } = record
          store.add({ storageKey: key, id, operationId })
          store.put({ ...record, creationEditorId: editorId, storageKey: storageKey(record, id) })
          done({ id, operationId, acquired: true })
        }
      }),
    attachResultTarget: (scope, id, targetId) =>
      transaction<boolean>(scope, 'readwrite', (store, done) => {
        const request = store.get(storageKey(scope, id))
        request.onsuccess = () => {
          const record = request.result as (RecoveryRecord & { storageKey: string }) | undefined
          if (!record || record.resultTargetId === targetId) {
            done(false)
            return
          }
          store.put({ ...record, resultTargetId: targetId })
          done(true)
        }
      }),
    remove: (scope, id, releaseCreation = false) =>
      transaction<void>(scope, 'readwrite', (store) => {
        const key = storageKey(scope, id)
        if (!releaseCreation) {
          store.delete(key)
          return
        }
        const request = store.get(key)
        request.onsuccess = () => {
          const record = request.result as RecoveryRecord | undefined
          if (record?.creationEditorId) {
            const reservationKey = creationKey(scope, record.action, record.creationEditorId)
            const reservation = store.get(reservationKey)
            reservation.onsuccess = () => {
              if (reservation.result?.id === id) store.delete(reservationKey)
            }
          }
          store.delete(key)
        }
      }),
  }
}

export const browserRecoveryStore = createBrowserRecoveryStore()
