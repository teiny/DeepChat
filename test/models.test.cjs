const test = require('node:test')
const assert = require('node:assert/strict')
const { isDeepStrictEqual } = require('node:util')
const { IDBFactory } = require('fake-indexeddb')
const { bundle } = require('./bundle.cjs')

const waitFor = async predicate => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail('Timed out waiting for model operation')
}

test('model preference: save/sync → request snapshot → continue original → regenerate/edit with selection', async t => {
  global.indexedDB = new IDBFactory()
  global.BroadcastChannel = undefined
  global.window = { addEventListener() {}, removeEventListener() {} }
  global.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
  const requests = []
  let release
  const firstRequest = new Promise(resolve => { release = resolve })
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    if (requests.length === 1) await firstRequest
    const usage = { input_tokens: requests.length * 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 0, output_tokens: requests.length * 7 }
    const events = [
      { type: 'message_start', message: { id: 'reply-test', model: body.model, usage: { ...usage, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Partial answer.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage },
      { type: 'message_stop' },
    ]
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  }
  const app = await bundle(t, 'frontend-entry.ts')
  const runtime = await app.initializePlatform()
  const unbind = app.bindChatPersistence(), settings = app.bindSettingsSync()
  t.after(() => { release(); unbind(); settings(); runtime.sync.stop() })
  assert.equal(app.useSettings.getState().model, 'deepseek-flash')
  app.setApiKey('test-only')
  await app.initChat()
  app.setDraftText(null, 'First question')
  assert.equal(app.sendMessage(null), true)
  const id = app.useChatStore.getState().activeId
  await waitFor(() => requests.length === 1)
  app.setModel('deepseek-v4-pro')
  release()
  const settled = async () => {
    await waitFor(() => {
      const { sessionCache, streaming } = app.useChatStore.getState()
      const saved = runtime.repository.snapshot()[`chat:${id}`]?.value
      return Object.keys(streaming).length === 0 && saved && sessionCache[id]
        && isDeepStrictEqual(saved, JSON.parse(JSON.stringify(sessionCache[id])))
    })
    return runtime.storage.load(id)
  }
  const first = await settled()
  assert.equal(requests[0].model, 'deepseek-flash')
  assert.equal(first.messages[1].model, 'deepseek-flash')
  await waitFor(() => runtime.settings.get('chat-demo:model') === 'deepseek-v4-pro')
  // 重新读取持久偏好，模拟页面重新进入时的恢复。
  app.useSettings.setState({ model: 'deepseek-flash' })
  runtime.emit('enter')
  assert.equal(app.useSettings.getState().model, 'deepseek-v4-pro')
  assert.equal(runtime.repository.snapshot()['pref:chat-demo:model'].value, 'deepseek-v4-pro')

  app.setDraftText(id, 'Second question')
  assert.equal(app.sendMessage(id), true)
  const second = await settled()
  const proReply = second.messages.at(-1)
  assert.equal(proReply.model, 'deepseek-v4-pro')
  app.setModel('deepseek-flash')
  app.continueReply(id, proReply.id)
  const continued = await settled()
  assert.equal(continued.messages.at(-1).id, proReply.id)
  assert.equal(continued.messages.at(-1).blocks.length, 2)
  assert.equal(app.summarizeUsage(continued.messages.at(-1)).total, 95)
  assert.equal(app.summarizeUsage(continued.messages.at(-1)).context.tokens, 56)
  const restarted = await bundle(t, 'frontend-entry.ts')
  const restoredRuntime = await restarted.initializePlatform()
  t.after(() => restoredRuntime.sync.stop())
  assert.equal(restarted.summarizeUsage((await restoredRuntime.storage.load(id)).messages.at(-1)).total, 95)
  app.regenerateReply(id, proReply.id)
  const regenerated = await settled()
  assert.equal(regenerated.messages.at(-1).model, 'deepseek-flash')
  assert.equal(app.summarizeUsage(regenerated.messages.at(-1)).requests, 1)
  assert.equal(app.summarizeUsage(regenerated.messages.find(message => message.id === proReply.id)).total, 95)
  assert.equal(regenerated.messages.find(message => message.id === proReply.id).model, 'deepseek-v4-pro')
  app.setModel('deepseek-v4-pro')
  assert.equal(app.editMessage(id, second.messages.at(-2).id, 'Edited question'), true)
  assert.equal((await settled()).messages.at(-1).model, 'deepseek-v4-pro')
  assert.deepEqual(requests.map(request => request.model), ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-pro', 'deepseek-flash', 'deepseek-v4-pro'])

  await waitFor(() => runtime.settings.get('chat-demo:model') === 'deepseek-v4-pro')
  const remote = runtime.repository.snapshot()['pref:chat-demo:model']
  await runtime.repository.merge({ [remote.id]: { ...remote, revision: 'remote-model', clock: { ...remote.clock, remote: 1 }, value: 'deepseek-flash' } })
  assert.equal(app.useSettings.getState().model, 'deepseek-flash')
  await runtime.repository.merge({ [remote.id]: { ...remote, revision: 'invalid-model', clock: { ...remote.clock, remote: 2 }, value: 'unknown-model' } })
  assert.equal(app.useSettings.getState().model, 'deepseek-flash')
})
