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
  let version = 0, rejectWrites = false, failBlob = false, breakCas = false, gate, tagEnabled = true, rejectResponse
  const server = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ method: request.method, path: request.url, body, headers: request.headers })
    if (gate) await gate(request)
    const rejected = rejectResponse?.(request)
    if (rejected) { response.writeHead(rejected.status, rejected.headers); response.end(rejected.body); return }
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
    rejectWrites: value => { rejectWrites = value }, failBlob: value => { failBlob = value }, breakCas: value => { breakCas = value }, gate: value => { gate = value }, tag: value => { tagEnabled = value }, rejectResponse: value => { rejectResponse = value },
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

test('WebDAV: unchanged devices never rewrite the index, regardless of JSON key order', async t => {
  const { a, sa, sb, dav } = await setup(t)
  await a.save(session()); await sa.sync()
  let start = dav.requests.length
  await sb.sync()
  assert.deepEqual(dav.requests.slice(start).map(request => request.method), ['GET', 'GET'])
  for (const sync of [sa, sb, sa, sb]) {
    start = dav.requests.length
    await sync.sync()
    assert.deepEqual(dav.requests.slice(start).map(request => request.method), ['GET'])
  }
})

test('WebDAV: local-only settings and unchanged values do not schedule sync or create revisions', async t => {
  const { a, sa } = await setup(t)
  await sa.sync()
  const changes = [], localChanges = []
  a.subscribe((remote, syncable) => { if (!remote) (syncable ? changes : localChanges).push(true) })
  await a.setSetting('chat-demo:api-key', 'local-secret')
  await a.setSetting('local:webdav', 'local-config')
  assert.equal(sa.status.pending, false)
  assert.equal(changes.length, 0)
  assert.equal(localChanges.length, 2, 'Local-only changes still notify other local pages to refresh')
  await a.setSetting('chat-demo:api-key', 'local-secret')
  assert.equal(localChanges.length, 2, 'Unchanged local settings do not broadcast again')
  await a.setSetting('chat-demo:theme-preference', 'dark')
  const preferenceRevision = a.snapshot()['pref:chat-demo:theme-preference'].revision
  const count = changes.length
  await a.setSetting('chat-demo:theme-preference', 'dark')
  assert.equal(a.snapshot()['pref:chat-demo:theme-preference'].revision, preferenceRevision)
  assert.equal(changes.length, count)
  const original = session()
  await a.save(original)
  const sessionRevision = a.snapshot()['chat:one'].revision, savedChanges = changes.length
  await a.save(Object.fromEntries(Object.entries(original).reverse()))
  await a.rename('one', original.title)
  assert.equal(a.snapshot()['chat:one'].revision, sessionRevision)
  assert.equal(changes.length, savedChanges)
})

test('WebDAV: newer local versions and local tombstones do not download old remote contents', async t => {
  const { a, b, sa, sb, dav } = await setup(t)
  await a.save(session()); await sa.sync(); await sb.sync()
  await a.rename('one', 'new local title')
  let start = dav.requests.length
  await sa.sync()
  assert.equal(dav.requests.length - start, 6)
  assert.ok(!dav.requests.slice(start).some(request => request.method === 'GET' && !request.path.endsWith('index.json')))
  await sb.sync()
  assert.equal((await b.load('one')).title, 'new local title')
  await a.remove('one')
  start = dav.requests.length
  await sa.sync()
  assert.equal(dav.requests.length - start, 5)
  assert.ok(!dav.requests.slice(start).some(request => request.method === 'GET' && !request.path.endsWith('index.json')))
  await sb.sync()
  assert.equal(await b.load('one'), undefined)
})

