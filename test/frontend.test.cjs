const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { IDBFactory } = require('fake-indexeddb')
const { bundle } = require('./bundle.cjs')
const { temp, bridge, database, session } = require('./helpers.cjs')
const { createStorage } = require('../utools/storage.cjs')

const waitFor = async predicate => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail('Timed out waiting for frontend operation')
}
test('Vue shared core: desktop migration → upload → stream → sync during generation → conflict copy → delete', async t => {
  global.indexedDB = new IDBFactory()
  global.BroadcastChannel = undefined
  const root = temp(t)
  const { db } = database()
  createStorage({ db }).save(session('legacy'))
  const host = bridge({ root, db })
  host.settings.set('chat-demo:locale', 'en-US')
  global.window = { chatDesktop: host.desktop, addEventListener() {}, removeEventListener() {} }
  global.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
  let gate
  const requests = []
  global.fetch = async (url, init) => {
    requests.push({ url, init })
    if (url.endsWith('/files')) return Response.json({ id: 'file-test' })
    if (gate) await gate
    const events = [
      { type: 'message_start', message: { id: 'reply-test', model: 'deepseek-flash' } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'The document says hello.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 8 } },
      { type: 'message_stop' },
    ]
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  }
  const app = await bundle(t, 'frontend-entry.ts')
  const runtime = await app.initializePlatform()
  assert.equal((await runtime.storage.load('legacy')).title, 'Test chat')
  assert.equal(runtime.settings.get('chat-demo:locale'), 'en-US')
  assert.equal(runtime.settings.get('local:utools-v2-migrated'), 'true')
  await runtime.storage.remove('legacy')
  assert.ok(createStorage({ db }).load('legacy')) // 迁移不破坏旧库，也不向旧库写入新删除记录。
  const unbind = app.bindChatPersistence(), settings = app.bindSettingsSync()
  t.after(() => { unbind(); settings(); runtime.sync.stop() })
  app.setApiKey('test-only')
  await app.initChat()
  app.setDraftText(null, 'Read the attached document')
  assert.equal(app.addDraftFiles(null, [new File(['hello'], 'clipboard.txt')], 'test-only'), null)
  await waitFor(() => Object.values(app.useUploads.getState().tasks).some(task => task.status === 'done'))
  app.setModel('deepseek-v4-pro')
  assert.deepEqual(app.addDraftFiles(null, [new File(['no upload'], 'blocked.txt')], 'test-only'), { key: 'attachmentsRequireFlash' })
  assert.equal(app.sendMessage(null), false)
  assert.equal(app.getDraft(null).attachments.length, 1)
  assert.equal(requests.filter(request => request.url.endsWith('/messages')).length, 0)
  assert.equal(requests.filter(request => request.url.endsWith('/files')).length, 1)
  app.setModel('deepseek-flash')
  assert.equal(app.sendMessage(null), true)
  const id = app.useChatStore.getState().activeId
  await waitFor(async () => (await runtime.storage.load(id))?.messages[1].status === 'done')
  const saved = await runtime.storage.load(id), file = saved.messages[0].files[0]
  assert.equal(saved.messages[1].blocks[0].text, 'The document says hello.')
  assert.equal(file.sourceDeviceId, 'device-a')
  assert.ok(fs.existsSync(file.originalPath))
  assert.equal(host.settings.size, 1) // 旧偏好只读，不再写入 uTools 云数据库。
  const request = JSON.parse(requests.find(request => request.url.endsWith('/messages')).init.body)
  assert.ok(request.messages.some(message => Array.isArray(message.content) && message.content.some(block => block.source?.file_id === 'file-test')))
  app.setModel('deepseek-v4-pro')
  app.setDraftText(id, 'Keep this draft')
  assert.equal(app.sendMessage(id), false)
  app.regenerateReply(id, saved.messages[1].id)
  assert.equal(app.editMessage(id, saved.messages[0].id, 'Keep attachment'), false)
  const original = app.useChatStore.getState().sessionCache[id]
  app.useChatStore.setState({ sessionCache: { [id]: { ...original, messages: [original.messages[0], { ...original.messages[1], model: 'deepseek-v4-pro' }] } } })
  app.continueReply(id, original.messages[1].id)
  app.useChatStore.setState({ sessionCache: { [id]: { ...original, messages: [original.messages[0], { ...original.messages[1], model: 'deepseek-v4-pro', error: { kind: 'upload' } }] } } })
  app.retryUpload(id, original.messages[1].id)
  assert.equal(requests.filter(request => request.url.endsWith('/messages')).length, 1)
  assert.equal(app.useChatStore.getState().sessionCache[id].messages.length, 2)
  assert.equal(app.getDraft(id).text, 'Keep this draft')
  app.useChatStore.setState({ sessionCache: { [id]: original } })
  app.setModel('deepseek-flash')
  let release
  gate = new Promise(resolve => { release = resolve })
  app.setDraftText(id, 'Local second message')
  app.sendMessage(id)
  await waitFor(() => requests.filter(request => request.url.endsWith('/messages')).length === 2)
  // 另一设备基于先前版本修改标题，与本机流式会话并发。
  const remote = runtime.repository.snapshot()[`chat:${id}`]
  remote.revision = 'remote-revision'; remote.clock = { remote: 99 }
  remote.value = { ...saved, title: 'Remote edit' }
  await runtime.repository.merge({ [`chat:${id}`]: remote })
  release(); gate = undefined
  await waitFor(() => {
    const { activeId, sessions, streaming } = app.useChatStore.getState()
    return activeId != null && activeId !== id && sessions.length === 2 && Object.keys(streaming).length === 0
  })
  const copyId = app.useChatStore.getState().activeId
  assert.notEqual(copyId, id)
  assert.equal((await runtime.storage.load(copyId)).messages.length, 4)
  assert.equal(await app.removeSession(id), true)
  assert.ok(fs.existsSync(file.originalPath))
  assert.equal(await app.removeSession(copyId), true)
  assert.ok(!fs.existsSync(file.originalPath))
  assert.deepEqual(await runtime.storage.list(), [])
})
