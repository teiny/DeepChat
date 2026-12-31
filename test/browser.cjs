const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { chromium } = require('playwright-core')
const { bridge, database, temp, session } = require('./helpers.cjs')
const root = path.resolve(__dirname, '../build/web')
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json' }
async function listen(t, handler, tls) {
  const server = tls ? require('node:https').createServer(tls, handler) : http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); assert.equal(server.listening, false) })
  return `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}/`
}
function serveApp(pathname, response) {
  const filename = path.resolve(root, '.' + decodeURIComponent(pathname))
  const target = filename === root ? path.join(root, 'index.html') : filename
  if (!target.startsWith(root + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) { response.writeHead(404); response.end(); return }
  response.writeHead(200, { 'Content-Type': types[path.extname(target)] || 'application/octet-stream' })
  fs.createReadStream(target).pipe(response)
}
function browserExecutable() {
  return process.env.BROWSER_PATH || [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ].find(filename => fs.existsSync(filename))
}
async function launchBrowser(t) {
  const browserServer = await chromium.launchServer({ executablePath: browserExecutable(), headless: true, chromiumSandbox: true })
  t.after(async () => {
    await browserServer.close()
    assert.ok(browserServer.process().exitCode !== null || browserServer.process().signalCode !== null, 'Temporary browser must exit')
  })
  return chromium.connect(browserServer.wsEndpoint())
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

async function assertNativeStyles(page, width, height, scheme) {
  await page.setViewportSize({ width, height })
  await page.emulateMedia({ colorScheme: scheme })
  await page.locator(scheme === 'dark' ? '.shell.dark' : '.shell:not(.dark)').waitFor()
  assert.equal(await page.locator('.shell').evaluate(node => getComputedStyle(node).colorScheme), scheme, 'Native controls must follow the app theme')
  const prompt = page.locator('.prompt')
  await prompt.fill('测试一下输入框')
  await prompt.focus()
  const state = await prompt.evaluate(element => {
    const style = getComputedStyle(element), composer = element.closest('.composer'), bounds = composer.getBoundingClientRect()
    const outside = Array.from(composer.querySelectorAll('.prompt,.toggle,.attach-button,.send-control')).some(control => {
      const rect = control.getBoundingClientRect()
      return rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom
    })
    const messages = document.querySelector('.messages')
    return { outline: style.outlineStyle, border: style.borderWidth, shadow: style.boxShadow, outside, extraScroll: messages.scrollHeight - messages.clientHeight }
  })
  fs.mkdirSync(path.resolve(__dirname, '../build/previews'), { recursive: true })
  await page.locator('.composer-wrap').screenshot({ path: path.resolve(__dirname, `../build/previews/composer-${width}-${scheme}.png`) })
  assert.equal(state.outline, 'none', 'Focused composer must not show an inner rectangle')
  assert.equal(state.border, '0px')
  assert.equal(state.shadow, 'none')
  assert.equal(state.outside, false, `Composer controls must fit at ${width}px`)
  assert.ok(state.extraScroll <= 1, 'Empty welcome page must not have an extra scrollbar')
  await prompt.fill('')
  if (width > 760) await page.locator('.settings-button').click()
  else await page.locator('.topbar .mobile-only').click()
  const dialog = page.locator('.settings-dialog'), rect = await dialog.boundingBox()
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height, 'Settings must fit viewport')
  await dialog.locator('#api-key').focus()
  assert.equal(await dialog.locator('#api-key').evaluate(node => getComputedStyle(node).outlineWidth), '2px', 'Standalone fields retain keyboard focus indication')
  assert.ok(await dialog.locator('.settings-scroll').evaluate(node => node.scrollWidth <= node.clientWidth), 'Settings must not overflow horizontally')
  await page.screenshot({ path: path.resolve(__dirname, `../build/previews/settings-${width}-${scheme}.png`) })
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  if (width > 760) {
    const status = await page.locator('.sync-line').boundingBox()
    const textTop = await page.locator('.settings-button').evaluate(node => {
      const range = document.createRange(); range.selectNodeContents(node)
      return range.getBoundingClientRect().top
    })
    assert.ok(textTop >= status.y + status.height + 6, 'Sidebar settings must retain spacing below sync status')
  }
}

async function assertTextSelection(page, target, text) {
  await target.scrollIntoViewIfNeeded()
  const points = await target.evaluate((element, text) => {
    window.getSelection().removeAllRanges()
    const start = element.textContent.indexOf(text)
    if (start < 0) throw new Error('Selection fixture text is missing')
    const nodes = [], walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) nodes.push(walker.currentNode)
    const bounds = offset => {
      for (const node of nodes) {
        if (offset < node.length) {
          const range = document.createRange()
          range.setStart(node, offset); range.setEnd(node, offset + 1)
          const rect = range.getBoundingClientRect()
          return { left: rect.left, right: rect.right, y: (rect.top + rect.bottom) / 2 }
        }
        offset -= node.length
      }
      throw new Error('Selection fixture has no text bounds')
    }
    return { first: bounds(start), last: bounds(start + text.length - 1) }
  }, text)
  await page.mouse.move(points.first.left + 0.5, points.first.y)
  await page.mouse.down()
  await page.mouse.move(points.last.right - 0.5, points.last.y, { steps: 12 })
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.getSelection().toString()), text, 'Dragging must select rendered text')
  await page.evaluate(() => window.getSelection().removeAllRanges())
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
  const progress = await panel.locator('.usage-progress>div').evaluate(node => ({ height: node.getBoundingClientRect().height, color: getComputedStyle(node).backgroundColor }))
  assert.ok(progress.height > 0 && progress.color !== 'rgba(0, 0, 0, 0)', 'Context usage bar must have a visible fill')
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
  const appUrl = await listen(t, (request, response) => serveApp(new URL(request.url, 'http://local').pathname, response))
  const davFiles = new Map(), davRequests = []
  let revision = 0, denyDav = false, exposeTag = true
  const davUrl = await listen(t, async (request, response) => {
    davRequests.push({ method: request.method, path: request.url })
    response.setHeader('Access-Control-Allow-Origin', appUrl.slice(0, -1))
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-Match, If-None-Match')
    if (exposeTag || request.method === 'OPTIONS') response.setHeader('Access-Control-Expose-Headers', 'ETag')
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
  const browser = await launchBrowser(t)
  const context = await browser.newContext({ viewport: { width: 1200, height: 860 } })
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copiedText = text } }, configurable: true })
    window.open = url => { window.openedUrl = url; return null }

  })
  const errors = [], apiRequests = [], messageRequests = []
  let answerCount = 0
  await context.route('https://api.deepseek.com/**', async route => {
    apiRequests.push(route.request().url())
    if (route.request().url().endsWith('/files')) await route.fulfill({ json: { id: 'file-browser-test' } })
    else if (route.request().url().endsWith('/models')) await route.fulfill({ json: { data: [] } })
    else if (/\/(asr|tts)$/.test(route.request().url())) await route.abort()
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
  const icons = await page.locator('link[rel="icon"]').evaluateAll(nodes => nodes.map(node => ({ href: node.href, type: node.type })))
  assert.deepEqual(icons.map(icon => icon.type), ['image/png', 'image/svg+xml'])
  for (const icon of icons) {
    const response = await context.request.get(icon.href)
    assert.equal(response.status(), 200, 'Favicon resource must exist in built output')
    const loaded = await page.evaluate(src => new Promise(resolve => {
      const icon = new Image(); icon.onload = () => resolve(icon.naturalWidth > 0); icon.onerror = () => resolve(false); icon.src = src
    }), icon.href)
    assert.equal(loaded, true, 'Favicon must decode as an image')
  }
  assert.ok(await page.locator('.session-list').evaluate(node => getComputedStyle(node).overflowY === 'auto' && node.scrollHeight <= node.clientHeight))
  assert.equal(await page.title(), 'DeepChat')
  assert.equal((await page.locator('.brand').innerText()).trim(), 'DeepChat')
  assert.equal((await page.locator('.send-control .send-button').innerText()).trim(), '快速 ↑')
  assert.equal(await page.locator('.composer-tools .model-selector').count(), 0)
  assert.equal(await page.locator('.send-control .model-selector').count(), 1)
  assert.equal(await page.locator('.topbar .mobile-only').isVisible(), false)
  assert.equal(await page.locator('.settings-button').isVisible(), true)
  for (const [width, height] of [[1200, 860], [800, 675], [390, 568], [320, 568]]) {
    for (const scheme of ['light', 'dark']) await assertNativeStyles(page, width, height, scheme)
  }
  await page.emulateMedia({ colorScheme: 'light' })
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
  await assertTextSelection(page, page.locator('.settings-dialog .hint').first(), '先在服务中创建一个专用目录')
  assert.equal(await page.getByRole('combobox').count(), 3, 'Only theme, language and location controls remain; no voice setting')
  await page.getByRole('combobox', { name: '主题', exact: true }).selectOption('dark')
  await page.locator('.shell.dark').waitFor()
  await page.getByRole('combobox', { name: '主题', exact: true }).selectOption('system')
  await page.locator('.shell:not(.dark)').waitFor()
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
  await assertTextSelection(page, davError, '服务器拒绝本次请求')
  denyDav = false
  await page.getByText('测试连接', { exact: true }).click()
  await page.getByText('读写、ETag 和并发保护测试通过', { exact: true }).waitFor()
  await page.getByRole('switch', { name: '自动同步', exact: true }).click()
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
  assert.equal(await page.getByRole('button', { name: '语音', exact: true }).count(), 0)
  await page.getByText('快速 ↑', { exact: true }).click()
  await page.getByText('Browser answer 1.', { exact: true }).waitFor()
  await page.locator('.markdown .katex').waitFor()
  assert.equal(await page.locator('.markdown pre code').textContent(), 'const answer = 42\n')
  assert.equal(await page.getByRole('button', { name: '朗读', exact: true }).count(), 0)
  const user = page.locator('.message.user'), assistant = page.locator('.message.assistant')
  await assertTextSelection(page, user.locator('.user-text'), 'Hello from Vue')
  await assertTextSelection(page, assistant.locator('.markdown').first(), 'Browser answer 1.')
  await assertTextSelection(page, assistant.locator('.markdown pre code'), 'const answer = 42')
  await user.getByRole('button', { name: '复制', exact: true }).click()
  assert.ok((await page.evaluate(() => window.copiedText)).includes('Hello from Vue'))
  await assistant.locator('.message-actions').getByRole('button', { name: '复制', exact: true }).click()
  assert.ok((await page.evaluate(() => window.copiedText)).includes('Browser answer 1.'))
  const bubble = await user.locator('.user-bubble').boundingBox(), actions = await user.locator('.message-actions').boundingBox()
  assert.ok(actions.y >= bubble.y + bubble.height && Math.abs(actions.x + actions.width - bubble.x - bubble.width) < 2)
  await user.getByRole('button', { name: '编辑', exact: true }).click()
  assert.ok((await page.locator('.edit-dialog textarea').inputValue()).includes('Hello from Vue'))
  for (const [width, height] of [[1200, 860], [390, 568], [320, 568]]) {
    await page.setViewportSize({ width, height })
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.locator('.edit-dialog textarea').focus()
      const editor = await page.locator('.edit-dialog textarea').evaluate(node => ({ resize: getComputedStyle(node).resize, border: getComputedStyle(node).borderStyle }))
      assert.deepEqual(editor, { resize: 'none', border: 'solid' }, 'Editor must not expose browser inset borders or drag handles')
      const bounds = await page.locator('.edit-dialog').boundingBox()
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height, 'Editor must fit viewport')
      await page.screenshot({ path: path.resolve(__dirname, `../build/previews/edit-dialog-${width}-${scheme}.png`) })
    }
  }
  await page.setViewportSize({ width: 1200, height: 860 })
  await page.emulateMedia({ colorScheme: 'light' })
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
  // ETag 实际存在，但仅 OPTIONS 暴露它：真实浏览器必须报告 CORS 配置并停止写入。
  exposeTag = false
  const remoteBeforeHiddenTag = JSON.stringify([...davFiles]), requestsBeforeHiddenTag = davRequests.length
  await page.getByText('立即同步', { exact: true }).click()
  await davError.filter({ hasText: '文件 GET 响应包含 Access-Control-Expose-Headers: ETag' }).waitFor()
  assert.ok((await davError.innerText()).includes('请求：GET /deepseek-chat-v1-index.json'))
  assert.equal(JSON.stringify([...davFiles]), remoteBeforeHiddenTag)
  assert.ok(davRequests.slice(requestsBeforeHiddenTag).every(request => request.method === 'GET'))
  exposeTag = true
  await page.getByText('立即同步', { exact: true }).click()
  await page.getByText('同步完成', { exact: true }).waitFor()
  await page.getByText('关闭', { exact: true }).click()
  const beforeFocus = davRequests.length
  await page.evaluate(() => {
    for (let index = 0; index < 10; index++) window.dispatchEvent(new Event('focus'))
  })
  await page.waitForTimeout(150)
  assert.equal(davRequests.length, beforeFocus, 'Recent successful Web sync must suppress repeated foreground events')
  const localTab = await context.newPage()
  await localTab.goto(appUrl)
  await localTab.locator('.sync-line .status-dot.idle').waitFor()
  await localTab.locator('.settings-button').click()
  const beforeLocalSetting = davRequests.length
  await localTab.locator('#api-key').fill('changed-device-local-key')
  await localTab.getByText('保存密钥', { exact: true }).click()
  await localTab.getByText('密钥已保存到此设备', { exact: true }).waitFor()
  await localTab.waitForTimeout(1700)
  assert.equal(davRequests.length, beforeLocalSetting, 'Local-only changes must not trigger WebDAV in either tab')
  await localTab.getByText('保存同步配置', { exact: true }).click()
  await localTab.getByText('同步配置已保存在此设备', { exact: true }).waitFor()
  await localTab.waitForTimeout(150)
  assert.equal(davRequests.length, beforeLocalSetting, 'Saving identical WebDAV configuration must not restart sync')
  await localTab.close()
  fs.mkdirSync(path.resolve(__dirname, '../build/previews'), { recursive: true })
  await page.locator('.message.assistant').screenshot({ path: path.resolve(__dirname, '../build/previews/message-actions-desktop.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('.shell.dark').waitFor()
  await page.locator('.message.assistant').screenshot({ path: path.resolve(__dirname, '../build/previews/message-actions-dark.png') })
  await assertUsage(page, 1, 'usage-dark')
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
  const images = await page.locator('img').evaluateAll(nodes => nodes.map(node => ({ src: node.src, loaded: node.complete && node.naturalWidth > 0 })))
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
  await other.getByRole('switch', { name: '自动同步', exact: true }).click()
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
  await other.locator('.dialog-confirm').click()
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
  fixture.messages[1].blocks[0].text = 'Hosted reply\n\n```js\nconst native = true\n```\n\n[Documentation](https://docs.test/reference)\n\n```mermaid\ngraph LR\n  A[Input] --> B[Output]\n```'
  fixture.messages[1].usage = { input_tokens: 872, cache_read_input_tokens: 128, cache_creation_input_tokens: 0, output_tokens: 100 }
  await nativeContext.addInitScript(fixture => {
    window.nativeCopyDone = 0
    window.chatDesktop = {
      deviceId: 'utools-browser-test', deviceName: 'uTools test',
      request: async () => { throw new Error('Unexpected WebDAV request') },
      files: { prepare: async () => { throw new Error('Unexpected upload') }, release() {}, read() {}, open() {}, reconcile() {} },
      legacy: () => ({ sessions: [fixture], settings: {} }), on: () => () => {}, openExternal(url) { window.nativeOpenedUrl = url },
      copyText: async text => { await window.__desktopCopy(text); window.nativeCopyDone++ },
    }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('uTools must use native clipboard') } } })
  }, fixture)
  const nativePage = await nativeContext.newPage()
  nativePage.on('pageerror', error => { errors.push(error.message); process.stderr.write(`${error.stack}\n`) })
  await nativePage.goto(appUrl)
  await nativePage.locator('.session-title').click()
  await nativePage.locator('.markdown .mermaid svg').waitFor()
  await nativePage.locator('.mermaid g.node').first().hover()
  await nativePage.locator('.markdown a').click()
  assert.equal(await nativePage.evaluate(() => window.nativeOpenedUrl), 'https://docs.test/reference')
  assert.ok(await nativePage.locator('.session-list').evaluate(node => getComputedStyle(node).overflowY === 'auto' && node.scrollHeight <= node.clientHeight))
  await assertTextSelection(nativePage, nativePage.locator('.message.user .user-text'), fixture.messages[0].content)
  await assertTextSelection(nativePage, nativePage.locator('.message.assistant .markdown'), 'Hosted reply')
  await assertTextSelection(nativePage, nativePage.locator('.markdown pre code'), 'const native = true')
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
  await nativePage.locator('.feedback-mask:visible').click({ position: { x: 4, y: 4 } })
  await nativePage.getByText('重命名', { exact: true }).waitFor({ state: 'hidden' })
  await nativePage.locator('.session-menu').first().click()
  await nativePage.getByText('重命名', { exact: true }).click()
  await nativePage.getByRole('textbox', { name: '聊天标题', exact: true }).fill('Renamed session')
  await nativePage.locator('.dialog-confirm').click()
  await nativePage.locator('.session-title').filter({ hasText: 'Renamed session' }).waitFor()
  await nativePage.screenshot({ path: path.resolve(__dirname, '../build/previews/session-list-overflow.png') })
  // 官网式侧栏：按需搜索、桌面收起/恢复、窄屏抽屉。
  assert.equal(await nativePage.locator('.session-search').count(), 0)
  await nativePage.getByRole('button', { name: '搜索会话', exact: true }).click()
  await nativePage.locator('.session-search').fill('会话 12：')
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
  const activeBeforeBatch = await nativePage.locator('.topbar>span').innerText()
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
  assert.equal(await nativePage.locator('.topbar>span').innerText(), activeBeforeBatch, 'Selecting rows must not navigate')
  await nativePage.locator('.batch-delete').click()
  await nativePage.getByText('删除 2 个会话？', { exact: true }).waitFor()
  await nativePage.locator('.dialog-cancel').click()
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
  await nativePage.locator('.dialog-confirm').click()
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
  assert.ok(!apiRequests.some(url => /\/(asr|tts)$/.test(url)), 'Speech endpoints must never be called')
  assert.ok(apiRequests.every(url => url.startsWith('https://api.deepseek.com/')))
})

