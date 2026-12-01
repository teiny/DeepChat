const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('delivered manifest opens bundled HTML even when installed in developer mode', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../utools/plugin.json'), 'utf8')
  )
  // 开发者工具导入交付包同样属于开发模式，不能偷偷切换到不存在的开发服务器。
  assert.equal(manifest.development, undefined)
  assert.equal(manifest.main, 'index.html')
  assert.ok(!/^(https?:|\/\/)/.test(manifest.main))
})

test('live development uses a separate manifest rooted at the source directory', () => {
  const root = path.resolve(__dirname, '..')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'))
  assert.equal(manifest.development.main, 'http://localhost:8090')
  for (const key of ['preload', 'logo']) {
    assert.ok(fs.existsSync(path.join(root, manifest[key])))
  }
})
