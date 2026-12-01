const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { chromium } = require('playwright-core')
const root = path.resolve(__dirname, '../build/web')
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' }
async function listen(t, handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); assert.equal(server.listening, false) })
  return `http://127.0.0.1:${server.address().port}/`
}
const events = text => [
  { type: 'message_start', message: { id: 'reply-test', model: 'deepseek-flash' } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } },
  { type: 'message_stop' },
].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
test('browser: Vue UI → local save/reload → CORS WebDAV → second device → mobile layout', { timeout: 90000 }, async t => {
  assert.ok(fs.existsSync(path.join(root, 'index.html')), 'Run pnpm build:web before browser tests')
  const appUrl = await listen(t, (request, response) => {
    const filename = path.resolve(root, '.' + decodeURIComponent(new URL(request.url, 'http://local').pathname))
    const target = filename === root ? path.join(root, 'index.html') : filename
    if (!target.startsWith(root + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) { response.writeHead(404); response.end(); return }
    response.writeHead(200, { 'Content-Type': types[path.extname(target)] || 'application/octet-stream' })
    fs.createReadStream(target).pipe(response)
  })
  const davFiles = new Map()
  let revision = 0
  const davUrl = await listen(t, async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', appUrl.slice(0, -1))
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-Match, If-None-Match')
    response.setHeader('Access-Control-Expose-Headers', 'ETag')
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return }
    let body = ''
    for await (const chunk of request) body += chunk
    const current = davFiles.get(request.url)
    if (request.method === 'GET') { response.writeHead(current ? 200 : 404, current ? { ETag: current.tag } : {}); response.end(current?.body || ''); return }
    if (request.method === 'DELETE') { davFiles.delete(request.url); response.writeHead(204); response.end(); return }
    if (request.method === 'PUT') {
      if (request.headers['if-none-match'] === '*' && current || request.headers['if-match'] && request.headers['if-match'] !== current?.tag) { response.writeHead(412); response.end(); return }
      const tag = `"${++revision}"`
      davFiles.set(request.url, { body, tag }); response.writeHead(201, { ETag: tag }); response.end(); return
    }
    response.writeHead(405); response.end()
  })
  const executable = process.env.BROWSER_PATH || [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ].find(filename => fs.existsSync(filename))
  const browserServer = await chromium.launchServer({ executablePath: executable, headless: true, chromiumSandbox: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  t.after(async () => {
    await browserServer.close()
    assert.ok(browserServer.process().exitCode !== null || browserServer.process().signalCode !== null, 'Temporary browser must exit')
  })
  const browser = await chromium.connect(browserServer.wsEndpoint())
  const context = await browser.newContext({ viewport: { width: 1200, height: 860 }, permissions: ['microphone'] })
  await context.addInitScript(() => {
    window.recordedAudioFrames = 0
    const createProcessor = AudioContext.prototype.createScriptProcessor
    AudioContext.prototype.createScriptProcessor = function (...args) {
      const processor = createProcessor.apply(this, args)
      processor.addEventListener('audioprocess', () => { window.recordedAudioFrames++ })
      return processor
    }
  })
  const errors = [], apiRequests = []
  let answerCount = 0
  await context.route('https://api.deepseek.com/**', async route => {
    apiRequests.push(route.request().url())
    if (route.request().url().endsWith('/files')) await route.fulfill({ json: { id: 'file-browser-test' } })
    else if (route.request().url().endsWith('/models')) await route.fulfill({ json: { data: [] } })
    else if (route.request().url().endsWith('/asr')) await route.fulfill({ json: { text: 'Voice input from a simulated microphone.' } })
    else if (route.request().url().endsWith('/tts')) await route.fulfill({ contentType: 'audio/pcm', body: Buffer.alloc(4800) })
    else await route.fulfill({ contentType: 'text/event-stream', body: events(`Browser answer ${++answerCount}.\n\n**Vue works**\n\n\`\`\`js\nconst answer = 42\n\`\`\`\n\n$E=mc^2$`) })
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(appUrl)
  await page.getByText('有什么可以帮你？', { exact: true }).waitFor()
  assert.equal(await page.title(), 'DeepChat')
  assert.equal((await page.locator('.brand').innerText()).trim(), 'DeepChat')
  assert.equal(await page.locator('.topbar .mobile-only').isVisible(), false)
  assert.equal(await page.locator('.settings-button').isVisible(), true)
  await page.getByText('配置 DeepSeek API Key', { exact: true }).click()
  const inputs = page.locator('.settings-dialog input')
  await inputs.nth(0).fill('browser-test-key')
  await page.getByText('保存密钥', { exact: true }).click()
  await page.getByText('密钥已保存到此设备', { exact: true }).waitFor()
  await inputs.nth(1).fill(davUrl)
  await inputs.nth(2).fill('browser-user')
  await inputs.nth(3).fill('browser-password')
  await page.getByText('测试连接', { exact: true }).click()
  await page.getByText('读写、ETag 和并发保护测试通过', { exact: true }).waitFor()
  await page.locator('.settings-dialog uni-switch').click()
  await page.getByText('保存同步配置', { exact: true }).click()
  await page.getByText('同步配置已保存在此设备', { exact: true }).waitFor()
  await page.getByText('关闭', { exact: true }).click()
  const fileChooser = page.waitForEvent('filechooser')
  await page.getByText('＋ 附件', { exact: true }).click()
  await (await fileChooser).setFiles({ name: 'browser-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Browser local attachment') })
  await page.getByText('已上传', { exact: true }).waitFor()
  await page.locator('textarea').fill('Hello from Vue')
  await page.getByText('语音', { exact: true }).click()
  await page.getByText('■ 结束录音', { exact: true }).waitFor()
  await page.waitForFunction(() => window.recordedAudioFrames > 0)
  await page.getByText('■ 结束录音', { exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea').value.includes('Voice input'))
  await page.getByText('发送 ↑', { exact: true }).click()
  await page.getByText('Browser answer 1.', { exact: true }).waitFor()
  await page.locator('.markdown .katex').waitFor()
  assert.equal(await page.locator('.markdown pre code').textContent(), 'const answer = 42\n')
  await page.getByText('朗读', { exact: true }).click()
  await page.getByText('朗读', { exact: true }).waitFor()
  await page.getByText('重新生成', { exact: true }).click()
  await page.getByText('Browser answer 2.', { exact: true }).waitFor()
  await page.getByText('2 / 2', { exact: true }).waitFor()
  await page.reload()
  await page.locator('.session-title').first().click()
  await page.getByText('Browser answer 2.', { exact: true }).waitFor()
  await page.locator('.settings-button').click()
  await page.getByText('立即同步', { exact: true }).click()
  await page.getByText('同步完成', { exact: true }).waitFor()
  await page.getByText('关闭', { exact: true }).click()
  fs.mkdirSync(path.resolve(__dirname, '../build/previews'), { recursive: true })
  await page.screenshot({ path: path.resolve(__dirname, '../build/previews/web-desktop.png') })
  assert.ok(davFiles.size > 0)
  assert.ok(!JSON.stringify([...davFiles]).includes('browser-test-key'))
  assert.ok(!JSON.stringify([...davFiles]).includes('browser-password'))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 1)
  assert.equal(await page.locator('.topbar .mobile-only').isVisible(), true)
  assert.equal(await page.locator('.settings-button').isVisible(), false)
  await page.getByText('设置', { exact: true }).click()
  await page.locator('.settings-dialog').waitFor()
  await page.getByText('关闭', { exact: true }).click()
  await page.screenshot({ path: path.resolve(__dirname, '../build/previews/web-mobile.png') })
  assert.ok(await page.locator('.menu-toggle').isVisible())
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  assert.equal(overflow, false)
  const images = await page.locator('uni-image img').evaluateAll(nodes => nodes.map(node => ({ src: node.src, loaded: node.complete && node.naturalWidth > 0 })))
  assert.ok(images.every(image => image.loaded), JSON.stringify(images))
  const second = await browser.newContext({ viewport: { width: 1200, height: 860 } })
  const other = await second.newPage()
  other.on('pageerror', error => errors.push(error.message))
  await other.goto(appUrl)
  await other.getByText('配置 DeepSeek API Key', { exact: true }).click()
  const otherInputs = other.locator('.settings-dialog input')
  assert.equal(await otherInputs.nth(0).inputValue(), '')
  await otherInputs.nth(1).fill(davUrl)
  await otherInputs.nth(2).fill('browser-user')
  await otherInputs.nth(3).fill('browser-password')
  await other.locator('.settings-dialog uni-switch').click()
  await other.getByText('保存同步配置', { exact: true }).click()
  await other.getByText('同步配置已保存在此设备', { exact: true }).waitFor()
  await other.getByText('关闭', { exact: true }).click()
  await other.locator('.session-title').first().click()
  await other.getByText('Browser answer 2.', { exact: true }).waitFor()
  assert.ok((await other.locator('.attachment').textContent()).includes('原文件位于其他设备'))
  await other.locator('.session-menu').first().click()
  await other.getByText('删除聊天', { exact: true }).click()
  await other.locator('.uni-modal__btn_primary').click()
  await other.getByText('对话会自动保存到此设备', { exact: true }).waitFor()
  await other.locator('.settings-button').click()
  await other.getByText('立即同步', { exact: true }).click()
  await other.getByText('同步完成', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1200, height: 860 })
  await page.locator('.settings-button').click()
  await page.getByText('立即同步', { exact: true }).click()
  await page.getByText('同步完成', { exact: true }).waitFor()
  await page.getByText('关闭', { exact: true }).click()
  await page.getByText('对话会自动保存到此设备', { exact: true }).waitFor()
  const blobCount = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('deepseek-chat-v3', 1)
    request.onsuccess = () => {
      const database = request.result
      const count = database.transaction('files').objectStore('files').count()
      count.onsuccess = () => { database.close(); resolve(count.result) }
      count.onerror = () => reject(count.error)
    }
    request.onerror = () => reject(request.error)
  }))
  assert.equal(blobCount, 0)
  assert.deepEqual(errors, [])
  assert.equal(answerCount, 2)
  assert.ok(apiRequests.every(url => url.startsWith('https://api.deepseek.com/')))
})
