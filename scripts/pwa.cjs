const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

module.exports = function addPwa(output) {
  const source = path.resolve(__dirname, '../pwa')
  for (const file of ['manifest.webmanifest', 'register.js', 'pwa-icons']) {
    fs.cpSync(path.join(source, file), path.join(output, file), { recursive: true })
  }

  const index = path.join(output, 'index.html')
  const installTags = [
    '<link rel="manifest" href="./manifest.webmanifest">',
    '<meta name="theme-color" content="#ffffff">',
    '<link rel="apple-touch-icon" href="./pwa-icons/apple-touch-icon.png">',
    '<script type="module" src="./register.js"></script>',
  ].join('\n  ')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('</head>', `  ${installTags}\n</head>`))

  const files = ['index.html', 'favicon.svg', 'manifest.webmanifest', 'register.js']
  for (const folder of ['assets', 'static', 'pwa-icons']) {
    for (const file of fs.readdirSync(path.join(output, folder), { recursive: true, withFileTypes: true })) {
      if (file.isFile()) files.push(path.relative(output, path.join(file.parentPath, file.name)).split(path.sep).join('/'))
    }
  }
  const worker = fs.readFileSync(path.join(source, 'service-worker.js'), 'utf8')
  const hash = createHash('sha256').update(worker)
  for (const file of files.sort()) {
    hash.update(file).update('\0').update(fs.readFileSync(path.join(output, file))).update('\0')
  }
  // Cache the canonical start URL to avoid static hosts redirecting index.html.
  const precache = files.map(file => file === 'index.html' ? './' : `./${file}`)
  fs.writeFileSync(path.join(output, 'service-worker.js'),
    `const CACHE_VERSION = ${JSON.stringify(hash.digest('hex'))}\nconst PRECACHE = ${JSON.stringify(precache)}\n${worker}`,
  )
}
