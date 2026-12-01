const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

exports.temp = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deepseek-plugin-test-'))
  t.after(() => {
    if (!path.basename(root).startsWith('deepseek-plugin-test-'))
      throw new Error('Invalid test cleanup path')
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}
exports.database = () => {
  const docs = new Map()
  let sequence = 0
  const clone = (doc) => doc && structuredClone(doc)
  const db = {
    get: (id) => clone(docs.get(id)) || null,
    allDocs: (prefix) => [...docs.values()].filter((doc) => doc._id.startsWith(prefix)).map(clone),
    put: (doc) => {
      if (Buffer.byteLength(JSON.stringify(doc)) > 1_000_000)
        return { error: true, message: 'oversized' }
      const current = docs.get(doc._id)
      if (current && current._rev !== doc._rev) return { error: true, message: 'conflict' }
      const rev = `${++sequence}-local`
      docs.set(doc._id, clone({ ...doc, _rev: rev }))
      return { ok: true, rev }
    },
    remove: (doc) => {
      docs.delete(typeof doc === 'string' ? doc : doc._id)
      return { ok: true }
    },
    replicateStateFromCloud: () => null,
  }
  return { db, docs }
}
exports.bridge = ({ root, db, deviceId = 'device-a', nativePath = () => '', copyText, clipboardWrite }) => {
  const events = {}
  const settings = new Map()
  const localSecrets = new Map()
  const opened = []
  const copied = [], nativeCopied = []
  const utools = {
    db,
    getNativeId: () => deviceId,
    getPluginLocalDataPath: () => root,
    dbStorage: {
      getItem: (k) => settings.get(k) ?? null,
      setItem: (k, v) => settings.set(k, v),
      removeItem: (k) => settings.delete(k),
    },
    dbCryptoStorage: {
      getItem: (k) => localSecrets.get(k) ?? null,
      setItem: (k, v) => localSecrets.set(k, v),
      removeItem: (k) => localSecrets.delete(k),
    },
    onDbPull: (fn) => {
      events.sync = fn
    },
    onPluginEnter: (fn) => {
      events.enter = fn
    },
    onPluginOut: (fn) => {
      events.out = fn
    },
    shellOpenPath: (p) => opened.push(p),
    shellOpenExternal: (p) => opened.push(p),
    copyText: copyText || (text => { copied.push(text); return true }),
  }
  const file = path.resolve(__dirname, '../utools/preload.js')
  const localRequire = createRequire(file)
  const context = {
    utools,
    window: {},
    console,
    URL,
    Buffer,
    require: (id) =>
      id === 'electron' ? { webUtils: { getPathForFile: nativePath }, clipboard: { writeText: clipboardWrite || (text => { nativeCopied.push(text) }) } } : localRequire(id),
  }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file })
  return { desktop: context.window.chatDesktop, events, settings, localSecrets, opened, copied, nativeCopied }
}
exports.session = (id = 'one', files = []) => ({
  id,
  title: 'Test chat',
  createdAt: 1,
  updatedAt: 2,
  rootMessageId: 'u1',
  messages: [
    { id: 'u1', role: 'user', content: 'Read this', createdAt: 1, files },
    {
      id: 'a1',
      role: 'assistant',
      createdAt: 2,
      status: 'done',
      blocks: [{ type: 'text', text: 'Answer' }],
      model: 'deepseek-flash',
      prefix: true,
    },
  ],
})
