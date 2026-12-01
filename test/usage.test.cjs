const test = require('node:test')
const assert = require('node:assert/strict')
const { bundle } = require('./bundle.cjs')
const { session } = require('./helpers.cjs')

test('usage: stream snapshots replace → continuations accumulate → context uses latest request', async t => {
  const app = await bundle(t, 'usage-entry.ts')
  const first = { input_tokens: 872, cache_read_input_tokens: 128, cache_creation_input_tokens: 0, output_tokens: 100 }
  let reply = { ...session().messages[1], usage: first }
  reply = app.beginUsageRequest(reply)
  assert.equal(app.summarizeUsage(reply).total, 1100)
  assert.equal(app.summarizeUsage(reply).context, null) // 新请求尚未返回数据。
  const indexes = new Map()
  const second = { input_tokens: 1800, cache_read_input_tokens: 200, cache_creation_input_tokens: 0, output_tokens: 200 }
  reply = app.applyEvent(reply, { type: 'message_start', message: { usage: { ...second, output_tokens: 0 } } }, 1, indexes)
  const delta = { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: second }
  reply = app.applyEvent(reply, delta, 2, indexes)
  reply = app.applyEvent(reply, delta, 3, indexes)
  const summary = app.summarizeUsage(reply)
  assert.equal(summary.input, 3000)
  assert.equal(summary.cacheHit, 328)
  assert.equal(summary.cacheMiss, 2672)
  assert.equal(summary.output, 300)
  assert.equal(summary.total, 3300)
  assert.equal(summary.requests, 2)
  assert.deepEqual(summary.context, { tokens: 2200, window: 1048576, percent: 2200 / 1048576 * 100 })
  // 重启后继续第三次请求；没有返回新用量时仍保留此前累计值。
  reply = app.beginUsageRequest(JSON.parse(JSON.stringify(reply)))
  assert.equal(app.summarizeUsage(reply).total, 3300)
  const third = { ...second, input_tokens: 2800, output_tokens: 50 }
  reply = app.applyEvent(reply, { ...delta, usage: third }, 4, new Map())
  assert.equal(app.summarizeUsage(reply).total, 6350)
  assert.equal(app.summarizeUsage(reply).requests, 3)
  assert.equal(app.summarizeUsage(reply).context.tokens, 3050)
  assert.deepEqual(first, { input_tokens: 872, cache_read_input_tokens: 128, cache_creation_input_tokens: 0, output_tokens: 100 })
})

test('usage: missing legacy data stays unknown; zero usage and unknown model retain honest values', async t => {
  const app = await bundle(t, 'usage-entry.ts')
  const reply = session().messages[1]
  assert.equal(app.summarizeUsage(reply), null)
  assert.equal(app.beginUsageRequest(reply), reply)
  const usage = { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 }
  assert.equal(app.summarizeUsage({ ...reply, usage }).context.percent, 0)
  assert.equal(app.summarizeUsage({ ...reply, model: null, usage }).context, null)
  const original = { ...reply, usage: { ...usage, output_tokens: 10 } }
  assert.equal(app.summarizeUsage(original).total, 10)
  assert.equal(app.summarizeUsage({ ...reply, usage }).total, 0) // 新回答版本不继承旧统计。
})
