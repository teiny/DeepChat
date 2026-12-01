import { emptyState, type StateDriver } from '../data/local.js'
import type { LocalState } from '../data/model.js'
import type { HttpRequest, HttpResult } from '../sync/webdav.js'
import type { FileService, NativeFile } from './types.js'
import { ServerSentEventDecoder, type ServerSentEvent } from '../api/sse.js'
import { createId } from '../../utils/id.js'
import { reportError } from '../../utils/report.js'

const DATA_KEY = 'deepseek-chat-v3'
let nativeWrites = Promise.resolve()
export const nativeDriver: StateDriver = {
  async read() { const value = uni.getStorageSync(DATA_KEY); return value ? JSON.parse(value) as LocalState : undefined },
  update(change) {
    const task = nativeWrites.then(async () => {
      const state = await this.read() ?? emptyState()
      if (state.schema !== 1) {throw new Error('本地数据版本不受支持')}
      change(state)
      uni.setStorageSync(DATA_KEY, JSON.stringify(state))
      return state
    })
    nativeWrites = task.then(() => {}, () => {})
    return task
  },
}
// App 逻辑层没有浏览器 fetch；HTML5+ XHR 支持响应增量及自定义请求头。
export const nativeHttp: HttpRequest = (url, options) => new Promise((resolve, reject) => {
  const Constructor = plus.net.XMLHttpRequest
  if (!Constructor) { reject(new Error('Android 网络模块不可用')); return }
  const xhr = new Constructor()
  const abort = () => xhr.abort()
  const finish = () => options.signal?.removeEventListener('abort', abort)
  xhr.open(options.method, url)
  xhr.timeout = 30000
  for (const [key, value] of Object.entries(options.headers)) {xhr.setRequestHeader(key, value)}
  xhr.onload = () => {
    finish()
    resolve({ status: xhr.status ?? 0, headers: parseHeaders(xhr.getAllResponseHeaders()), text: xhr.responseText ?? '' })
  }
  xhr.onerror = () => { finish(); reject(new Error('网络请求失败')) }
  xhr.ontimeout = () => { finish(); reject(new Error('网络请求超时')) }
  xhr.onabort = () => { finish(); reject(new Error('请求已取消')) }
  if (options.signal?.aborted) { reject(new Error('请求已取消')); return }
  options.signal?.addEventListener('abort', abort, { once: true })
  xhr.send(options.body)
})
const parseHeaders = (text: string) => Object.fromEntries(text.trim().split(/[\r\n]+/).filter(line => line.includes(':')).map(line => {
  const colon = line.indexOf(':')
  return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]
}))

export async function* nativeEvents(url: string, headers: Record<string, string>, body: string, signal: AbortSignal): AsyncGenerator<ServerSentEvent> {
  const Constructor = plus.net.XMLHttpRequest
  if (!Constructor) {throw new Error('Android 网络模块不可用')}
  const xhr = new Constructor()
  const decoder = new ServerSentEventDecoder()
  const queue: ServerSentEvent[] = []
  let consumed = 0
  let done = false
  let error: Error | undefined
  let wake: (() => void) | undefined
  const consume = () => {
    if ((xhr.status ?? 0) >= 200 && (xhr.status ?? 0) < 300) {
      const text = xhr.responseText || ''
      queue.push(...decoder.push(text.slice(consumed)))
      consumed = text.length
    }
    wake?.(); wake = undefined
  }
  const abort = () => xhr.abort()
  xhr.open('POST', url)
  // 流式生成允许持续响应；取消、网络错误及应用退出由调用方结束连接。
  xhr.timeout = 0
  for (const [key, value] of Object.entries(headers)) {xhr.setRequestHeader(key, value)}
  xhr.onreadystatechange = () => { if (xhr.readyState === 3) {consume()} }
  xhr.onprogress = consume
  xhr.onload = () => {
    consume()
    if ((xhr.status ?? 0) < 200 || (xhr.status ?? 0) >= 300) {error = Object.assign(new Error(xhr.responseText || `HTTP ${xhr.status}`), { status: xhr.status })}
    else if (!(xhr.getResponseHeader('Content-Type') || '').includes('text/event-stream')) {error = new Error('服务未返回 SSE 流')}
    queue.push(...decoder.end())
    done = true; wake?.()
  }
  xhr.onerror = () => { error = new Error('网络连接中断'); done = true; wake?.() }
  xhr.onabort = () => { done = true; wake?.() }
  if (signal.aborted) {return}
  signal.addEventListener('abort', abort, { once: true })
  xhr.send(body)
  try {
    while (!done || queue.length) {
      if (signal.aborted) {return}
      const event = queue.shift()
      if (event) {yield event}
      else if (!done) {await new Promise<void>(resolve => { wake = resolve })}
    }
    if (error) {throw error}
  } finally { signal.removeEventListener('abort', abort); xhr.abort() }
}

