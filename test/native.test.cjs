const test = require('node:test')
const assert = require('node:assert/strict')
const { bundle } = require('./bundle.cjs')
const { session } = require('./helpers.cjs')
test('Android adapters: missing browser globals → polyfills → streamed events/abort → files and serialized persistence', async t => {
  const original = Object.fromEntries(['URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'DOMException', 'fetch', 'Request', 'Response', 'Headers', 'FormData'].map(key => [key, global[key]]))
  for (const key of Object.keys(original)) Reflect.deleteProperty(global, key)
  t.after(() => { for (const [key, value] of Object.entries(original)) global[key] = value })
  const values = new Map(), disk = new Map([['_doc/original.txt', 'user original']]), requests = []
  let failStorage = false, status = 200
  const frames = [
    { type: 'message_start', message: { id: 'a1', model: 'deepseek-flash' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好 Android' } },
    { type: 'message_stop' },
  ]
  class Xhr {
    status = 0; responseText = ''; readyState = 0; headers = {}; timers = []
    open(method, url) { this.method = method; this.url = url }
    setRequestHeader(key, value) { this.headers[key] = value }
    getResponseHeader() { return 'text/event-stream' }
    getAllResponseHeaders() { return 'Content-Type: application/json\r\nETag: "test"' }
    send(body) {
      requests.push({ url: this.url, method: this.method, headers: this.headers, body })
      const text = status === 200 ? frames.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') : JSON.stringify({ error: { message: 'Unauthorized test key' } })
      this.timers.push(setTimeout(() => { this.status = status; this.readyState = 3; this.responseText = text.slice(0, 40); this.onreadystatechange?.(); this.onprogress?.() }, 1))
      this.timers.push(setTimeout(() => { this.responseText = text; this.readyState = 4; this.onload?.() }, 5))
    }
    abort() { for (const timer of this.timers) clearTimeout(timer); this.onabort?.() }
  }
  const entry = path => ({
    name: path.split('/').pop(), toLocalURL: () => path,
    copyTo(directory, name, success) { const target = directory.path + name; disk.set(target, disk.get(path)); success(entry(target)) },
    remove(success) { disk.delete(path); success() },
  })
  global.uni = {
    getStorageSync: key => values.get(key) || '',
    setStorageSync: (key, value) => { if (failStorage) throw new Error('disk full'); values.set(key, value) },
    previewImage() {}, showToast() {},
  }
  global.plus = {
    net: { XMLHttpRequest: Xhr }, runtime: { openFile() {} },
    io: {
      convertLocalFileSystemURL: path => path.replace('_doc/', '/private/'),
      resolveLocalFileSystemURL(path, success, failure) {
        if (path === '_doc/') success({ getDirectory: (_, options, next) => next({ path: '_doc/deepseek-attachments/', createReader: () => {
          let read = false
          return { readEntries(callback) {
            const result = read ? [] : [...disk.keys()].filter(path => path.startsWith('_doc/deepseek-attachments/')).map(path => ({ ...entry(path), isFile: true }))
            read = true; callback(result)
          } }
        } }) })
        else if (disk.has(path)) success(entry(path))
        else failure(new Error('File missing'))
      },
    },
  }
  const api = await bundle(t, 'native-entry.ts', 'APP-PLUS')
  assert.equal(typeof URL, 'function')
  assert.equal(typeof AbortController, 'function')
  assert.equal(api.normalizeConfig({ url: 'https://example.com/dav', enabled: true, username: '', password: '' }).url, 'https://example.com/dav/')
  const controller = new AbortController()
  const result = []
  for await (const event of api.streamMessage('native-test-key', { model: 'deepseek-flash', messages: [{ role: 'user', content: 'hello' }] }, controller.signal)) result.push(event)
  assert.deepEqual(result.map(event => event.type), frames.map(event => event.type))
  assert.equal(result[2].delta.text, '你好 Android')
  assert.equal(requests[0].headers['x-api-key'], 'native-test-key')
  status = 401
  await assert.rejects(async () => {
    for await (const _ of api.streamMessage('bad', { model: 'deepseek-flash', messages: [] }, new AbortController().signal)) assert.fail('No successful frames expected')
  }, error => error.kind === 'http' && error.status === 401 && error.message === 'Unauthorized test key')
  status = 200
  const stop = new AbortController()
  const pending = api.nativeHttp('https://example.com', { method: 'GET', headers: {}, signal: stop.signal })
  stop.abort()
  await assert.rejects(pending, /取消/)
  assert.equal(api.getAbortReason(stop.signal).name, 'AbortError')
  const initial = await api.nativeDriver.update(() => {})
  await Promise.all(Array.from({ length: 10 }, (_, index) => api.nativeDriver.update(state => { state.local[String(index)] = 'saved' })))
  assert.equal(Object.keys((await api.nativeDriver.read()).local).length, 10)
  assert.equal((await api.nativeDriver.read()).deviceId, initial.deviceId)
  failStorage = true
  await assert.rejects(api.nativeDriver.update(state => { state.local.failed = 'not saved' }), /disk full/)
  failStorage = false
  assert.equal((await api.nativeDriver.read()).local.failed, undefined)
  const files = api.createNativeFiles('android-one')
  const reference = await files.prepare('attachment', { nativePath: '_doc/original.txt', name: 'original.txt', size: 13, type: 'text/plain' })
  const copy = (await files.read('attachment')).nativePath
  assert.notEqual(copy, '_doc/original.txt')
  assert.ok(disk.has(copy))
  const originalSession = session('one', [{ id: 'attachment', ...reference }])
  await files.cleanup([originalSession])
  const restart = api.createNativeFiles('android-one')
  await restart.cleanup([originalSession])
  assert.ok(disk.has(copy))
  await restart.cleanup([])
  assert.ok(!disk.has(copy))
  assert.equal(disk.get('_doc/original.txt'), 'user original')
  disk.set('_doc/deepseek-attachments/pick-abandoned.txt', 'abandoned selection')
  await api.createNativeFiles('android-one').cleanup([])
  assert.equal(disk.has('_doc/deepseek-attachments/pick-abandoned.txt'), false)
})