test('PWA: Chromium installability and offline reopening from a subdirectory', { timeout: 35000 }, async t => {
  const prefix = '/preview/'
  assert.equal(Boolean(process.env.PWA_TEST_PFX), Boolean(process.env.PWA_TEST_CERT_PIN), 'HTTPS testing needs a local PFX and its public-key pin')
  const tls = process.env.PWA_TEST_PFX ? { pfx: fs.readFileSync(process.env.PWA_TEST_PFX) } : undefined
  let offline = false
  const base = await listen(t, (request, response) => {
    if (offline) { request.socket.destroy(); return }
    const { pathname } = new URL(request.url, 'http://local')
    if (pathname === `${prefix}dav/index.json`) {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      response.end('{"data":"private test response"}')
    } else if (pathname.startsWith(prefix)) serveApp('/' + pathname.slice(prefix.length), response)
    else { response.writeHead(404); response.end() }
  }, tls)
  const appUrl = new URL(prefix, base.replace('127.0.0.1', 'localhost')).href
  let context
  t.after(async () => { await context?.close() })
  const args = tls ? [`--ignore-certificate-errors-spki-list=${process.env.PWA_TEST_CERT_PIN}`] : []
  context = await chromium.launchPersistentContext(temp(t), { executablePath: browserExecutable(), headless: true, chromiumSandbox: true, args })
  const page = await context.newPage()
  await page.addInitScript(body => {
    const original = window.fetch
    window.fetch = async (url, options) => String(url).startsWith('https://api.deepseek.com/')
      ? new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      : original(url, options)
  }, events('Offline history fixture', 'deepseek-flash', {}, 'end_turn'))
  await page.goto(appUrl)
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  const cdp = await context.newCDPSession(page)
  const manifest = await cdp.send('Page.getAppManifest')
  assert.deepEqual(manifest.errors, [])
  assert.equal(manifest.manifest.startUrl, appUrl)
  assert.equal(manifest.manifest.scope, appUrl)
  assert.match(manifest.manifest.display, /^k?standalone$/i)
  const installability = await cdp.send('Page.getInstallabilityErrors')
  assert.deepEqual(installability.installabilityErrors, [])

  await page.getByText('配置 DeepSeek API Key', { exact: true }).click()
  await page.locator('#api-key').fill('pwa-test-only')
  await page.getByText('保存密钥', { exact: true }).click()
  await page.getByText('密钥已保存到此设备', { exact: true }).waitFor()
  await page.getByText('关闭', { exact: true }).click()
  await page.locator('.prompt').fill('Offline practice')
  await page.locator('.prompt').press('Enter')
  await page.getByText('Offline history fixture', { exact: true }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.send-button').textContent.includes('停止'))
  const dav = await page.evaluate(async () => {
    const url = new URL('dav/index.json', location.href)
    const response = await fetch(url, { headers: { Authorization: 'Basic Zml4dHVyZQ==' } })
    return { data: (await response.json()).data, cached: Boolean(await caches.match(url.href)) }
  })
  assert.deepEqual(dav, { data: 'private test response', cached: false })
  assert.equal(await page.evaluate(async () => (await caches.match(location.href))?.status), 200, 'The app entry must stay cached until offline reopening')
  offline = true
  const reopened = await context.newPage()
  const navigation = await reopened.goto(appUrl)
  assert.ok(navigation.fromServiceWorker())
  await reopened.locator('.session-title').first().click()
  await reopened.getByText('Offline history fixture', { exact: true }).waitFor()
  const notCached = await reopened.evaluate(() => fetch('dav/index.json').then(() => false, () => true))
  assert.equal(notCached, true, 'Offline WebDAV must fail instead of returning a stale response')
})
