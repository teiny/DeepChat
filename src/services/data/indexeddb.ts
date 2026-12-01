import { emptyState, type StateDriver } from './local.js'
import type { LocalState } from './model.js'

let connection: Promise<IDBDatabase> | undefined
export const openDatabase = () => connection ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('deepseek-chat-v3', 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore('state')
    request.result.createObjectStore('files')
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
  request.onblocked = () => reject(new Error('请关闭其他旧版本页面后重试'))
})

export const indexedDbDriver: StateDriver = {
  async read() {
    const db = await openDatabase()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('state')
      const request = tx.objectStore('state').get('root')
      request.onsuccess = () => resolve(request.result as LocalState | undefined)
      request.onerror = () => reject(request.error)
    })
  },
  async update(change) {
    const db = await openDatabase()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite')
      const store = tx.objectStore('state')
      const request = store.get('root')
      let state: LocalState
      let failure: unknown
      request.onsuccess = () => {
        try {
          state = request.result ?? emptyState()
          if (state.schema !== 1) {throw new Error('本地数据版本不受支持')}
          change(state)
          store.put(state, 'root')
        } catch (error) { failure = error; tx.abort() }
      }
      tx.oncomplete = () => resolve(state)
      tx.onabort = tx.onerror = () => reject(failure ?? tx.error)
    })
  },
}

export async function fileTransaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('files', mode)
    const request = action(tx.objectStore('files'))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = tx.onerror = () => reject(tx.error)
  })
}
