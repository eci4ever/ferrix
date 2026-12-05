const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')

// Resolve the matcher through the consumer that uses the override.
const common = createRequire(require.resolve('@ts-morph/common'))
const { minimatch } = common('minimatch')

test('untrusted matcher options cannot poison later default case-sensitive matches', () => {
  const pattern = 'ferrix-security-cache/*.ts'
  const file = 'FERRIX-SECURITY-CACHE/example.ts'
  minimatch(file, pattern, JSON.parse('{"__proto__":{"nocase":true}}'))
  assert.equal(minimatch(file, pattern), false)
  assert.equal(minimatch('ferrix-security-cache/example.ts', pattern), true)
})

test('both tooling process runners preserve literal arguments without a shell', async () => {
  const args = ['a b', '"quoted"', 'trailing\\', '&echo injected', '$(echo injected)']
  const code = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))'
  const modern = await import('execa')
  assert.deepEqual(JSON.parse((await modern.execa(process.execPath, ['-e', code, ...args])).stdout), args)
  const dotenv = createRequire(require.resolve('@dotenvx/dotenvx'))
  const legacy = dotenv('execa')
  assert.deepEqual(JSON.parse((await legacy(process.execPath, ['-e', code, ...args])).stdout), args)
})
