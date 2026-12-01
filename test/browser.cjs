const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { chromium } = require('playwright-core')
const { bridge, database, temp, session } = require('./helpers.cjs')
const root = path.resolve(__dirname, '../build/web')
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' }
async function listen(t, handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); assert.equal(server.listening, false) })
  return `http://127.0.0.1:${server.address().port}/`
}
const events = (text, model, usage, stopReason, sources = []) => [
  { type: 'message_start', message: { id: 'reply-test', model, usage: { ...usage, output_tokens: 0 } } },
  ...sources.length ? [
    { type: 'content_block_start', index: 10, content_block: { type: 'server_tool_use', id: 'search-test', name: 'deepseek_web_search', input: { action: 'search', queries: ['Vue docs'] }, caller: { type: 'direct' }, kind: 'search' } },
    { type: 'content_block_stop', index: 10 },
    { type: 'content_block_start', index: 11, content_block: { type: 'web_search_tool_result', tool_use_id: 'search-test', content: sources, kind: 'search' } },
    { type: 'content_block_stop', index: 11 },
  ] : [],
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stopReason }, usage },
  { type: 'message_stop' },
].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

async function assertModelMenu(page) {
  const menu = page.locator('.model-menu')
  await menu.waitFor()
  const bounds = await menu.boundingBox(), anchor = await page.locator('.send-control').boundingBox()
  const viewport = page.viewportSize()
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height, `Model menu exceeds viewport: ${JSON.stringify(bounds)}`)
  assert.ok(bounds.y + bounds.height <= anchor.y, 'Model menu must open above send button')
  assert.ok(Math.abs(bounds.x + bounds.width - anchor.x - anchor.width) <= 1, 'Model menu must align with send button right edge')
  const labels = await menu.locator('.model-option').evaluateAll(nodes => nodes.map(node => {
    const label = node.firstElementChild, rect = label.getBoundingClientRect()
    const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)
    return { text: label.textContent, left: rect.left, right: rect.right, width: rect.width, height: rect.height, color: getComputedStyle(label).color, background: getComputedStyle(node.parentElement).backgroundColor, visible: node.contains(hit) }
  }))
  assert.deepEqual(labels.map(label => label.text), ['快速', '强力'])
  for (const label of labels) {
    assert.ok(label.width > 0 && label.height > 0 && label.left >= bounds.x && label.right <= bounds.x + bounds.width && label.visible, `Model label must be painted inside menu: ${JSON.stringify(label)}`)
    assert.notEqual(label.color, label.background, 'Model label must contrast with background')
  }
}

