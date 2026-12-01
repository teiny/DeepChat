import { dominates, equalJson, mergeMaps, type VersionedRecord } from '../data/model.js'
import type { LocalRepository } from '../data/local.js'

export type WebDavConfig = { url: string; username: string; password: string; enabled: boolean }
export type HttpResult = { status: number; headers: Record<string, string>; text: string }
export type HttpRequest = (url: string, options: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<HttpResult>
type RemoteRecord = Omit<VersionedRecord, 'value'> & { file?: string; value?: string | null }
type Index = { schema: 1; records: Record<string, RemoteRecord>; garbage: string[] }
export type SyncStatus = { phase: 'disabled' | 'idle' | 'syncing' | 'error'; lastSuccess: number | null; error: string; pending: boolean }
const INDEX = 'deepseek-chat-v1-index.json'
const blobName = (record: VersionedRecord) => `deepseek-chat-${encodeURIComponent(record.id.slice(5))}-${record.revision}.json`
const safeFile = (name: unknown): name is string => typeof name === 'string' && /^deepseek-chat-[a-zA-Z0-9%_.-]+\.json$/.test(name) && name !== INDEX
const strongTag = (tag?: string) => typeof tag === 'string' && /^"[^"\r\n]+"$/.test(tag)
function requireStrongTag(response: HttpResult, url: string): string {
  const tag = response.headers.etag
  if (strongTag(tag)) { return tag }
  const reason = !tag
    ? 'WebDAV 无法读取 ETag，请检查服务响应和跨域暴露配置。'
    : tag.startsWith('W/') ? 'WebDAV 返回了弱 ETag，无法用于 If-Match 并发保护。' : 'WebDAV 返回的 ETag 格式无效，需使用双引号包围的强 ETag。'
  throw new Error([
    reason,
    '已停止写入以保护远端数据。',
    `请求：GET ${new URL(url).pathname}`,
    !tag ? '服务需返回强 ETag；浏览器还需 WebDAV 的文件 GET 响应包含 Access-Control-Expose-Headers: ETag，仅在 OPTIONS 响应设置无效。' : '请让 WebDAV 服务及反向代理返回真实的强 ETag，并支持 If-Match 条件写入。',
  ].join('\n'))
}
const sameRecords = (a: Record<string, VersionedRecord>, b: Record<string, VersionedRecord>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, record]) => {
    const other = b[id]
    return other && record.revision === other.revision && record.deleted === other.deleted
      && Object.keys(record.clock).length === Object.keys(other.clock).length
      && Object.entries(record.clock).every(([device, count]) => other.clock[device] === count)
  })