test('WebDAV: success has no poll timer; foreground uses cooldown while pending and manual sync bypass it', async t => {
  const { LocalRepository, WebDavSync } = await bundle(t, 'data-entry.ts')
  const repo = new LocalRepository(driver()); await repo.init()
  let reads = 0, release
  const config = { url: 'https://fixture.invalid/', username: '', password: '', enabled: true }
  const sync = new WebDavSync(repo, () => config, async () => {
    reads++
    if (release) await release
    return { status: 200, headers: { etag: '"fixture"' }, text: JSON.stringify({ schema: 1, records: {}, garbage: [] }) }
  })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 })
  t.after(() => sync.stop())
  const flush = () => new Promise(resolve => setImmediate(resolve))
  await sync.sync()
  t.mock.timers.tick(3600000); await flush()
  assert.equal(reads, 1, 'Successful sync must not poll even after an hour')
  sync.foreground(); sync.foreground()
  t.mock.timers.tick(0); await flush()
  assert.equal(reads, 2, 'Duplicate foreground events must merge')
  sync.foreground(); t.mock.timers.tick(0); await flush()
  assert.equal(reads, 2)
  t.mock.timers.tick(59999); sync.foreground(); t.mock.timers.tick(0); await flush()
  assert.equal(reads, 2)
  t.mock.timers.tick(1); sync.foreground(); t.mock.timers.tick(0); await flush()
  assert.equal(reads, 3)
  sync.status.pending = true
  sync.foreground(); t.mock.timers.tick(0); await flush()
  assert.equal(reads, 4, 'Pending changes bypass foreground cooldown')
  await sync.sync()
  assert.equal(reads, 5, 'Manual sync always executes')
  let finish
  release = new Promise(resolve => { finish = resolve })
  const pending = sync.sync()
  sync.foreground(); sync.foreground()
  finish(); await pending
  assert.equal(reads, 6, 'Foreground during sync must not force an extra round')
})

test('WebDAV: failed sync backs off to ten minutes, automatic events respect it, success resets it', async t => {
  const { LocalRepository, WebDavSync } = await bundle(t, 'data-entry.ts')
  const repo = new LocalRepository(driver()); await repo.init()
  let attempts = 0, failing = true
  const sync = new WebDavSync(repo, () => ({ url: 'https://fixture.invalid/', username: '', password: '', enabled: true }), async () => {
    attempts++
    if (failing) throw new Error('network fixture')
    return { status: 200, headers: { etag: '"fixture"' }, text: JSON.stringify({ schema: 1, records: {}, garbage: [] }) }
  })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 })
  t.after(() => sync.stop())
  const flush = () => new Promise(resolve => setImmediate(resolve))
  await assert.rejects(sync.sync(), /network fixture/)
  for (const delay of [30000, 60000, 120000, 240000, 480000, 600000, 600000]) {
    const count = attempts
    sync.schedule(0)
    t.mock.timers.tick(delay - 1); await flush()
    assert.equal(attempts, count)
    t.mock.timers.tick(1); await flush()
    assert.equal(attempts, count + 1)
  }
  failing = false
  await sync.sync()
  const count = attempts
  t.mock.timers.tick(1200000); await flush()
  assert.equal(attempts, count, 'Success cancels retry and has no periodic polling')
  failing = true
  await assert.rejects(sync.sync())
  t.mock.timers.tick(29999); await flush()
  assert.equal(attempts, count + 1)
  t.mock.timers.tick(1); await flush()
  assert.equal(attempts, count + 2, 'First failure after recovery starts at 30 seconds again')
  sync.stop()
  t.mock.timers.tick(1200000); await flush()
  assert.equal(attempts, count + 2, 'Stopped clients must release retry timers')
})

