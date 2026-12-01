import { LocalRepository } from '../data/local.js'
import { indexedDbDriver } from '../data/indexeddb.js'
import { WebDavSync, type WebDavConfig, type HttpRequest } from '../sync/webdav.js'
import { createWebFiles } from './web-files.js'
import type { DesktopBridge, Platform } from './types.js'
import { reportError } from '../../utils/report.js'

export type { LocalFileReference, Platform, NativeFile } from './types.js'
let current: Platform
let initialization: Promise<Platform> | undefined
let initialized = false
export const platform = (): Platform => {
  if (!current) {throw new Error('本地数据尚未初始化')}
  return current
}
export const defaultWebDav = (): WebDavConfig => ({ url: '', username: '', password: '', enabled: false })
export const readWebDav = (): WebDavConfig => {
  try { return { ...defaultWebDav(), ...JSON.parse(current.settings.get('local:webdav') || '{}') } }
  catch { return defaultWebDav() }
}
export async function saveWebDav(config: WebDavConfig) {
  await current.sync.cancel()
  await current.repository.setSetting('local:webdav', JSON.stringify(config))
  current.sync.schedule(0)
}
const webHttp: HttpRequest = async (url, options) => {
  const response = await fetch(url, { ...options, cache: 'no-store', credentials: 'omit', redirect: 'error' })
  return { status: response.status, headers: Object.fromEntries(response.headers.entries()), text: await response.text() }
}

export function initializePlatform(): Promise<Platform> {
  if (initialized) { return Promise.resolve(current) }
  if (initialization) { return initialization }
  initialization = createPlatform().then(runtime => { initialized = true; return runtime }).catch(error => {
    current?.sync.stop()
    throw error
  }).finally(() => { initialization = undefined })
  return initialization
}
async function createPlatform(): Promise<Platform> {
  let desktop: DesktopBridge | undefined
  let kind: Platform['kind'] = 'web'
  let driver = indexedDbDriver
  let http = webHttp
  // #ifdef H5
  desktop = window.chatDesktop
  if (desktop) {kind = 'utools'; http = desktop.request}
  // #endif
  // #ifdef APP-PLUS
  const native = await import('./native.js')
  driver = native.nativeDriver
  http = native.nativeHttp
  kind = 'android'
  // #endif
  const repository = new LocalRepository(driver)
  await repository.init()
  const deviceId = desktop?.deviceId ?? repository.state.deviceId
  const deviceName = desktop?.deviceName ?? (kind === 'android' ? 'Android' : 'Web 浏览器')
  let files = createWebFiles(deviceId, deviceName)
  if (desktop) {
    const host = desktop
    files = {
      prepare: host.files.prepare,
      release: host.files.release,
      read: async id => { const bytes = host.files.read(id); return bytes ? new Blob([new Uint8Array(bytes)]) : undefined },
      open: async id => host.files.open(id),
      cleanup: async sessions => host.files.reconcile(sessions),
    }
  }
  // #ifdef APP-PLUS
  files = native.createNativeFiles(deviceId)
  // #endif
  const listeners: Record<string, Set<(value?: boolean) => void>> = { sync: new Set(), enter: new Set(), out: new Set() }
  const sync = new WebDavSync(repository, readWebDav, http)
  const cleanup = () => files.cleanup(repository.sessions()).catch(reportError('attachments cleanup'))
  const storage = {
    list: repository.list,
    load: repository.load,
    isDeleted: repository.isDeleted,
    save: async (session: Parameters<typeof repository.save>[0]) => { await repository.save(session); await cleanup() },
    rename: repository.rename,
    remove: async (id: string) => { await repository.remove(id); await cleanup() },
    clear: async () => { await repository.clear(); await cleanup() },
  }
  current = {
    kind, deviceId, deviceName, repository, sync, storage, files,
    settings: {
      get: key => repository.getSetting(key),
      set: (key, value) => { void repository.setSetting(key, value).catch(error => {
        sync.status.error = `本地设置保存失败：${String(error)}`
        sync.status.phase = 'error'
        reportError('local settings')(error)
      }) },
    },
    on: (type: string, listener: (value?: boolean) => void) => { listeners[type].add(listener); return () => { listeners[type].delete(listener) } },
    emit: (type, value) => { for (const listener of listeners[type]) {listener(value)} },
    openExternal: url => {
      if (!/^https?:\/\//i.test(url)) {return}
      if (desktop) { desktop.openExternal(url); return }
      // #ifdef H5
      window.open(url, '_blank', 'noopener,noreferrer')
      // #endif
      // #ifdef APP-PLUS
      plus.runtime.openURL(url)
      // #endif
    },
    copyText: async text => {
      try {
        if (desktop) { await desktop.copyText(text) }
        else { await uni.setClipboardData({ data: text, showToast: false }) }
        if (typeof uni !== 'undefined') { uni.showToast({ title: '已复制', icon: 'none', duration: 1200 }) }
        return true
      } catch {
        if (typeof uni !== 'undefined') { uni.showToast({ title: '复制失败，请重试', icon: 'none' }) }
        return false
      }
    },
  } as Platform
  if (desktop && !repository.getSetting('local:utools-v2-migrated')) {
    // 只读取旧 uTools 本机数据一次；此后所有写入及同步都由独立仓库负责。
    const legacy = desktop.legacy()
    for (const session of legacy.sessions) {if (!await repository.load(session.id) && !repository.isDeleted(session.id)) { await repository.save(session) }}
    for (const [key, value] of Object.entries(legacy.settings)) {if (repository.getSetting(key) === null) { await repository.setSetting(key, value) }}
    await repository.setSetting('local:utools-v2-migrated', 'true')
  }
  repository.subscribe(remote => {
    if (remote) { void cleanup(); current.emit('sync') }
  })
  await cleanup()
  desktop?.on('enter', () => { current.emit('enter'); sync.schedule(0) })
  desktop?.on('out', kill => current.emit('out', kill))
  // #ifdef H5
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('deepseek-chat-v3') : undefined
  repository.subscribe(remote => { if (!remote) {channel?.postMessage('changed')} })
  if (channel) {channel.onmessage = () => { void repository.reload(); sync.schedule() }}
  window.addEventListener('online', () => sync.schedule(0))
  window.addEventListener('focus', () => { current.emit('enter'); sync.schedule(0) })
  window.addEventListener('pagehide', () => current.emit('out', false))
  // #endif
  return current
}
