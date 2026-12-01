import { fileTransaction } from '../data/indexeddb.js'
import type { FileService } from './types.js'
import { reportError } from '../../utils/report.js'

type StoredFile = { id: string; blob: File }
export function createWebFiles(deviceId: string, deviceName: string): FileService {
  const drafts = new Set<string>()
  let references = new Set<string>()
  return {
    async prepare(id, file) {
      drafts.add(id)
      await fileTransaction('readwrite', store => store.put({ id, blob: file }, id))
      return { sourceDeviceId: deviceId, sourceDeviceName: deviceName, originalPath: `浏览器本机文件：${file.name}`, managed: true }
    },
    release(id) {
      drafts.delete(id)
      if (!references.has(id)) {void fileTransaction('readwrite', store => store.delete(id)).catch(reportError('release attachment'))}
    },
    async read(id) { return (await fileTransaction('readonly', store => store.get(id)) as StoredFile | undefined)?.blob },
    async open(id) {
      const file = await this.read(id)
      if (!file) {throw new Error('本机附件已清理或不可用')}
      const url = URL.createObjectURL(file)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = (file as File).name || '附件'
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    },
    async cleanup(sessions) {
      references = new Set(sessions.flatMap(s => s.messages.flatMap(m => m.role === 'user' ? m.files.filter(f => f.sourceDeviceId === deviceId).map(f => f.id) : [])))
      const keys = await fileTransaction('readonly', store => store.getAllKeys())
      for (const key of keys) {
        const id = String(key)
        if (references.has(id)) {drafts.delete(id)}
        else if (!drafts.has(id)) {await fileTransaction('readwrite', store => store.delete(key))}
      }
    },
  }
}
