import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { format, resolveConfig } from 'prettier'

const frontend = resolve(import.meta.dirname, '..')
const mirror = resolve(frontend, '../packages/flowline-core/src/generated')

async function fileTree(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const files = []
  for (const entry of entries) {
    const name = prefix + entry.name
    if (entry.isDirectory()) files.push(...(await fileTree(join(directory, entry.name), name + '/')))
    else if (entry.isFile()) files.push(name)
    else throw new Error('Unexpected type in contract tree: ' + name)
  }
  return files.sort()
}

async function synchronize(backend, write) {
  const module = await readFile(join(backend, 'go.mod'), 'utf8')
  if (!/^module github\.com\/ddj666\/flowline-showcase\/backend\s*$/m.test(module)) {
    throw new Error('Backend path does not contain the Flowline backend module')
  }
  const temporary = await mkdtemp(join(tmpdir(), 'flowline-contract-'))
  try {
    execFileSync('go', ['run', './cmd/flowline', 'contract-export', '--out', temporary], {
      cwd: backend,
      stdio: 'inherit',
      env: { ...process.env, GOWORK: 'off' },
    })
    const fixtures = join(backend, 'internal', 'integrationtest', 'testdata', 'contracts')
    const names = await fileTree(fixtures)
    if (!names.length || names.some((name) => !name.endsWith('.json'))) {
      throw new Error('Backend contract fixture directory must contain JSON scenarios')
    }
    const sources = new Map([
      ['contract.json', join(temporary, 'contract.json')],
      ['contract.generated.ts', join(temporary, 'contract.generated.ts')],
      ...names.map((name) => ['fixtures/' + name, join(fixtures, name)]),
    ])
    const configuration = await resolveConfig(join(frontend, '.prettierrc.json'))
    const expected = new Map()
    for (const [name, source] of sources) {
      const filepath = join(mirror, name)
      expected.set(name, await format(await readFile(source, 'utf8'), { ...configuration, filepath, endOfLine: 'lf' }))
    }

    const actual = new Set(await fileTree(mirror))
    const differences = []
    for (const [name, content] of expected) {
      const path = join(mirror, name)
      const present = actual.delete(name)
      if (present && (await readFile(path, 'utf8')).replaceAll('\r\n', '\n') === content) continue
      differences.push((present ? 'Outdated: ' : 'Missing: ') + name)
      if (write) {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, content)
      }
    }
    for (const name of actual) {
      differences.push('Extra: ' + name)
      if (write) await rm(join(mirror, name))
    }
    if (differences.length && !write) throw new Error(differences.join('\n'))
    process.stdout.write(write ? 'Contract mirror updated.\n' : 'Contract mirror matches backend.\n')
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

try {
  const { values } = parseArgs({
    options: { backend: { type: 'string' }, check: { type: 'boolean' }, write: { type: 'boolean' } },
  })
  if (!values.backend || Boolean(values.check) === Boolean(values.write)) {
    throw new Error('Usage: node scripts/sync-contract.mjs --backend <directory> (--check | --write)')
  }
  await synchronize(resolve(values.backend), values.write)
} catch (error) {
  process.stderr.write(String(error.message ?? error) + '\n')
  process.exitCode = 1
}
