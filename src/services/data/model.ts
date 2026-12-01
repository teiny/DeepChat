import type { Session } from '../chat/types.js'

export type Clock = Record<string, number>
export type RecordValue = Session | string | null
export type VersionedRecord = {
  id: string
  revision: string
  clock: Clock
  deleted: boolean
  value: RecordValue
}
export type LocalState = {
  schema: 1
  deviceId: string
  records: Record<string, VersionedRecord>
  local: Record<string, string>
}
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
/** JSON 对象的字段顺序不影响内容；数组顺序仍有意义。 */
export function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) { return true }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') { return false }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => equalJson(value, b[index]))
  }
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>, keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equalJson(left[key], right[key]))
}
export const joinedClock = (a: Clock, b: Clock): Clock => {
  const result = { ...a }
  for (const [id, count] of Object.entries(b)) {result[id] = Math.max(result[id] ?? 0, count)}
  return result
}
export const dominates = (a: Clock, b: Clock) =>
  Object.entries(b).every(([id, count]) => (a[id] ?? 0) >= count)

/** 相同会话的离线并发更新保留两个完整分支；删除始终获胜，旧设备不能复活它。 */
export function mergeRecords(a: VersionedRecord, b: VersionedRecord): VersionedRecord[] {
  if (a.revision === b.revision) {return [{ ...a, clock: joinedClock(a.clock, b.clock) }]}
  const clock = joinedClock(a.clock, b.clock)
  if (a.deleted || b.deleted) {
    const deleted = a.deleted && b.deleted ? (a.revision > b.revision ? a : b) : a.deleted ? a : b
    return [{ ...deleted, clock }]
  }
  if (dominates(a.clock, b.clock)) {return [a]}
  if (dominates(b.clock, a.clock)) {return [b]}
  const [winner, loser] = a.revision > b.revision ? [a, b] : [b, a]
  if (!a.id.startsWith('chat:')) {return [{ ...winner, clock }]}
  const session = clone(loser.value as Session)
  const id = `${session.id}-conflict-${loser.revision}`
  session.id = id
  session.title = `${session.title || '未命名会话'}（冲突副本）`
  return [
    { ...winner, clock },
    { ...loser, id: `chat:${id}`, value: session },
  ]
}

export function mergeMaps(
  a: Record<string, VersionedRecord>,
  b: Record<string, VersionedRecord>,
): Record<string, VersionedRecord> {
  const result = clone(a)
  for (const record of Object.values(b)) {
    const merged = result[record.id] ? mergeRecords(result[record.id], record) : [record]
    for (const next of merged) {
      const existing = result[next.id]
      result[next.id] = existing && next.id !== record.id
        ? mergeRecords(existing, next)[0]
        : next
    }
  }
  return result
}
