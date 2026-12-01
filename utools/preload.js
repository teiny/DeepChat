const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { webUtils, clipboard } = require('electron')
const { createStorage } = require('./storage.cjs')
const { createFileStore } = require('./files.cjs')
const http = require('node:http')
const https = require('node:https')
const userAgent = `DeepChat/${require('./plugin.json').version}`

const root = utools.getPluginLocalDataPath()
const deviceId = utools.getNativeId()
const files = createFileStore({
  root,
  deviceId,
  deviceName: os.hostname(),
  getPathForFile: (file) => webUtils.getPathForFile(file),
})
const listeners = { enter: new Set(), out: new Set() }
const notify = (type, value) => {
  for (const listener of listeners[type]) listener(value)
}
utools.onPluginEnter(() => notify('enter'))
utools.onPluginOut((isKill) => {
  notify('out', isKill)
})

window.chatDesktop = {
  deviceId,
  deviceName: os.hostname(),
  request: (url, options) => new Promise((resolve, reject) => {
    const target = new URL(url)
    if (!['http:', 'https:'].includes(target.protocol) || !['GET', 'PUT', 'DELETE'].includes(options.method)) {
      reject(new Error('不支持的 WebDAV 请求')); return
    }
    const request = (target.protocol === 'https:' ? https : http).request(target, {
      method: options.method, headers: {
        'User-Agent': userAgent,
        ...options.headers,
        ...(options.body !== undefined ? { 'Content-Length': Buffer.byteLength(options.body) } : {}),
      },
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    const abort = () => request.destroy(new Error('请求已取消'))
    request.on('error', reject)
    request.on('close', () => options.signal?.removeEventListener('abort', abort))
    request.setTimeout(30000, () => request.destroy(new Error('网络请求超时')))
    if (options.signal?.aborted) { abort(); return }
    options.signal?.addEventListener('abort', abort, { once: true })
    request.end(options.body)
  }),
  files: {
    prepare: files.prepare,
    release: files.release,
    read: files.read,
    open: (id) => {
      const target = files.path(id)
      if (!target || !fs.existsSync(target)) throw new Error('本机附件不可用')
      utools.shellOpenPath(target)
    },
    reconcile: (sessions) => {
      const live = new Set(sessions.map((session) => session.id))
      const references = new Set()
      for (const session of sessions) {
        files.own(session)
        for (const message of session.messages)
          if (message.role === 'user') for (const file of message.files) references.add(file.id)
      }
      files.cleanup((id) => !live.has(id), false, references)
    },
  },
  legacy: () => {
    const storage = createStorage(utools)
    const sessions = storage.list().map((summary) => storage.load(summary.id))
    const settings = {}
    for (const name of ['locale', 'location', 'theme-preference', 'tts-voice', 'thinking', 'search', 'sider-collapsed']) {
      const key = `chat-demo:${name}`
      const value = utools.dbStorage.getItem(key)
      if (typeof value === 'string') settings[key] = value
    }
    const file = path.join(root, 'credentials.json')
    if (fs.existsSync(file)) {
      const apiKey = JSON.parse(fs.readFileSync(file, 'utf8')).apiKey
      if (typeof apiKey === 'string') settings['chat-demo:api-key'] = apiKey
    }
    return { sessions, settings }
  },
  on: (type, listener) => {
    listeners[type].add(listener)
    return () => listeners[type].delete(listener)
  },
  openExternal: (url) => {
    if (/^https?:\/\//i.test(url)) utools.shellOpenExternal(url)
  },
  copyText: async (text) => {
    try {
      if (typeof utools.copyText === 'function' && await utools.copyText(text) === true) return
    } catch { /* SDK 不可用时使用宿主的系统剪贴板。 */ }
    await clipboard.writeText(text)
  },
}