const basic = (text: string) => {
  const bytes = encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let result = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes.charCodeAt(i), b = bytes.charCodeAt(i + 1), c = bytes.charCodeAt(i + 2)
    result += alphabet[a >> 2] + alphabet[(a & 3) << 4 | (Number.isNaN(b) ? 0 : b >> 4)] + (Number.isNaN(b) ? '=' : alphabet[(b & 15) << 2 | (Number.isNaN(c) ? 0 : c >> 6)]) + (Number.isNaN(c) ? '=' : alphabet[c & 63])
  }
  return result
}
export function normalizeConfig(config: WebDavConfig): WebDavConfig {
  const url = new URL(config.url.trim())
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {throw new Error('请输入不含账号、参数或锚点的 HTTP(S) WebDAV 目录地址')}
  url.pathname = url.pathname.replace(/\/*$/, '/')
  return { ...config, url: url.href }
}
export class WebDavSync {
  status: SyncStatus = { phase: 'disabled', lastSuccess: null, error: '', pending: false }
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private controller: AbortController | undefined
  private again = false
  private stopped = false
  private failures = 0
  private retryAt = 0
  private unsubscribe: () => void
  constructor(private repo: LocalRepository, private config: () => WebDavConfig, private http: HttpRequest) {
    this.unsubscribe = repo.subscribe((remote, syncable) => { if (!remote && syncable) { this.status.pending = true; if (this.running) {this.again = true;} this.schedule() } })
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private emit() { for (const listener of this.listeners) {listener()} }
  schedule(delay = 1500) {
    clearTimeout(this.timer)
    if (this.stopped) {return}
    if (!this.config().enabled) { this.status.phase = 'disabled'; this.status.error = ''; this.emit(); return }
    this.emit()
    this.timer = setTimeout(() => { void this.sync().catch(() => {}) }, Math.max(delay, this.retryAt - Date.now()))
  }
  foreground() {
    if (this.running || this.stopped) { return }
    if (!this.status.pending && this.status.lastSuccess !== null && Date.now() - this.status.lastSuccess < 60000) { return }
    this.schedule(0)
  }
  async test(config: WebDavConfig) {
    const normalized = normalizeConfig(config)
    const name = `deepseek-chat-probe-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    try {
      const put = await this.send(normalized, name, 'PUT', '{}', { 'If-None-Match': '*' }, controller.signal)
      if (![200, 201, 204].includes(put.status)) {this.fail(put, normalized, 'PUT', name)}
      const get = await this.send(normalized, name, 'GET', undefined, {}, controller.signal)
      if (get.status !== 200) {this.fail(get, normalized, 'GET', name)}
      requireStrongTag(get, `${normalized.url}${name}`)
      const duplicate = await this.send(normalized, name, 'PUT', '{}', { 'If-None-Match': '*' }, controller.signal)
      if (duplicate.status !== 412) {
        if (![200, 201, 204].includes(duplicate.status)) {this.fail(duplicate, normalized, 'PUT', name)}
        throw new Error('服务未执行 If-None-Match 条件创建，无法安全初始化同步目录')
      }
      const wrong = await this.send(normalized, name, 'PUT', '{}', { 'If-Match': '"deepseek-invalid-etag"' }, controller.signal)
      if (wrong.status !== 412) {
        if (![200, 201, 204].includes(wrong.status)) {this.fail(wrong, normalized, 'PUT', name)}
        throw new Error('服务未执行 If-Match 条件写入，无法安全同步多设备数据')
      }
    } finally {
      clearTimeout(timer)
      await this.send(normalized, name, 'DELETE').catch(() => {})
    }
  }
  private fail(result: HttpResult, config: WebDavConfig, method: string, name: string): never {
    const hints: Record<number, string> = { 401: '账号或认证方式未被接受', 403: '服务器拒绝本次请求', 404: '目录或文件不存在', 409: '请先在 WebDAV 服务创建该目录', 507: 'WebDAV 空间不足' }
    const secrets = [config.password, encodeURIComponent(config.password), basic(`${config.username}:${config.password}`)].filter(Boolean).sort((a, b) => b.length - a.length)
    const redact = (text: string) => secrets.reduce((text, secret) => text.split(secret).join('***'), text)
    const body = redact(result.text).slice(0, 8192)
    const blocked = result.headers['cf-mitigated'] === 'challenge' || result.status === 403 && (/<title[^>]*>[^<]*Cloudflare/i.test(body) || /id=["']cf-error-details/i.test(body))
    const detail = blocked ? '检测到 Cloudflare 拦截页面，请核对本次请求的防护事件。' : body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)
    const lines = [
      `WebDAV ${result.status}：${hints[result.status] ?? '请求失败'}`,
      `请求：${method} ${new URL(`${config.url}${name}`).pathname}`,
      result.headers.server ? `服务：${result.headers.server}` : '',
      detail ? `响应：${detail}` : '',
      result.headers['cf-ray'] ? `Cloudflare Ray ID：${result.headers['cf-ray']}` : '',
    ]
    throw new Error(redact(lines.filter(Boolean).join('\n')))
  }
  private send(config: WebDavConfig, name: string, method: string, body?: string, extra: Record<string, string> = {}, signal?: AbortSignal) {
    return this.http(`${config.url}${name}`, { method, headers: {
      Authorization: `Basic ${basic(`${config.username}:${config.password}`)}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      ...extra,
    }, body, signal })
  }
  async sync(): Promise<void> {
    if (this.stopped) {return}
    if (this.running) { this.again = true; return this.running }
    const raw = this.config()
    if (!raw.enabled) { this.status.phase = 'disabled'; this.emit(); return }
    clearTimeout(this.timer)
    const controller = new AbortController()
    this.controller = controller
    const timer = setTimeout(() => this.controller?.abort(), 60000)
    this.status.phase = 'syncing'; this.status.error = ''; this.emit()
    this.running = (async () => {
      const config = normalizeConfig(raw)
      do {
        this.again = false
        await this.round(config, controller.signal)
      } while (this.again && !this.stopped)
      clearTimeout(this.timer)
      this.failures = 0; this.retryAt = 0
      this.status = { phase: 'idle', error: '', pending: false, lastSuccess: Date.now() }
    })().catch(error => {
      this.status.phase = 'error'
      this.status.error = error instanceof Error ? error.message : String(error)
      if (/fetch|network|网络|abort/i.test(this.status.error)) {this.status.error += '；请检查网络、HTTPS 和 WebDAV 跨域配置'}
      if (!this.stopped) {
        const delay = Math.min(30000 * 2 ** Math.min(this.failures++, 5), 600000)
        this.retryAt = Date.now() + delay
        this.schedule(delay)
      }
      throw error
    }).finally(() => { clearTimeout(timer); this.running = undefined; this.controller = undefined; this.emit() })
    return this.running
  }
  private async round(config: WebDavConfig, signal: AbortSignal) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const response = await this.send(config, INDEX, 'GET', undefined, {}, signal)
      if (![200, 404].includes(response.status)) {this.fail(response, config, 'GET', INDEX)}
      const tag = response.status === 200 ? requireStrongTag(response, `${config.url}${INDEX}`) : undefined
      const index: Index = response.status === 404 ? { schema: 1, records: {}, garbage: [] } : JSON.parse(response.text)
      if (index.schema !== 1 || !index.records || typeof index.records !== 'object' || Array.isArray(index.records)) {throw new Error('WebDAV 数据版本或清单格式不受支持')}
      const remote: Record<string, VersionedRecord> = {}
      let incomplete = false
      const local = this.repo.snapshot()
      for (const [id, record] of Object.entries(index.records)) {
        if (record.id !== id || !/^(chat:|pref:).+/.test(id) || !record.clock || typeof record.clock !== 'object' || Object.values(record.clock).some(count => !Number.isSafeInteger(count) || count < 0) || !/^[a-zA-Z0-9_-]+$/.test(record.revision) || typeof record.deleted !== 'boolean') {throw new Error('WebDAV 记录无效')}
        const meta = { id, revision: record.revision, clock: record.clock, deleted: record.deleted }
        if (record.deleted || id.startsWith('pref:')) {
          if (record.value !== undefined && record.value !== null && typeof record.value !== 'string') {throw new Error('WebDAV 偏好记录无效')}
          remote[id] = { ...meta, value: record.value ?? null }
        }
        else {
          if (!safeFile(record.file)) {throw new Error('WebDAV 会话文件名无效')}
          const known = local[id]
          // 合并结果必定使用本地内容时，仅需远端元数据；并发编辑仍读取完整远端会话。
          if (known && (known.deleted || known.revision === record.revision || dominates(known.clock, record.clock))) {remote[id] = { ...meta, value: known.value }}
          else {
            const blob = await this.send(config, record.file, 'GET', undefined, {}, signal)
            if (blob.status === 404) { incomplete = true; break }
            if (blob.status !== 200) {this.fail(blob, config, 'GET', record.file)}
            const value = JSON.parse(blob.text)
            if (value.id !== id.slice(5) || !Array.isArray(value.messages)) {throw new Error('WebDAV 会话内容无效')}
            remote[id] = { ...meta, value }
          }
        }
      }
      if (incomplete) {continue} // 另一设备刚替换清单并回收旧版本，重读最新清单。
      const merged = mergeMaps(local, remote)
      const next: Index = { schema: 1, records: {}, garbage: [...(index.garbage ?? [])].filter(safeFile) }
      for (const record of Object.values(merged)) {
        const { value, ...meta } = record
        if (record.deleted || record.id.startsWith('pref:')) {next.records[record.id] = { ...meta, value: record.deleted ? null : value as string | null }}
        else {
          const file = blobName(record)
          // 冲突合并只改变向量时沿用内容版本；内容文件不可变，清单最后提交。
          if (index.records[record.id]?.file !== file) {
            const put = await this.send(config, file, 'PUT', JSON.stringify(value), { 'If-None-Match': '*' }, signal)
            if (![200, 201, 204, 412].includes(put.status)) {this.fail(put, config, 'PUT', file)}
          }
          next.records[record.id] = { ...meta, file }
        }
      }
      const liveFiles = new Set(Object.values(next.records).map(record => record.file).filter(Boolean))
      for (const record of Object.values(index.records)) {if (record.file && !liveFiles.has(record.file)) { next.garbage.push(record.file) }}
      next.garbage = [...new Set(next.garbage)].filter(file => !liveFiles.has(file))
      const dirty = !equalJson(next.records, index.records) || next.garbage.length > 0
      if (dirty) {
        const put = await this.send(config, INDEX, 'PUT', JSON.stringify(next), response.status === 404 ? { 'If-None-Match': '*' } : { 'If-Match': tag || '' }, signal)
        if (put.status === 412) {continue}
        if (![200, 201, 204].includes(put.status)) {this.fail(put, config, 'PUT', INDEX)}
      }
      // 与最新本地状态再次合并，网络请求期间的新消息不会被旧快照覆盖。
      await this.repo.merge(merged)
      if (!sameRecords(this.repo.snapshot(), merged)) {this.again = true}
      if (next.garbage.length) {
        const remaining: string[] = []
        let failed: { response: HttpResult; file: string } | undefined
        for (const file of next.garbage) {
          const deleted = await this.send(config, file, 'DELETE', undefined, {}, signal)
          if (![200, 204, 404].includes(deleted.status)) { remaining.push(file); failed ??= { response: deleted, file } }
        }
        // 清理结果在下一轮 CAS 合并，失败项留在清单，后续同步继续重试。
        if (remaining.length !== next.garbage.length) {
          const latest = await this.send(config, INDEX, 'GET', undefined, {}, signal)
          if (latest.status !== 200) { this.fail(latest, config, 'GET', INDEX) }
          const latestTag = requireStrongTag(latest, `${config.url}${INDEX}`)
          const current: Index = JSON.parse(latest.text)
          const removed = new Set(next.garbage.filter(file => !remaining.includes(file)))
          current.garbage = current.garbage.filter(file => !removed.has(file))
          const committed = await this.send(config, INDEX, 'PUT', JSON.stringify(current), { 'If-Match': latestTag }, signal)
          if (committed.status === 412) { this.again = true }
          else if (![200, 201, 204].includes(committed.status)) { this.fail(committed, config, 'PUT', INDEX) }
        }
        if (failed) { this.fail(failed.response, config, 'DELETE', failed.file) }
      }
      return
    }
    throw new Error('其他设备正在频繁修改数据，请稍后同步')
  }
  async cancel() {
    clearTimeout(this.timer); this.controller?.abort()
    await this.running?.catch(() => {})
    clearTimeout(this.timer)
    this.failures = 0; this.retryAt = 0
    this.status.lastSuccess = null
  }
  stop() { this.stopped = true; clearTimeout(this.timer); this.controller?.abort(); this.unsubscribe(); this.listeners.clear() }
}