test('WebDAV: missing, weak or malformed index ETag blocks writes and recovers after correction', async t => {
  const { a, sa, dav } = await setup(t)
  await a.save(session()); await sa.sync()
  const index = dav.files.get('/deepseek-chat-v1-index.json'), originalTag = index.tag
  await a.rename('one', 'Unsynced local title')
  const content = () => [...dav.files].map(([name, file]) => [name, file.body])
  const before = content()
  for (const [enabled, tag, message] of [[false, originalTag, /无法读取 ETag/], [true, `W/${originalTag}`, /弱 ETag/], [true, 'invalid', /ETag 格式无效/]]) {
    dav.tag(enabled); index.tag = tag
    const start = dav.requests.length
    await assert.rejects(sa.sync(), error => {
      assert.match(error.message, message)
      assert.match(error.message, /请求：GET \/deepseek-chat-v1-index.json/)
      if (!enabled) assert.match(error.message, /文件 GET 响应包含 Access-Control-Expose-Headers: ETag/)
      return true
    })
    assert.ok(dav.requests.slice(start).every(request => request.method === 'GET'), 'Invalid ETag must stop all remote mutations')
    assert.deepEqual(content(), before)
  }
  dav.tag(true); index.tag = originalTag
  await sa.sync()
  assert.equal(sa.status.phase, 'idle')
  assert.notDeepEqual(content(), before)
})

