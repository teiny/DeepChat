const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('esbuild')
const { temp } = require('./helpers.cjs')

exports.bundle = async (t, entry, platform = 'H5') => {
  const output = path.join(temp(t), 'bundle.cjs')
  await esbuild.build({
    entryPoints: [path.resolve(__dirname, entry)], outfile: output, bundle: true, platform: 'node', format: 'cjs',
    define: { __API_ORIGIN__: JSON.stringify('https://api.test.invalid') },
    plugins: [{ name: 'uni-conditionals', setup(build) {
      build.onLoad({ filter: /\.ts$/ }, async ({ path: filename }) => {
        const input = fs.readFileSync(filename, 'utf8').split('\n')
        const stack = [true], lines = []
        for (const line of input) {
          const condition = line.match(/^\s*\/\/\s*#(ifdef|ifndef)\s+(\S+)/)
          if (condition) stack.push(stack.at(-1) && (condition[1] === 'ifdef' ? condition[2] === platform : condition[2] !== platform))
          else if (/^\s*\/\/\s*#endif/.test(line)) stack.pop()
          else if (stack.at(-1)) lines.push(line)
        }
        return { contents: lines.join('\n'), loader: 'ts' }
      })
    } }],
  })
  return require(output)
}
