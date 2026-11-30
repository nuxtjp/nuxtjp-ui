import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { verifyAuditReport } from '@nuxtjp/dependency-security'

// Exercise every shipped backport in the independent security consumer,
// including the Git integration fixture optional in current Nuxt devtools.
// This does not add Git to the distributed UI runtime dependencies.
const [input, name, helperInput] = process.argv.slice(2)
assert.ok(input && /^@nuxtjp\/[a-z-]+$/.test(name ?? ''))
const project = mkdtempSync(join(tmpdir(), 'nuxtjp-security-consumer-'))
const pm = ['npm', 'exec', '--yes', '--ignore-scripts', '--package=pnpm@10.29.3', '--', 'pnpm']
const run = args => {
 const result = spawnSync(args[0], args.slice(1), { cwd: project, encoding: 'utf8',
  timeout: 600000, env: { ...process.env, CI: 'true', NUXT_TELEMETRY_DISABLED: '1' } })
 process.stdout.write(result.stdout ?? '')
 process.stderr.write(result.stderr ?? '')
 assert.equal(result.status, 0, args.join(' '))
}
const helper = helperInput ? { '@nuxtjp/dependency-security': `file:${resolve(helperInput)}` } : {}
writeFileSync(join(project, 'package.json'), JSON.stringify({
 private: true,
 type: 'module',
 packageManager: 'pnpm@10.29.3',
 pnpm: {
  overrides: {
   ...helper,
   // Archiver 8.0.0 still selects readdir-glob 3.x, which resolves affected minimatch.
   'archiver@8.0.0>readdir-glob': '4.0.0'
  }
 },
 dependencies: {
  ...helper, [name]: `file:${resolve(input)}`, 'simple-git': '4.0.2',
  nuxt: '4.6.4', vue: '3.5.44', '@nuxt/ui': '4.12.0', '@nuxt/icon': '2.5.1',
  typescript: '5.9.3', 'vue-tsc': '3.2.8'
 }
}, null, 2))
run([...pm, 'install', '--no-frozen-lockfile', '--ignore-scripts'])
run(['node', `node_modules/${name}/security/apply.mjs`, '--project-root', '.', '--apply'])
run([...pm, 'install', '--no-frozen-lockfile', '--ignore-scripts'])
run([...pm, 'install', '--frozen-lockfile', '--ignore-scripts'])
run(['node', `node_modules/${name}/security/dependency-security.check.cjs`])

// Retain known backport advisories; reject every other advisory and severity.
const policy = JSON.parse(readFileSync(new URL(import.meta.resolve('@nuxtjp/dependency-security/policy'))))
const audited = spawnSync(pm[0], [...pm.slice(1), 'audit', '--json'], {
 cwd: project, encoding: 'utf8', timeout: 600000, env: process.env
})
assert.ok(audited.status === 0 || audited.status === 1, 'Dependency audit execution failed')
const report = JSON.parse(audited.stdout)
writeFileSync(join(project, 'dependency-audit.json'), JSON.stringify(report, null, 2))
verifyAuditReport(project, report)
console.log(JSON.stringify({ versionOnlyAudit: report.metadata.vulnerabilities,
 backportsVerifiedByRegressions: policy.backportedAdvisories, report: 'dependency-audit.json' }))

// Exercise the archiver call path affected by the scoped dependency override.
const consumerRequire = createRequire(join(project, 'package.json'))
const nuxtRequire = createRequire(consumerRequire.resolve('nuxt/package.json'))
const serverRequire = createRequire(nuxtRequire.resolve('@nuxt/nitro-server/package.json'))
const nitroRequire = createRequire(serverRequire.resolve('nitropack/package.json'))
const { ZipArchive } = await import(pathToFileURL(nitroRequire.resolve('archiver')).href)
const archiveInput = mkdtempSync(join(project, 'archive-input-'))
writeFileSync(join(archiveInput, 'include.txt'), 'include')
writeFileSync(join(archiveInput, 'exclude.md'), 'exclude')
const archive = new ZipArchive()
const entries: string[] = []
archive.on('entry', (entry: { name: string }) => entries.push(entry.name))
const archiveFinished = once(archive, 'end')
archive.resume()
archive.glob('*.txt', { cwd: archiveInput })
await Promise.all([archive.finalize(), archiveFinished])
assert.deepEqual(entries, ['include.txt'])

// A successful advisory scan alone is insufficient: exercise an actual application with devtools.
if (name === '@nuxtjp/localized-site') {
 cpSync(new URL('../../examples/content', import.meta.url), join(project, 'content'), { recursive: true })
}
const modules = name === '@nuxtjp/localized-site' ? [[name, { contentRoot: './content' }]] : [name]
writeFileSync(join(project, 'nuxt.config.ts'), `export default defineNuxtConfig(${JSON.stringify({ modules, devtools: { enabled: true }, compatibilityDate: '2025-07-15' })})\n`)
writeFileSync(join(project, 'app.vue'), '<template><main>Distribution consumer verification</main></template>\n')
writeFileSync(join(project, 'tsconfig.json'), '{"extends":"./.nuxt/tsconfig.json"}\n')
run([...pm, 'exec', 'nuxt', 'build'])
run([...pm, 'exec', 'nuxt', 'typecheck'])