export async function nativeUpload(url: string, headers: Record<string, string>, file: NativeFile, purpose: string | null, signal?: AbortSignal): Promise<HttpResult> {
  let target = file.nativePath
  let compressed: string | undefined
  if (purpose === null) {
    const info = await uni.getImageInfo({ src: target })
    const edge = Math.max(info.width, info.height)
    if (edge > 4096) {
      const result = await uni.compressImage({ src: target, width: String(Math.max(1, Math.round(info.width * 4096 / edge))), height: String(Math.max(1, Math.round(info.height * 4096 / edge))), quality: 100 })
      compressed = result.tempFilePath
      target = compressed
    }
  }
  try {
    return await new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new Error('请求已取消')); return }
      const abort = () => task.abort()
      const task = uni.uploadFile({
        url, filePath: target, name: 'file', header: headers, formData: purpose ? { purpose } : {},
        success: result => resolve({ status: result.statusCode, text: result.data, headers: {} }),
        fail: error => reject(new Error(error.errMsg)),
        complete: () => signal?.removeEventListener('abort', abort),
      })
      signal?.addEventListener('abort', abort, { once: true })
    })
  } finally {
    if (compressed) {
      // 该路径仅来自本轮 compressImage 返回值，不接收同步数据或用户路径。
      const entry = await resolveEntry(compressed).catch(() => undefined)
      if (entry) { await new Promise<void>(resolve => entry.remove(() => resolve(), () => resolve())) }
    }
  }
}

type Entry = { path: string; name: string; size: number; type: string; source: string }
const FILES_KEY = 'deepseek-chat-files-v3'
const DIRECTORY = '_doc/deepseek-attachments/'
const resolveEntry = (path: string) => new Promise<PlusIoFileEntry>((resolve, reject) => plus.io.resolveLocalFileSystemURL(path, entry => resolve(entry as unknown as PlusIoFileEntry), reject))
const getDirectory = () => new Promise<PlusIoDirectoryEntry>((resolve, reject) => plus.io.resolveLocalFileSystemURL('_doc/', root => {
  (root as PlusIoDirectoryEntry).getDirectory('deepseek-attachments', { create: true }, resolve, reject)
}, reject))
export const ensureNativeDirectory = getDirectory
const removePrivateFile = async (path: string) => {
  const root = plus.io.convertLocalFileSystemURL(DIRECTORY)
  const actual = plus.io.convertLocalFileSystemURL(path)
  if (!actual.startsWith(root) || actual.slice(root.length).includes('/')) {throw new Error('拒绝清理附件目录外的文件')}
  const entry = await resolveEntry(path)
  await new Promise<void>((resolve, reject) => entry.remove(() => resolve(), reject))
}
export const removeNativeTemporaryFile = removePrivateFile
export function createNativeFiles(deviceId: string): FileService {
  const registry: Record<string, Entry> = JSON.parse(uni.getStorageSync(FILES_KEY) || '{}')
  const pending = new Set<string>()
  let referenced = new Set<string>()
  let scanned = false
  const persist = () => uni.setStorageSync(FILES_KEY, JSON.stringify(registry))
  const release = async (id: string) => {
    if (!registry[id] || pending.has(id) || referenced.has(id)) {return}
    try { await removePrivateFile(registry[id].path); Reflect.deleteProperty(registry, id); persist() }
    catch (error) { reportError('attachments deferred cleanup')(error) }
  }
  return {
    async prepare(id, source) {
      pending.add(id)
      const file = source as NativeFile
      if (!registry[id]) {
        const directory = await getDirectory()
        const entry = await resolveEntry(file.nativePath)
        const extension = file.name.match(/\.[a-zA-Z0-9]+$/)?.[0] || ''
        const copy = await new Promise<PlusIoFileEntry>((resolve, reject) => entry.copyTo(directory, id + extension, result => resolve(result as unknown as PlusIoFileEntry), reject))
        registry[id] = { path: copy.toLocalURL(), name: file.name, size: file.size, type: file.type, source: file.sourcePath || file.nativePath }
        persist()
        if (file.nativePath.startsWith('_doc/deepseek-attachments/pick-')) {await removePrivateFile(file.nativePath).catch(() => {})}
      }
      return { sourceDeviceId: deviceId, sourceDeviceName: 'Android', originalPath: registry[id].source, managed: true }
    },
    release(id) { pending.delete(id); void release(id) },
    async read(id) {
      const entry = registry[id]
      if (!entry) {return undefined}
      await resolveEntry(entry.path)
      return { name: entry.name, size: entry.size, type: entry.type, nativePath: entry.path } as unknown as Blob
    },
    async open(id) {
      const entry = registry[id]
      if (!entry) {throw new Error('本机附件不可用')}
      await resolveEntry(entry.path)
      if (entry.type.startsWith('image/')) { uni.previewImage({ urls: [entry.path] }); return }
      plus.runtime.openFile(entry.path, {}, () => uni.showToast({ title: '无法打开该文件，请安装对应应用', icon: 'none' }))
    },
    async cleanup(sessions) {
      referenced = new Set(sessions.flatMap(s => s.messages.flatMap(m => m.role === 'user' ? m.files.filter(f => f.sourceDeviceId === deviceId).map(f => f.id) : [])))
      for (const id of Object.keys(registry)) { if (referenced.has(id)) {pending.delete(id);} else {await release(id)} }
      if (!scanned) {
        const directory = await getDirectory()
        const reader = directory.createReader()
        const kept = new Set(Object.values(registry).map(entry => plus.io.convertLocalFileSystemURL(entry.path)))
        for (;;) {
          const entries = await new Promise<PlusIoDirectoryEntry[]>((resolve, reject) => reader.readEntries(result => resolve(result as unknown as PlusIoDirectoryEntry[]), reject))
          if (!entries.length) { break }
          for (const entry of entries) {
            const path = entry.toLocalURL()
            if (entry.isFile && !kept.has(plus.io.convertLocalFileSystemURL(path))) { await removePrivateFile(path) }
          }
        }
        scanned = true
      }
    },
  }
}
export async function discardPickedFiles(files: File[]) {
  for (const file of files) {
    const path = (file as NativeFile).nativePath
    if (path?.startsWith(`${DIRECTORY}pick-`)) { await removePrivateFile(path).catch(reportError('discard picked file')) }
  }
}