async function assertUsage(page, count, screenshot) {
  const before = await page.locator('.message-column').boundingBox()
  await page.locator('.usage-toggle').click()
  const panel = page.locator('.usage-details')
  const expected = count === 2
    ? [['输入总量', '3,000'], ['缓存命中', '328'], ['缓存未命中', '2,672'], ['输出', '300'], ['合计', '3,300']]
    : [['输入总量', '1,000'], ['缓存命中', '128'], ['缓存未命中', '872'], ['输出', '100'], ['合计', '1,100']]
  for (const [label, value] of expected) {
    await panel.locator('.usage-row').filter({ hasText: label }).getByText(`${value} tokens`, { exact: true }).waitFor()
  }
  assert.ok((await panel.innerText()).includes(`已记录 ${count} 次请求`))
  assert.equal(await panel.locator('.usage-percent').innerText(), count === 2 ? '0.21%' : '0.10%')
  assert.ok((await panel.innerText()).includes(count === 2 ? '2,200 / 1,048,576 tokens' : '1,100 / 1,048,576 tokens'))
  assert.ok(!/费用|单价|金额|¥/.test(await panel.innerText()))
  assert.equal(await page.locator('.messages .usage-overlay').count(), 0)
  assert.equal(await page.locator('.usage-popover').evaluate(node => getComputedStyle(node).position), 'fixed')
  await page.waitForFunction(() => {
    const bounds = document.querySelector('.usage-popover').getBoundingClientRect()
    return bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight
  })
  const after = await page.locator('.message-column').boundingBox()
  assert.equal(after.height, before.height, 'Opening usage must not expand message layout')
  if (screenshot) {
    await page.getByText('已复制', { exact: true }).waitFor({ state: 'hidden' })
    await panel.screenshot({ path: path.resolve(__dirname, `../build/previews/${screenshot}.png`) })
    await page.screenshot({ path: path.resolve(__dirname, `../build/previews/${screenshot}-layer.png`) })
  }
  await panel.getByRole('button', { name: '关闭用量', exact: true }).click()
  await page.locator('.usage-overlay').waitFor({ state: 'hidden' })
}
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
  let revision = 0, denyDav = false
  const davUrl = await listen(t, async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', appUrl.slice(0, -1))
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-Match, If-None-Match')
    response.setHeader('Access-Control-Expose-Headers', 'ETag')
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return }
    let body = ''
    for await (const chunk of request) body += chunk
    if (denyDav) { response.writeHead(403, { 'Content-Type': 'application/xml' }); response.end('<d:error xmlns:d="DAV:"><d:responsedescription>Test blocked request browser-password</d:responsedescription></d:error>'); return }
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
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copiedText = text } }, configurable: true })
    window.open = url => { window.openedUrl = url; return null }
    window.recordedAudioFrames = 0
    const createProcessor = AudioContext.prototype.createScriptProcessor
    AudioContext.prototype.createScriptProcessor = function (...args) {
      const processor = createProcessor.apply(this, args)
      processor.addEventListener('audioprocess', () => { window.recordedAudioFrames++ })
      return processor
    }
  })
  const errors = [], apiRequests = [], messageRequests = []
  let answerCount = 0
  await context.route('https://api.deepseek.com/**', async route => {
    apiRequests.push(route.request().url())
    if (route.request().url().endsWith('/files')) await route.fulfill({ json: { id: 'file-browser-test' } })
    else if (route.request().url().endsWith('/models')) await route.fulfill({ json: { data: [] } })
    else if (route.request().url().endsWith('/asr')) await route.fulfill({ json: { text: 'Voice input from a simulated microphone.' } })
    else if (route.request().url().endsWith('/tts')) await route.fulfill({ contentType: 'audio/pcm', body: Buffer.alloc(4800) })
    else {
      const body = route.request().postDataJSON()
      messageRequests.push(body)
      const number = ++answerCount
      const usage = number === 2
        ? { input_tokens: 1800, cache_read_input_tokens: 200, cache_creation_input_tokens: 0, output_tokens: 200 }
        : { input_tokens: 872, cache_read_input_tokens: 128, cache_creation_input_tokens: 0, output_tokens: 100 }
      const text = number === 2 ? '\n\nContinuation answer.' : `Browser answer ${number}.\n\n**Vue works**\n\n\`\`\`js\nconst answer = 42\n\`\`\`\n\n$E=mc^2$`
      const sources = number === 3 ? [
        { type: 'web_search_result', url: 'https://source-one.test/docs', title: 'Vue documentation', snippet: 'Vue source', site_name: 'Vue', site_icon: `${appUrl}static/deepchat.svg`, page_age: null, encrypted_content: '' },
        { type: 'web_search_result', url: 'https://source-two.test/docs', title: 'API documentation', snippet: 'API source', site_name: 'Docs', site_icon: null, page_age: null, encrypted_content: '' },
        { type: 'web_search_result', url: 'https://source-three.test/docs', title: 'Reference guide', snippet: 'Reference', site_name: 'Reference', site_icon: `${appUrl}missing-icon.svg`, page_age: null, encrypted_content: '' },
      ] : []
      await route.fulfill({ contentType: 'text/event-stream', body: events(text, body.model, usage, number === 1 ? 'max_tokens' : 'end_turn', [...sources, ...sources.slice(0, 1)]) })
    }
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(appUrl)
  await page.getByText('有什么可以帮你？', { exact: true }).waitFor()
  assert.ok(await page.locator('.session-list').evaluate(node => getComputedStyle(node).overflowY === 'auto' && node.scrollHeight <= node.clientHeight))
  assert.equal(await page.title(), 'DeepChat')
  assert.equal((await page.locator('.brand').innerText()).trim(), 'DeepChat')
  assert.equal((await page.locator('.send-control .send-button').innerText()).trim(), '快速 ↑')
  assert.equal(await page.locator('.composer-tools .model-selector').count(), 0)
  assert.equal(await page.locator('.send-control .model-selector').count(), 1)
  assert.equal(await page.locator('.topbar .mobile-only').isVisible(), false)
  assert.equal(await page.locator('.settings-button').isVisible(), true)
  await page.setViewportSize({ width: 800, height: 675 })
  await page.locator('.model-selector').click()
  await assertModelMenu(page)
  fs.mkdirSync(path.resolve(__dirname, '../build/previews'), { recursive: true })
  await page.screenshot({ path: path.resolve(__dirname, '../build/previews/model-menu-desktop.png') })
  await page.keyboard.press('Escape')
  await page.locator('.model-menu').waitFor({ state: 'hidden' })
  await page.locator('.model-selector').press('Enter')
  await page.locator('.model-menu-mask').click({ position: { x: 20, y: 20 } })
  await page.locator('.model-menu').waitFor({ state: 'hidden' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('.shell.dark').waitFor()
  await page.locator('.model-selector').click()
  await assertModelMenu(page)
  await page.screenshot({ path: path.resolve(__dirname, '../build/previews/model-menu-dark.png') })
  await page.getByRole('menuitemradio', { name: '快速', exact: true }).click()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('.shell:not(.dark)').waitFor()
  await page.setViewportSize({ width: 1200, height: 860 })
  await page.getByText('配置 DeepSeek API Key', { exact: true }).click()
  const inputs = page.locator('.settings-dialog input')
  await inputs.nth(0).fill('browser-test-key')
  await page.getByText('保存密钥', { exact: true }).click()
  await page.getByText('密钥已保存到此设备', { exact: true }).waitFor()
  await inputs.nth(1).fill(davUrl)
  await inputs.nth(2).fill('browser-user')
  await inputs.nth(3).fill('browser-password')
  denyDav = true
  await page.getByText('测试连接', { exact: true }).click()
  const davError = page.locator('.settings-dialog .error-text')
  await davError.filter({ hasText: 'Test blocked request' }).waitFor()
  const diagnostic = await davError.innerText()
  assert.match(diagnostic, /WebDAV 403[\s\S]*请求：PUT \/deepseek-chat-probe-/)
  assert.ok(!diagnostic.includes('browser-password'))
  assert.equal(await davError.evaluate(node => getComputedStyle(node).whiteSpace), 'pre-wrap')
  denyDav = false
  await page.getByText('测试连接', { exact: true }).click()
  await page.getByText('读写、ETag 和并发保护测试通过', { exact: true }).waitFor()
  await page.locator('.settings-dialog uni-switch').click()
  await page.getByText('保存同步配置', { exact: true }).click()
  await page.getByText('同步配置已保存在此设备', { exact: true }).waitFor()
  await page.getByText('关闭', { exact: true }).click()
  await page.locator('.model-selector').click()
  await page.getByRole('menuitemradio', { name: '强力', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: '添加附件', exact: true }).getAttribute('aria-disabled'), 'true')
  await page.evaluate(() => {
    const data = new DataTransfer(); data.items.add(new File(['blocked'], 'blocked.txt'))
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }))
    document.querySelector('.shell').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  })
  assert.equal(await page.locator('.draft-file').count(), 0)
  assert.equal(apiRequests.filter(url => url.endsWith('/files')).length, 0)
  await page.locator('.model-selector').click()
  await page.getByRole('menuitemradio', { name: '快速', exact: true }).click()
  const fileChooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '添加附件', exact: true }).click()
  await (await fileChooser).setFiles({ name: 'browser-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Browser local attachment') })
  await page.getByText('已上传', { exact: true }).waitFor()
  await page.locator('.model-selector').click()
  assert.equal(await page.getByRole('menuitemradio', { name: '强力', exact: true }).getAttribute('aria-disabled'), 'true')
  assert.equal(await page.locator('.draft-file').count(), 1)
  await page.getByRole('menuitemradio', { name: '快速', exact: true }).click()
  await page.locator('textarea').fill('Hello from Vue')
  await page.getByRole('button', { name: '语音', exact: true }).click()
  await page.getByText('■ 结束录音', { exact: true }).waitFor()
  await page.waitForFunction(() => window.recordedAudioFrames > 0)
  await page.getByText('■ 结束录音', { exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea').value.includes('Voice input'))
  await page.getByText('快速 ↑', { exact: true }).click()
  await page.getByText('Browser answer 1.', { exact: true }).waitFor()
  await page.locator('.markdown .katex').waitFor()
  assert.equal(await page.locator('.markdown pre code').textContent(), 'const answer = 42\n')
  await page.getByRole('button', { name: '朗读', exact: true }).click()
  await page.getByRole('button', { name: '朗读', exact: true }).waitFor()
  const user = page.locator('.message.user'), assistant = page.locator('.message.assistant')
  await user.getByRole('button', { name: '复制', exact: true }).click()
  assert.ok((await page.evaluate(() => window.copiedText)).includes('Hello from Vue'))
  await assistant.locator('.message-actions').getByRole('button', { name: '复制', exact: true }).click()
  assert.ok((await page.evaluate(() => window.copiedText)).includes('Browser answer 1.'))
  const bubble = await user.locator('.user-bubble').boundingBox(), actions = await user.locator('.message-actions').boundingBox()
  assert.ok(actions.y >= bubble.y + bubble.height && Math.abs(actions.x + actions.width - bubble.x - bubble.width) < 2)
  await user.getByRole('button', { name: '编辑', exact: true }).click()
  assert.ok((await page.locator('.edit-dialog textarea').inputValue()).includes('Hello from Vue'))
  await page.locator('.edit-dialog').getByText('取消', { exact: true }).click()
  assert.equal(messageRequests[0].model, 'deepseek-flash')
  await assertUsage(page, 1)
  await page.getByRole('button', { name: '继续生成', exact: true }).click()
  await page.getByText('Continuation answer.', { exact: true }).waitFor()
  assert.equal(messageRequests[1].model, 'deepseek-flash')
  await assertUsage(page, 2, 'usage-desktop')
  await page.locator('.usage-toggle').click()
  await page.locator('.usage-overlay').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.usage-overlay').waitFor({ state: 'hidden' })
  await page.locator('.usage-toggle').click()
  await page.locator('.usage-overlay').click({ position: { x: 4, y: 4 } })
  await page.locator('.usage-overlay').waitFor({ state: 'hidden' })
  await page.locator('textarea').fill('Keep this draft when switching models')
  await page.locator('.model-selector').click()
  await assertModelMenu(page)
  assert.equal(await page.getByRole('menuitemradio', { name: '强力', exact: true }).getAttribute('aria-disabled'), 'true')
  await page.getByText('当前草稿或会话含附件', { exact: true }).waitFor()
  await page.getByRole('menuitemradio', { name: '快速', exact: true }).click()
  assert.equal(messageRequests.length, 2) // 切换模型不会触发发送。
  assert.equal(await page.locator('textarea').inputValue(), 'Keep this draft when switching models')
  assert.equal((await page.locator('.send-control .send-button').innerText()).trim(), '快速 ↑')
  await page.getByRole('button', { name: '重新生成', exact: true }).click()
  await page.getByText('Browser answer 3.', { exact: true }).waitFor()
  assert.equal(messageRequests[2].model, 'deepseek-flash')
  await page.getByRole('button', { name: '查看 3 个网页来源', exact: true }).click()
  assert.equal(await page.locator('.source-row').count(), 3)
  await page.getByRole('button', { name: '打开来源：Vue documentation', exact: true }).click()
  assert.equal(await page.evaluate(() => window.openedUrl), 'https://source-one.test/docs')
  await page.locator('.sources-header').getByText('收起', { exact: true }).click()
  await assertUsage(page, 1)
  await page.getByText('2 / 2', { exact: true }).waitFor()
  await page.reload()
  await page.locator('.session-title').first().click()
  await page.getByText('Browser answer 3.', { exact: true }).waitFor()
  await page.getByText('‹', { exact: true }).click()
  await page.getByText('Continuation answer.', { exact: true }).waitFor()
  await assertUsage(page, 2)
  await page.getByText('›', { exact: true }).click()
  await page.getByText('Browser answer 3.', { exact: true }).waitFor()
  assert.equal((await page.locator('.send-control .send-button').innerText()).trim(), '快速 ↑')
  await page.locator('.settings-button').click()
  await page.getByText('立即同步', { exact: true }).click()
  await page.getByText('同步完成', { exact: true }).waitFor()
  await page.getByText('关闭', { exact: true }).click()
  fs.mkdirSync(path.resolve(__dirname, '../build/previews'), { recursive: true })
  await page.locator('.message.assistant').screenshot({ path: path.resolve(__dirname, '../build/previews/message-actions-desktop.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('.shell.dark').waitFor()
  await page.locator('.message.assistant').screenshot({ path: path.resolve(__dirname, '../build/previews/message-actions-dark.png') })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('.shell:not(.dark)').waitFor()
  await page.screenshot({ path: path.resolve(__dirname, '../build/previews/web-desktop.png') })
  assert.ok(davFiles.size > 0)
  assert.ok(!JSON.stringify([...davFiles]).includes('browser-test-key'))
  assert.ok(!JSON.stringify([...davFiles]).includes('browser-password'))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 1)
  assert.equal(await page.locator('.topbar .mobile-only').isVisible(), true)
  assert.equal(await page.locator('.settings-button').isVisible(), false)
  await assertUsage(page, 1, 'usage-mobile')
  await page.getByText('设置', { exact: true }).click()
  await page.locator('.settings-dialog').waitFor()
  await page.getByText('关闭', { exact: true }).click()
  const sendBounds = await page.locator('.send-control').boundingBox()
  assert.ok(sendBounds.x >= 0 && sendBounds.x + sendBounds.width <= 390)
  await page.locator('.model-selector').click()
  await assertModelMenu(page)
  await page.screenshot({ path: path.resolve(__dirname, '../build/previews/model-menu-mobile.png') })
  await page.getByRole('menuitemradio', { name: '快速', exact: true }).click()
  assert.equal((await page.locator('.send-control .send-button').innerText()).trim(), '快速 ↑')
  await page.locator('.model-selector').click()
  await assertModelMenu(page)
  assert.equal(await page.getByRole('menuitemradio', { name: '强力', exact: true }).getAttribute('aria-disabled'), 'true')
  await page.getByRole('menuitemradio', { name: '快速', exact: true }).click()
  assert.equal((await page.locator('.send-control .send-button').innerText()).trim(), '快速 ↑')
  await page.locator('.model-menu').waitFor({ state: 'hidden' })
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
  await other.getByText('Browser answer 3.', { exact: true }).waitFor()
  await other.getByText('‹', { exact: true }).click()
  await other.getByText('Continuation answer.', { exact: true }).waitFor()
  await assertUsage(other, 2)
  await other.getByText('›', { exact: true }).click()
  await other.getByText('Browser answer 3.', { exact: true }).waitFor()
  assert.equal((await other.locator('.send-control .send-button').innerText()).trim(), '快速 ↑')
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
  await page.locator('.model-selector').click()
  await page.getByRole('menuitemradio', { name: '强力', exact: true }).click()
  await page.locator('textarea').fill('Plain text for Pro')
  await page.getByText('强力 ↑', { exact: true }).click()
  await page.getByText('Browser answer 4.', { exact: true }).waitFor()
  assert.equal(messageRequests[3].model, 'deepseek-v4-pro')
  // 真实 preload 桥接路径：uTools SDK 返回 false，必须写入 Electron 剪贴板。
  const nativeContext = await browser.newContext({ viewport: { width: 800, height: 675 } })
  const nativeWrites = []
  let failNativeCopy = false
  const { db } = database()
  const host = bridge({ root: temp(t), db, copyText: () => false, clipboardWrite: async text => {
    if (failNativeCopy) throw new Error('Clipboard busy')
    nativeWrites.push(text)
  } })
  await nativeContext.exposeFunction('__desktopCopy', text => host.desktop.copyText(text))
  const fixture = session('copy-fixture')
  fixture.messages[0].selectedChildId = fixture.messages[1].id
  fixture.messages[1].parentId = fixture.messages[0].id
  fixture.messages[1].blocks[0].text = 'Hosted reply\n\n```js\nconst native = true\n```'
  fixture.messages[1].usage = { input_tokens: 872, cache_read_input_tokens: 128, cache_creation_input_tokens: 0, output_tokens: 100 }
  await nativeContext.addInitScript(fixture => {
    window.nativeCopyDone = 0
    window.chatDesktop = {
      deviceId: 'utools-browser-test', deviceName: 'uTools test',
      request: async () => { throw new Error('Unexpected WebDAV request') },
      files: { prepare: async () => { throw new Error('Unexpected upload') }, release() {}, read() {}, open() {}, reconcile() {} },
      legacy: () => ({ sessions: [fixture], settings: {} }), on: () => () => {}, openExternal() {},
      copyText: async text => { await window.__desktopCopy(text); window.nativeCopyDone++ },
    }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('uTools must use native clipboard') } } })
  }, fixture)
  const nativePage = await nativeContext.newPage()
  nativePage.on('pageerror', error => errors.push(error.message))
  await nativePage.goto(appUrl)
  await nativePage.locator('.session-title').click()
  assert.ok(await nativePage.locator('.session-list').evaluate(node => getComputedStyle(node).overflowY === 'auto' && node.scrollHeight <= node.clientHeight))
  await nativePage.locator('.message.user .message-actions').getByRole('button', { name: '复制', exact: true }).click()
  await nativePage.waitForFunction(() => window.nativeCopyDone === 1)
  assert.equal(nativeWrites[0], fixture.messages[0].content)
  await nativePage.locator('.message.assistant .message-actions').getByRole('button', { name: '复制', exact: true }).click()
  await nativePage.waitForFunction(() => window.nativeCopyDone === 2)
  assert.equal(nativeWrites[1], fixture.messages[1].blocks[0].text)
  await nativePage.locator('.copy-code').click()
  await nativePage.waitForFunction(() => window.nativeCopyDone === 3)
  assert.equal(nativeWrites[2], 'const native = true\n')
  await assertUsage(nativePage, 1)
  failNativeCopy = true
  await nativePage.locator('.message.user .message-actions').getByRole('button', { name: '复制', exact: true }).click()
  await nativePage.getByText('复制失败，请重试', { exact: true }).waitFor()
  assert.equal(nativeWrites.length, 3)
  // 仅给隔离测试浏览器添加会话，验证真实溢出滚动与日期/菜单布局。
  await nativePage.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('deepseek-chat-v3', 1)
    request.onsuccess = () => {
      const database = request.result, tx = database.transaction('state', 'readwrite'), store = tx.objectStore('state')
      const root = store.get('root')
      root.onsuccess = () => {
        const state = root.result, sample = state.records['chat:copy-fixture']
        for (let index = 0; index < 30; index++) {
          const id = `scroll-fixture-${index}`
          state.records[`chat:${id}`] = { ...sample, id: `chat:${id}`, revision: `fixture-${index}`, value: { ...sample.value, id, title: `会话 ${index}：标题应使用整行宽度`, updatedAt: Date.now() + (index < 2 ? -(index + 1) * 86400000 : index) } }
        }
        store.put(state, 'root')
      }
      tx.oncomplete = () => { database.close(); resolve() }
      tx.onabort = tx.onerror = () => reject(tx.error)
    }
    request.onerror = () => reject(request.error)
  }))
  await nativePage.reload()
  await nativePage.waitForFunction(() => document.querySelectorAll('.session-item').length === 31)
  const firstItem = nativePage.locator('.session-item').first()
  const titleBounds = await firstItem.locator('.session-title').boundingBox(), metaBounds = await firstItem.locator('.session-meta').boundingBox()
  assert.ok(metaBounds.y >= titleBounds.y + titleBounds.height)
  assert.equal(await firstItem.locator('.session-meta .session-menu').count(), 1)
  const itemBounds = await firstItem.boundingBox()
  assert.ok(titleBounds.width >= itemBounds.width - 18)
  await firstItem.locator('.session-title').click()
  const selectedTitle = await firstItem.locator('.session-title').innerText()
  assert.ok(await nativePage.locator('.session-list').evaluate(node => node.scrollHeight > node.clientHeight))
  await nativePage.locator('.session-list').hover()
  await nativePage.mouse.wheel(0, 500)
  await nativePage.waitForFunction(() => document.querySelector('.session-list').scrollTop > 0)
  await nativePage.locator('.session-menu').last().click()
  await nativePage.getByText('重命名', { exact: true }).waitFor()
  assert.equal(await nativePage.locator('.session-item.active .session-title').innerText(), selectedTitle)
  await nativePage.locator('.uni-actionsheet__mask:visible').click({ position: { x: 4, y: 4 } })
  await nativePage.getByText('重命名', { exact: true }).waitFor({ state: 'hidden' })
  await nativePage.screenshot({ path: path.resolve(__dirname, '../build/previews/session-list-overflow.png') })
  // 官网式侧栏：按需搜索、桌面收起/恢复、窄屏抽屉。
  assert.equal(await nativePage.locator('.session-search').count(), 0)
  await nativePage.getByRole('button', { name: '搜索会话', exact: true }).click()
  await nativePage.locator('.session-search input').fill('会话 12：')
  await nativePage.waitForFunction(() => document.querySelectorAll('.session-item').length === 1)
  assert.ok((await nativePage.locator('.session-title').innerText()).startsWith('会话 12：'))
  assert.ok(await nativePage.locator('.session-list').evaluate(node => node.scrollHeight <= node.clientHeight))
  await nativePage.getByRole('button', { name: '搜索会话', exact: true }).click()
  await nativePage.waitForFunction(() => document.querySelectorAll('.session-item').length === 31)
  await nativePage.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await nativePage.locator('.sidebar').waitFor({ state: 'hidden' })
  await nativePage.reload()
  await nativePage.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await nativePage.getByRole('button', { name: '收起侧栏', exact: true }).waitFor()
  await nativePage.screenshot({ path: path.resolve(__dirname, '../build/previews/sidebar-desktop.png') })
  await nativePage.locator('.new-chat').click()
  await nativePage.locator('.welcome').waitFor()
  const target = nativePage.locator('.session-item').filter({ hasText: '会话 12：' })
  await target.locator('.session-title').click()
  const activeBeforeBatch = await nativePage.locator('.topbar>uni-text').innerText()
  await nativePage.locator('.batch-entry').click()
  await nativePage.getByText('选择会话', { exact: true }).waitFor()
  assert.ok(await nativePage.locator('.batch-pin').evaluate(node => node.hasAttribute('disabled')))
  assert.equal((await nativePage.locator('.batch-pin').innerText()).trim(), '置顶')
  assert.equal(await nativePage.locator('.session-menu').count(), 0)
  assert.equal(await nativePage.locator('.sidebar-footer').count(), 0)
  for (const label of ['今天', '昨天', '7 天内']) assert.equal(await nativePage.locator('.session-group-label').filter({ hasText: label }).count(), 1)
  await target.locator('.session-check').click()
  await nativePage.locator('.session-item').filter({ hasText: '会话 13：' }).locator('.session-title').click()
  await nativePage.getByText('已选 2 项', { exact: true }).waitFor()
  assert.equal(await nativePage.locator('.topbar>uni-text').innerText(), activeBeforeBatch, 'Selecting rows must not navigate')
  await nativePage.locator('.batch-delete').click()
  await nativePage.getByText('删除 2 个会话？', { exact: true }).waitFor()
  await nativePage.locator('.uni-modal__btn_default').click()
  assert.equal(await nativePage.locator('.session-item').count(), 31)
  await nativePage.getByRole('button', { name: '置顶', exact: true }).click()
  await nativePage.getByText('选择会话', { exact: true }).waitFor({ state: 'hidden' })
  assert.ok((await nativePage.locator('.session-item').first().innerText()).includes('会话 13：'))
  assert.ok((await nativePage.locator('.session-item').nth(1).innerText()).includes('会话 12：'))
  await nativePage.reload()
  await nativePage.locator('.session-item').first().locator('.session-date').filter({ hasText: '置顶' }).waitFor()
  await nativePage.locator('.batch-entry').click()
  await nativePage.locator('.session-group-label').filter({ hasText: '已置顶' }).waitFor()
  await nativePage.locator('.session-item').filter({ hasText: '会话 12：' }).locator('.session-check').click()
  await nativePage.locator('.session-item').filter({ hasText: '会话 13：' }).locator('.session-check').click()
  await nativePage.getByRole('button', { name: '取消置顶', exact: true }).click()
  await nativePage.getByText('选择会话', { exact: true }).waitFor({ state: 'hidden' })
  await nativePage.locator('.batch-entry').click()
  await nativePage.locator('.select-all').click()
  await nativePage.getByText('已选 31 项', { exact: true }).waitFor()
  await nativePage.locator('.select-all').click()
  await nativePage.getByText('已选 0 项', { exact: true }).waitFor()
  await nativePage.locator('.session-item').filter({ hasText: '会话 12：' }).locator('.session-check').click()
  await nativePage.locator('.session-item').filter({ hasText: '会话 13：' }).locator('.session-check').click()
  await nativePage.screenshot({ path: path.resolve(__dirname, '../build/previews/sidebar-batch-desktop.png') })
  await nativePage.locator('.batch-delete').click()
  await nativePage.getByText('删除 2 个会话？', { exact: true }).waitFor()
  await nativePage.locator('.uni-modal__btn_primary').click()
  await nativePage.waitForFunction(() => document.querySelectorAll('.session-item').length === 29)
  await nativePage.getByRole('button', { name: '收起侧栏', exact: true }).waitFor()
  await nativePage.reload()
  await nativePage.waitForFunction(() => document.querySelectorAll('.session-item').length === 29)
  assert.equal(await nativePage.locator('.session-item').filter({ hasText: '会话 12：' }).count(), 0)
  await nativePage.setViewportSize({ width: 390, height: 844 })
  await nativePage.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await nativePage.locator('.shell.sidebar-open').waitFor()
  await nativePage.getByRole('button', { name: '收起侧栏', exact: true }).click()
  await nativePage.locator('.shell:not(.sidebar-open)').waitFor()
  await nativePage.getByRole('button', { name: '展开侧栏', exact: true }).click()
  await nativePage.locator('.batch-entry').click()
  await nativePage.locator('.session-check').first().click()
  await nativePage.screenshot({ path: path.resolve(__dirname, '../build/previews/sidebar-batch-mobile.png') })
  await nativePage.getByRole('button', { name: '退出批量管理', exact: true }).click()
  await nativePage.locator('.new-chat').click()
  await nativePage.locator('.welcome').waitFor()
  await nativePage.locator('.shell:not(.sidebar-open)').waitFor()
  await nativeContext.close()
  assert.deepEqual(errors, [])
  assert.equal(answerCount, 4)
  assert.ok(apiRequests.every(url => url.startsWith('https://api.deepseek.com/')))
})
