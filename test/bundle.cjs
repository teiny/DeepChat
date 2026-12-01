const path = require('node:path')
const esbuild = require('esbuild')
const { temp } = require('./helpers.cjs')

exports.bundle = async (t, entry) => {
  const output = path.join(temp(t), 'bundle.cjs')
  await esbuild.build({
    entryPoints: [path.resolve(__dirname, entry)], outfile: output, bundle: true, platform: 'node', format: 'cjs',
    define: { __API_ORIGIN__: JSON.stringify('https://api.test.invalid') },
  })
  return require(output)
}