test('WebDAV: pin and unpin metadata propagates in both directions without changing messages', async t => {
  const { a, b, sa, sb } = await setup(t)
  await a.save({ ...session(), pinned: true }); await sa.sync(); await sb.sync()
  assert.equal((await b.list())[0].pinned, true)
  await b.save({ ...await b.load('one'), pinned: false }); await sb.sync(); await sa.sync()
  assert.equal((await a.list())[0].pinned, false)
  assert.deepEqual((await a.load('one')).messages, session().messages)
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

test('WebDAV: obsolete-content cleanup failure remains retryable after periodic polling is removed', async t => {
  const { a, sa, dav } = await setup(t)
  await a.save(session()); await sa.sync()
  await a.rename('one', 'Updated content')
  dav.rejectResponse(request => request.method === 'DELETE' ? { status: 503, headers: {}, body: 'Cleanup temporarily unavailable' } : undefined)
  await assert.rejects(sa.sync(), /WebDAV 503[\s\S]*DELETE/)
  assert.equal(sa.status.phase, 'error')
  assert.equal(JSON.parse(dav.files.get('/deepseek-chat-v1-index.json').body).garbage.length, 1)
  dav.rejectResponse(undefined)
  await sa.sync()
  assert.equal(sa.status.phase, 'idle')
  assert.equal(JSON.parse(dav.files.get('/deepseek-chat-v1-index.json').body).garbage.length, 0)
  assert.equal((await a.load('one')).title, 'Updated content')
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

test('WebDAV: delayed requests serialize repeated triggers and coalesce the latest edit into one follow-up round', async t => {
  const { a, b, sa, sb, dav } = await setup(t)
  await a.save(session()); await sa.sync(); await sb.sync()
  let release, entered, blocked = false
  const started = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  dav.gate(async request => {
    if (!blocked && request.method === 'PUT' && request.url.endsWith('index.json')) {
      blocked = true; entered(); await gate
    }
  })
  await a.rename('one', 'First local edit')
  const start = dav.requests.length, first = sa.sync()
  await started
  const waiting = Array.from({ length: 20 }, () => sa.sync())
  for (let index = 0; index < 10; index++) {
    sa.foreground()
    await a.rename('one', `Latest edit ${index}`)
  }
  await new Promise(resolve => setTimeout(resolve, 1700)) // 让去抖计时器在慢请求未结束时实际触发。
  assert.equal(dav.requests.slice(start).filter(request => request.method === 'GET' && request.path.endsWith('index.json')).length, 1, 'Waiting triggers must not start concurrent rounds')
  release()
  await Promise.all([first, ...waiting])
  const calls = dav.requests.slice(start)
  assert.equal(calls.filter(request => request.method === 'PUT' && request.path.endsWith('index.json')).length, 4, 'Only two changed rounds, each publishing and cleaning one old version')
  assert.equal(calls.filter(request => request.method === 'GET' && request.path.endsWith('index.json')).length, 4, 'Repeated triggers must collapse to one follow-up round')
  await sb.sync()
  assert.equal((await b.load('one')).title, 'Latest edit 9')
  assert.equal(sa.status.pending, false)
  assert.equal(sa.status.phase, 'idle')
})
test('uTools WebDAV uses the preload HTTP adapter without requiring browser CORS', async t => {
  const { a, b, sb, dav, settings, WebDavSync } = await setup(t)
  const { bridge, temp, database } = require('./helpers.cjs')
  const host = bridge({ root: temp(t), db: database().db }).desktop
  dav.rejectResponse(request => !request.headers['user-agent'] ? { status: 403, headers: {}, body: 'Client identification required' } : undefined)
  const sync = new WebDavSync(a, () => settings, host.request)
  t.after(() => sync.stop())
  await a.save(session())
  await sync.test(settings)
  await sync.sync(); await sb.sync()
  assert.deepEqual(await b.load('one'), await a.load('one'))
  assert.ok(dav.requests.some(request => request.method === 'PUT' && request.path.endsWith('index.json')))
  for (const request of dav.requests.filter(request => request.headers['user-agent']?.startsWith('DeepChat/'))) {
    if (request.method === 'PUT') assert.equal(Number(request.headers['content-length']), Buffer.byteLength(request.body))
  }
  assert.ok(dav.requests.some(request => request.headers['user-agent']?.startsWith('DeepChat/')))
})

test('uTools WebDAV: 403 reports actual method/path and server reason with credentials redacted', async t => {
  const { a, dav, settings, WebDavSync } = await setup(t)
  const { bridge, temp, database } = require('./helpers.cjs')
  const host = bridge({ root: temp(t), db: database().db }).desktop
  settings.url += 'DeepChat/'
  const sync = new WebDavSync(a, () => settings, host.request)
  t.after(() => sync.stop())
  const auth = Buffer.from(`${settings.username}:${settings.password}`).toString('base64')
  dav.rejectResponse(() => ({ status: 403, headers: { 'Content-Type': 'application/xml', Server: 'test-dav' }, body: `<d:error xmlns:d="DAV:"><d:responsedescription>Write blocked: ${settings.password} Basic ${auth}</d:responsedescription></d:error>` }))
  const diagnostic = method => error => {
    assert.match(error.message, /WebDAV 403/)
    assert.ok(error.message.includes(`请求：${method} /DeepChat/deepseek-chat-`))
    assert.match(error.message, /Write blocked/)
    assert.match(error.message, /test-dav/)
    assert.ok(!error.message.includes(settings.password))
    assert.ok(!error.message.includes(auth))
    assert.ok(!error.message.includes('没有读写权限'))
    return true
  }
  await assert.rejects(sync.test(settings), diagnostic('PUT'))
  await assert.rejects(sync.sync(), diagnostic('GET'))
  assert.match(sync.status.error, /请求：GET/)
  dav.rejectResponse(() => ({ status: 403, headers: { Server: 'cloudflare', 'CF-Ray': 'test-ray', 'Content-Type': 'text/html' }, body: '<html><title>Attention Required! | Cloudflare</title><h1>Sorry, you have been blocked</h1></html>' }))
  await assert.rejects(sync.test(settings), error => {
    assert.match(error.message, /Cloudflare.*拦截/)
    assert.match(error.message, /test-ray/)
    assert.ok(!error.message.includes('<html>'))
    return true
  })
})

test('WebDAV: conditional probe rejection keeps HTTP error instead of claiming unsupported conditions', async t => {
  const { sa, settings, dav } = await setup(t)
  dav.rejectResponse(request => request.headers['if-match'] ? { status: 403, headers: {}, body: 'Conditional write blocked' } : undefined)
  await assert.rejects(sa.test(settings), /WebDAV 403[\s\S]*Conditional write blocked/)
})
