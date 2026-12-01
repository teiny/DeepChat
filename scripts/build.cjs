const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const root = path.resolve(__dirname, '..')
const target = process.argv[2] || 'all'
if (!['all', 'web', 'utools', 'android'].includes(target)) throw new Error('Unknown distribution')
const build = (platform, output) => {
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js'), 'build', '-p', platform], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production', UNI_INPUT_DIR: path.join(root, 'src'), UNI_OUTPUT_DIR: path.join(root, output) },
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
if (target === 'all' || target === 'web') build('h5', 'build/web')
if (target === 'all' || target === 'utools') {
  if (target === 'all') {
    const destination = path.resolve(root, 'dist')
    if (path.dirname(destination) !== root) throw new Error('Invalid build output path')
    fs.rmSync(destination, { recursive: true, force: true })
    fs.cpSync(path.join(root, 'build/web'), destination, { recursive: true })
  }
  else build('h5', 'dist')
  fs.cpSync(path.join(root, 'utools'), path.join(root, 'dist/utools'), { recursive: true })
  fs.copyFileSync(path.join(root, 'utools/plugin.json'), path.join(root, 'dist/plugin.json'))
  fs.copyFileSync(path.join(root, 'utools/deepchat.png'), path.join(root, 'dist/deepchat.png'))
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(root, 'dist/LICENSE'))
}
if (target === 'all' || target === 'android') build('app', 'build/android')
for (const [distribution, output] of [['web', 'build/web'], ['utools', 'dist'], ['android', 'build/android']]) {
  if (target === 'all' || target === distribution) {
    fs.copyFileSync(path.join(root, 'README.zh-CN.md'), path.join(root, output, 'README.zh-CN.md'))
    fs.copyFileSync(path.join(root, 'README.md'), path.join(root, output, 'README.md'))
    fs.copyFileSync(path.join(root, 'LICENSE'), path.join(root, output, 'LICENSE'))
  }
}
