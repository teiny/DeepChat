const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createFileStore } = require('../utools/files.cjs')
const { temp, database, bridge, session } = require('./helpers.cjs')
const { bundle } = require('./bundle.cjs')

test('desktop: last reference cleanup preserves user originals and all branches/shared files', async t => {
  const root = temp(t), original = path.join(root, 'original.txt')
  fs.writeFileSync(original, 'user original')
  const host = bridge({ root, db: database().db, nativePath: file => file.name === 'original.txt' ? original : '' }).desktop
  const ref = await host.files.prepare('clip', new File(['paste'], 'paste.png'))
  const userRef = await host.files.prepare('orig', new File(['user original'], 'original.txt'))
  const one = session('one', [{ id: 'clip', ...ref }, { id: 'orig', ...userRef }])
  const two = session('two', [{ id: 'clip', ...ref }])
  host.files.reconcile([one, two]); host.files.reconcile([two])
  assert.ok(fs.existsSync(ref.originalPath))
  host.files.reconcile([])
  assert.ok(!fs.existsSync(ref.originalPath))
  assert.equal(fs.readFileSync(original, 'utf8'), 'user original')
})
test('desktop: source offline cleanup occurs after loading local WebDAV deletion; foreign paths never open', async t => {
  const root = temp(t), db = database().db
  const a = bridge({ root, db }).desktop
  const ref = await a.files.prepare('clip', new File(['x'], 'x.png'))
  a.files.reconcile([session('one', [{ id: 'clip', ...ref }])])
  const b = bridge({ root: temp(t), db, deviceId: 'b' }).desktop
  assert.equal(b.files.read('clip'), undefined)
  assert.throws(() => b.files.open('clip'), /不可用/)
  const restarted = bridge({ root, db }).desktop
  assert.ok(fs.existsSync(ref.originalPath))
  restarted.files.reconcile([])
  assert.ok(!fs.existsSync(ref.originalPath))
})
test('desktop: abandoned drafts, retryable cleanup failures and directory boundaries', async t => {
  const root = temp(t)
  const files = createFileStore({ root, deviceId: 'a', deviceName: 'A', getPathForFile: () => '' })
  await assert.rejects(files.prepare('../outside', new File(['x'], 'x')), /Invalid attachment ID/)
  const ref = await files.prepare('retry', new File(['x'], 'x'))
  files.own(session('one', [{ id: 'retry' }]))
  const unlink = fs.unlinkSync
  fs.unlinkSync = () => { throw new Error('File is busy') }
  try { assert.deepEqual(files.cleanup(() => true), ['retry']) }
  finally { fs.unlinkSync = unlink }
  files.cleanup(() => true)
  assert.ok(!fs.existsSync(ref.originalPath))
  const draft = await files.prepare('draft', new File(['x'], 'x'))
  bridge({ root, db: database().db }).desktop.files.reconcile([])
  assert.ok(!fs.existsSync(draft.originalPath))
})
test('browser: IndexedDB survives repository restart, serializes writes, and cleans only unreferenced blobs', async t => {
  const { IDBFactory } = require('fake-indexeddb')
  global.indexedDB = new IDBFactory()
  const api = await bundle(t, 'data-entry.ts')
  const repo = new api.LocalRepository(api.indexedDbDriver)
  await repo.init()
  await Promise.all(Array.from({ length: 10 }, (_, i) => repo.save(session(String(i)))))
  const restarted = new api.LocalRepository(api.indexedDbDriver); await restarted.init()
  assert.equal((await restarted.list()).length, 10)
  const files = api.createWebFiles(repo.state.deviceId, 'Browser')
  const ref = await files.prepare('file', new File(['hello'], 'file.txt'))
  assert.ok(ref.managed)
  const attached = session('one', [{ id: 'file', ...ref }])
  await files.cleanup([attached])
  files.release('file')
  assert.equal(await (await files.read('file')).text(), 'hello')
  await files.cleanup([])
  assert.equal(await files.read('file'), undefined)
})
