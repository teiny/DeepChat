const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { bundle } = require('./bundle.cjs')
const { session } = require('./helpers.cjs')

const driver = () => {
  let state
  let queue = Promise.resolve()
  return {
    read: async () => structuredClone(state),
    update(change) {
      const task = queue.then(() => {
        const next = structuredClone(state) || { schema: 1, deviceId: require('node:crypto').randomUUID(), records: {}, local: {} }
        change(next); state = next; return structuredClone(state)
      })
      queue = task.then(() => {}, () => {})
      return task
    },
  }
}
const config = { url: '', username: '测试用户', password: 'test-only-password', enabled: true }
async function davServer(t) {
  const files = new Map(), requests = []
  let version = 0, rejectWrites = false, failBlob = false, breakCas = false, gate, tagEnabled = true
  const server = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ method: request.method, path: request.url, body, headers: request.headers })
    if (gate) await gate(request)
    const existing = files.get(request.url)
    if (request.headers.authorization !== `Basic ${Buffer.from(`${config.username}:${config.password}`).toString('base64')}`) { response.writeHead(401); response.end(); return }
    if (request.method === 'GET') {
      response.writeHead(existing ? 200 : 404, existing && tagEnabled ? { ETag: existing.tag } : {})
      response.end(existing?.body || ''); return
    }
    if (request.method === 'DELETE') { files.delete(request.url); response.writeHead(204); response.end(); return }
    if (request.method === 'PUT') {
      if (rejectWrites || failBlob && !request.url.endsWith('index.json')) { response.writeHead(507); response.end(); return }
      if (!breakCas && (request.headers['if-none-match'] === '*' && existing || request.headers['if-match'] && request.headers['if-match'] !== existing?.tag)) { response.writeHead(412); response.end(); return }
      const tag = `"${++version}"`
      files.set(request.url, { body, tag }); response.writeHead(existing ? 200 : 201, { ETag: tag }); response.end(); return
    }
    response.writeHead(405); response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  return {
    files, requests, url: `http://127.0.0.1:${server.address().port}/`,
    rejectWrites: value => { rejectWrites = value }, failBlob: value => { failBlob = value }, breakCas: value => { breakCas = value }, gate: value => { gate = value }, tag: value => { tagEnabled = value },
  }
}
const transport = async (url, options) => {
  const response = await fetch(url, options)
  return { status: response.status, headers: Object.fromEntries(response.headers), text: await response.text() }
}
async function setup(t) {
  const api = await bundle(t, 'data-entry.ts')
  const dav = await davServer(t)
  const a = new api.LocalRepository(driver()), b = new api.LocalRepository(driver())
  await a.init(); await b.init()
  const settings = { ...config, url: dav.url }
  const sa = new api.WebDavSync(a, () => settings, transport), sb = new api.WebDavSync(b, () => settings, transport)
  t.after(() => { sa.stop(); sb.stop() })
  return { ...api, a, b, sa, sb, dav, settings }
}
test('WebDAV: connection probe verifies authentication, write/read, strong ETag and If-Match', async t => {
  const { sa, dav, settings } = await setup(t)
  await sa.test(settings)
  assert.equal(dav.files.size, 0)
  dav.breakCas(true)
  await assert.rejects(sa.test(settings), /If-(None-)?Match/)
  dav.breakCas(false); dav.tag(false)
  await assert.rejects(sa.test(settings), /ETag/)
})
test('WebDAV: offline writes, cross-device restoration, settings and credentials isolation', async t => {
  const { a, b, sa, sb, dav } = await setup(t)
  await a.save(session())
  await a.setSetting('chat-demo:locale', 'en-US')
  await a.setSetting('chat-demo:api-key', 'secret-api-key')
  await a.setSetting('local:webdav', 'secret-webdav-credentials')
  dav.rejectWrites(true)
  await assert.rejects(sa.sync(), /507/)
  assert.equal((await a.load('one')).messages.length, 2)
  dav.rejectWrites(false)
  await sa.sync(); await sb.sync()
  assert.deepEqual(await b.load('one'), await a.load('one'))
  assert.equal(b.getSetting('chat-demo:locale'), 'en-US')
  assert.equal(b.getSetting('chat-demo:api-key'), null)
  assert.equal(b.getSetting('local:webdav'), null)
  assert.ok(!JSON.stringify([...dav.files]).includes('secret-'))
})
test('WebDAV: concurrent offline edits converge with a deterministic conflict copy', async t => {
  const { a, b, sa, sb } = await setup(t)
  await a.save(session()); await sa.sync(); await sb.sync()
  await a.save({ ...await a.load('one'), title: 'A edited offline' })
  await b.save({ ...await b.load('one'), title: 'B edited offline' })
  await Promise.all([sa.sync(), sb.sync()]); await sa.sync(); await sb.sync()
  const titles = (await a.list()).map(s => s.title)
  assert.equal(titles.length, 2)
  assert.ok(titles.some(title => title.includes('A edited')))
  assert.ok(titles.some(title => title.includes('B edited')))
  assert.deepEqual(a.snapshot(), b.snapshot())
  await sa.sync(); await sb.sync()
  assert.equal((await a.list()).length, 2)
})
test('WebDAV: deletion dominates a stale offline edit and removes remote content', async t => {
  const { a, b, sa, sb, dav } = await setup(t)
  await a.save(session()); await sa.sync(); await sb.sync()
  await b.save({ ...await b.load('one'), title: 'stale change' })
  await a.remove('one'); await sa.sync(); await sb.sync()
  assert.equal(await b.load('one'), undefined)
  await assert.rejects(b.save(session()), { name: 'SessionDeletedError' })
  assert.equal([...dav.files.keys()].filter(key => !key.endsWith('index.json')).length, 0)
  assert.ok(JSON.parse(dav.files.get('/deepseek-chat-v1-index.json').body).records['chat:one'].deleted)
})
test('WebDAV: failed content upload preserves published index and later retry recovers', async t => {
  const { a, b, sa, sb, dav } = await setup(t)
  await a.save(session()); await sa.sync()
  const original = dav.files.get('/deepseek-chat-v1-index.json').body
  await a.save({ ...await a.load('one'), title: 'updated' })
  dav.failBlob(true)
  await assert.rejects(sa.sync(), /507/)
  assert.equal(dav.files.get('/deepseek-chat-v1-index.json').body, original)
  dav.failBlob(false)
  await sa.sync(); await sb.sync()
  assert.equal((await b.load('one')).title, 'updated')
})
test('WebDAV: local changes arriving during a sync are committed in the following round', async t => {
  const { a, b, sa, sb, dav } = await setup(t)
  await a.save(session())
  let release, entered
  const started = new Promise(resolve => { entered = resolve })
  const pause = new Promise(resolve => { release = resolve })
  dav.gate(async request => { if (request.method === 'PUT' && request.url.endsWith('index.json')) { dav.gate(null); entered(); await pause } })
  const pending = sa.sync()
  await started
  await a.save({ ...await a.load('one'), title: 'arrived during sync' })
  release(); await pending; await sb.sync()
  assert.equal((await b.load('one')).title, 'arrived during sync')
})
test('uTools WebDAV uses the preload HTTP adapter without requiring browser CORS', async t => {
  const { a, b, sb, dav, settings, WebDavSync } = await setup(t)
  const { bridge, temp, database } = require('./helpers.cjs')
  const host = bridge({ root: temp(t), db: database().db }).desktop
  const sync = new WebDavSync(a, () => settings, host.request)
  t.after(() => sync.stop())
  await a.save(session())
  await sync.test(settings)
  await sync.sync(); await sb.sync()
  assert.deepEqual(await b.load('one'), await a.load('one'))
  assert.ok(dav.requests.some(request => request.method === 'PUT' && request.path.endsWith('index.json')))
})
