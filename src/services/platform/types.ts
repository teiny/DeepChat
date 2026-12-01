import type { Session, SessionSummary } from '../chat/types.js'
import type { LocalRepository } from '../data/local.js'
import type { WebDavSync } from '../sync/webdav.js'
import type { HttpRequest } from '../sync/webdav.js'

export type LocalFileReference = { sourceDeviceId: string; sourceDeviceName: string; originalPath: string; managed: boolean }
export type NativeFile = File & { nativePath: string; sourcePath?: string }
export type FileService = {
  prepare(id: string, file: File): Promise<LocalFileReference>
  release(id: string): void
  read(id: string): Promise<Blob | undefined>
  open(id: string): Promise<void>
  cleanup(sessions: Session[]): Promise<void>
}
export type Platform = {
  kind: 'web' | 'utools' | 'android'
  deviceId: string
  deviceName: string
  repository: LocalRepository
  sync: WebDavSync
  storage: {
    list(): Promise<SessionSummary[]>
    load(id: string): Promise<Session | undefined>
    save(session: Session): Promise<void>
    rename(id: string, title: string): Promise<void>
    remove(id: string): Promise<void>
    clear(): Promise<void>
    isDeleted(id: string): boolean
  }
  files: FileService
  settings: { get(key: string): string | null; set(key: string, value: string | null): void }
  on(type: 'sync' | 'enter', listener: () => void): () => void
  on(type: 'out', listener: (isKill: boolean) => void): () => void
  emit(type: 'sync' | 'enter' | 'out', value?: boolean): void
  openExternal(url: string): void
  copyText(text: string): Promise<boolean>
}
export type DesktopBridge = {
  deviceName: string
  deviceId: string
  request: HttpRequest
  files: {
    prepare(id: string, file: File): Promise<LocalFileReference>
    release(id: string): void
    read(id: string): Uint8Array | undefined
    open(id: string): void
    reconcile(sessions: Session[]): void
  }
  legacy(): { sessions: Session[]; settings: Record<string, string> }
  on(type: 'enter' | 'out', listener: (value?: boolean) => void): () => void
  openExternal(url: string): void
  copyText(text: string): void | Promise<void>
}
declare global { interface Window { chatDesktop?: DesktopBridge } }
