import { createId } from '../../utils/id.js'
import { clone, equalJson, mergeMaps, type LocalState, type RecordValue, type VersionedRecord } from './model.js'
import { toSessionSummary, type Session } from '../chat/types.js'

export interface StateDriver {
  read(): Promise<LocalState | undefined>
  update(change: (state: LocalState) => void): Promise<LocalState>
}
export const emptyState = (): LocalState => ({ schema: 1, deviceId: createId(), records: {}, local: {} })

export class LocalRepository {
  state = emptyState()
  private expected = new Map<string, string>()
  private listeners = new Set<(remote: boolean, syncable: boolean) => void>()
  constructor(private driver: StateDriver) {}
  async init() {
    this.state = await this.driver.update(() => {})
  }
  subscribe(listener: (remote: boolean, syncable: boolean) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  private notify(remote: boolean, syncable = true) { for (const listener of this.listeners) {listener(remote, syncable)} }
  async reload() {
    this.state = await this.driver.read() ?? this.state
    this.notify(true)
  }
  private async change(action: (state: LocalState) => boolean, remote = false, syncable = true) {
    let changed = false
    this.state = await this.driver.update(state => { changed = action(state) })
    if (changed) { this.notify(remote, syncable) }
  }
  snapshot() { return clone(this.state.records) }
  async merge(records: Record<string, VersionedRecord>) {
    await this.change(state => { state.records = mergeMaps(state.records, records); return true }, true)
  }
  async put(id: string, value: RecordValue, deleted = false, checkRevision = false) {
    let written: string | undefined
    const nextValue = clone(value)
    await this.change(state => {
      const previous = state.records[id]
      if (previous?.deleted && !deleted) {
        const error = new Error('该聊天已删除')
        error.name = 'SessionDeletedError'
        throw error
      }
      if (checkRevision && this.expected.has(id) && this.expected.get(id) !== previous?.revision) {
        const error = new Error('其他设备已更新该聊天')
        error.name = 'SessionConflictError'
        throw error
      }
      if (previous && previous.deleted === deleted && equalJson(previous.value, nextValue)) {
        written = previous.revision
        return false
      }
      const clock = { ...previous?.clock }
      clock[state.deviceId] = (clock[state.deviceId] ?? 0) + 1
      state.records[id] = { id, value: nextValue, deleted, clock, revision: createId() }
      written = state.records[id].revision
      return true
    })
    if (written && checkRevision) {this.expected.set(id, written)}
  }
  list = async () => Object.values(this.state.records)
    .filter(record => record.id.startsWith('chat:') && !record.deleted)
    .map(record => toSessionSummary(record.value as Session))
  load = async (id: string) => {
    const record = this.state.records[`chat:${id}`]
    if (record) {this.expected.set(`chat:${id}`, record.revision)}
    return record && !record.deleted ? clone(record.value as Session) : undefined
  }
  save = (session: Session) => this.put(`chat:${session.id}`, session, false, true)
  async preserveConflict(session: Session): Promise<Session> {
    const revision = this.expected.get(`chat:${session.id}`)
    let id = revision ? `${session.id}-conflict-${revision}` : createId()
    if (this.isDeleted(id)) {id = createId()}
    const existing = await this.load(id)
    const copy = { ...session, id, title: existing?.title || `${session.title || '未命名会话'}（本机冲突副本）` }
    await this.save(copy)
    return copy
  }
  rename = async (id: string, title: string) => {
    const session = await this.load(id)
    if (session && session.title !== title) {await this.save({ ...session, title, updatedAt: Date.now() })}
  }
  remove = (id: string) => this.put(`chat:${id}`, null, true)
  clear = async () => { for (const session of await this.list()) {await this.remove(session.id)} }
  isDeleted = (id: string) => this.state.records[`chat:${id}`]?.deleted === true
  getSetting(key: string) {
    return key === 'chat-demo:api-key' || key.startsWith('local:')
      ? this.state.local[key] ?? null
      : this.state.records[`pref:${key}`]?.value as string | null ?? null
  }
  async setSetting(key: string, value: string | null) {
    if (key === 'chat-demo:api-key' || key.startsWith('local:')) {
      // 仍通知本机其他页面刷新配置，但不触发 WebDAV。
      await this.change(state => {
        if ((state.local[key] ?? null) === value) { return false }
        if (value === null) {Reflect.deleteProperty(state.local, key)}
        else {state.local[key] = value}
        return true
      }, false, false)
    } else {await this.put(`pref:${key}`, value)}
  }
  sessions(): Session[] {
    return Object.values(this.state.records)
      .filter(record => record.id.startsWith('chat:') && !record.deleted)
      .map(record => record.value as Session)
  }
}
