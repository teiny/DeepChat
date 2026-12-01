const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { IDBFactory } = require('fake-indexeddb')
const { bundle } = require('./bundle.cjs')
const { temp, bridge, database, session } = require('./helpers.cjs')

async function setup(t, nativePath) {
  global.indexedDB = new IDBFactory()
  global.BroadcastChannel = undefined
  const host = bridge({ root: temp(t), db: database().db, nativePath })
  global.window = { chatDesktop: host.desktop, addEventListener() {}, removeEventListener() {} }
  global.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
  const app = await bundle(t, 'frontend-entry.ts'), runtime = await app.initializePlatform()
  const unbind = app.bindChatPersistence()
  t.after(() => { unbind(); runtime.sync.stop() })
  return { app, runtime }
}

test('batch: partial pin/delete failure → retry → restart sorting and last-reference cleanup', async t => {
  const original = path.join(temp(t), 'original.txt')
  fs.writeFileSync(original, 'user original')
  const { app, runtime } = await setup(t, file => file.name === 'original.txt' ? original : '')
  const clip = await runtime.files.prepare('clip', new File(['paste'], 'paste.png'))
  const orig = await runtime.files.prepare('orig', new File(['user original'], 'original.txt'))
  await runtime.storage.save({ ...session('a', [{ id: 'clip', ...clip }]), updatedAt: 10 })
  await runtime.storage.save({ ...session('b', [{ id: 'clip', ...clip }]), updatedAt: 20 })
  await runtime.storage.save({ ...session('c', [{ id: 'orig', ...orig }]), updatedAt: 30 })
  await app.initChat()
  const save = runtime.storage.save
  runtime.storage.save = value => value.id === 'b' ? Promise.reject(new Error('Test disk full')) : save(value)
  assert.deepEqual(await app.pinSessions(['a', 'b', 'a'], true), { succeeded: ['a'], failed: ['b'] })
  assert.equal((await runtime.storage.load('a')).pinned, true)
  assert.equal((await runtime.storage.load('b')).pinned, undefined)
  assert.equal(app.useChatStore.getState().sessionSaveErrors.b, true)
  runtime.storage.save = save
  assert.deepEqual(await app.pinSessions(['b'], true), { succeeded: ['b'], failed: [] })
  app.useChatStore.setState({ ready: false, sessionCache: {} })
  await app.initChat()
  assert.deepEqual(app.useChatStore.getState().sessions.map(item => item.id), ['b', 'a', 'c'])
  assert.deepEqual(await app.pinSessions(['a', 'b'], false), { succeeded: ['a', 'b'], failed: [] })
  assert.deepEqual(app.useChatStore.getState().sessions.map(item => item.id), ['c', 'b', 'a'])
  assert.equal((await runtime.storage.load('b')).pinned, false)
  app.selectSession('b')
  app.setDraftText('b', 'draft for deleted chat')
  const remove = runtime.storage.remove
  runtime.storage.remove = id => id === 'b' ? Promise.reject(new Error('Test delete failure')) : remove(id)
  assert.deepEqual(await app.removeSessions(['a', 'b', 'c', 'a']), { succeeded: ['a', 'c'], failed: ['b'] })
  assert.deepEqual(app.useChatStore.getState().sessions.map(item => item.id), ['b'])
  assert.equal(app.useChatStore.getState().activeId, 'b')
  assert.ok(fs.existsSync(clip.originalPath), 'Failed chat still references the clipboard copy')
  assert.equal(fs.readFileSync(original, 'utf8'), 'user original')
  runtime.storage.remove = remove
  assert.deepEqual(await app.removeSessions(['b']), { succeeded: ['b'], failed: [] })
  assert.ok(!fs.existsSync(clip.originalPath), 'Last deleted reference cleans its managed clipboard copy')
  assert.equal(fs.readFileSync(original, 'utf8'), 'user original')
  assert.equal(app.useChatStore.getState().activeId, null)
  assert.equal(app.getDraft('b').text, '')
  for (const id of ['a', 'b', 'c']) assert.equal(runtime.storage.isDeleted(id), true)
  assert.deepEqual(await runtime.storage.list(), [])
})

test('batch: pin active generation; delete aborts and cannot resurrect', { timeout: 10000 }, async t => {
  const { app, runtime } = await setup(t)
  let started = false, aborted = false
  global.fetch = async (_url, init) => new Promise((_resolve, reject) => {
    started = true
    init.signal.addEventListener('abort', () => { aborted = true; reject(init.signal.reason) }, { once: true })
  })
  app.setApiKey('test-only')
  await app.initChat()
  app.setDraftText(null, 'Pending response')
  assert.equal(app.sendMessage(null), true)
  const id = app.useChatStore.getState().activeId
  for (let attempt = 0; !started && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(started, true)
  assert.deepEqual(await app.pinSessions([id], true), { succeeded: [id], failed: [] })
  assert.equal((await runtime.storage.load(id)).pinned, true)
  assert.deepEqual(await app.removeSessions([id]), { succeeded: [id], failed: [] })
  assert.equal(aborted, true)
  assert.equal(Object.keys(app.useChatStore.getState().streaming).length, 0)
  assert.equal(runtime.storage.isDeleted(id), true)
  assert.equal(await runtime.storage.load(id), undefined)
})
