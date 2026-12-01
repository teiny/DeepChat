import { platform as plugin } from '../platform/index.js'
import type { Session, SessionSummary } from './types.js'

export const loadSessionSummaries = async (): Promise<SessionSummary[]> => plugin().storage.list()
export const loadSession = async (id: string): Promise<Session | undefined> =>
  plugin().storage.load(id)
export const saveSession = async (session: Session): Promise<void> => plugin().storage.save(session)
export const renameSession = async (id: string, title: string): Promise<void> =>
  plugin().storage.rename(id, title)
export const deleteSession = async (id: string): Promise<void> => plugin().storage.remove(id)
export const clearSessions = async (): Promise<void> => plugin().storage.clear()
export const saveConflictCopy = async (session: Session): Promise<Session> => {
  const copy = await plugin().repository.preserveConflict(session)
  await plugin().files.cleanup(plugin().repository.sessions())
  return copy
}
export const loadFile = async (id: string): Promise<Blob | undefined> => plugin().files.read(id)
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