/** Android 系统文件选择器，使用 SAF 读取授权 URI，副本只写入应用私有目录。 */
/* oxlint-disable typescript/no-explicit-any -- HTML5+ Java 桥通过类名和方法名动态反射，返回 Java 代理对象。 */
export const chooseAndroidDocument = (): Promise<File[]> => new Promise((resolve, reject) => {
  // Android Java 桥的动态对象由运行时提供类型。
  const android = plus.android as any
  const activity = android.runtimeMainActivity()
  const Intent = android.importClass('android.content.Intent')
  const intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
  intent.setType('*/*')
  intent.addCategory(Intent.CATEGORY_OPENABLE)
  intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  const requestCode = 37651
  const previous = activity.onActivityResult
  activity.onActivityResult = async (request: number, result: number, data: any) => {
    if (request !== requestCode) { previous?.(request, result, data); return }
    activity.onActivityResult = previous
    if (result !== -1 || !data) { resolve([]); return }
    let input: any, output: any, cursor: any
    let target: string | undefined
    try {
      const uri = android.invoke(data, 'getData')
      const resolver = android.invoke(activity, 'getContentResolver')
      cursor = android.invoke(resolver, 'query', uri, null, null, null, null)
      let name = '附件'
      if (cursor && android.invoke(cursor, 'moveToFirst')) {
        const column = android.invoke(cursor, 'getColumnIndex', '_display_name')
        if (column >= 0) {name = android.invoke(cursor, 'getString', column)}
      }
      const type = android.invoke(resolver, 'getType', uri) || ''
      await getDirectory()
      target = `${DIRECTORY}pick-${createId()}${name.match(/\.[a-zA-Z0-9]+$/)?.[0] || ''}`
      const Output = android.importClass('java.io.FileOutputStream')
      const ReflectArray = android.importClass('java.lang.reflect.Array')
      const Byte = android.importClass('java.lang.Byte')
      input = android.invoke(resolver, 'openInputStream', uri)
      output = new Output(plus.io.convertLocalFileSystemURL(target))
      const buffer = ReflectArray.newInstance(Byte.TYPE, 16384)
      let size = 0, count: number
      while ((count = android.invoke(input, 'read', buffer)) !== -1) {
        size += count
        if (size > 64 * 1024 * 1024) {throw new Error('文件不能超过 64 MB')}
        android.invoke(output, 'write', buffer, 0, count)
      }
      android.invoke(output, 'flush')
      resolve([{ name, size, type, nativePath: target, sourcePath: String(android.invoke(uri, 'toString')) } as NativeFile])
    } catch (error) { if (target) {await removePrivateFile(target).catch(() => {});} reject(error) }
    finally { if (cursor) {android.invoke(cursor, 'close');} if (input) {android.invoke(input, 'close');} if (output) {android.invoke(output, 'close')} }
  }
  activity.startActivityForResult(intent, requestCode)
})
/* oxlint-enable typescript/no-explicit-any */
