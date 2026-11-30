import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applySecurityPatches } from '../project.mjs'
import { verifyAuditedAdvisories, verifyAuditReport } from '../advisories.mjs'
import { fileURLToPath } from 'node:url'
const source = fileURLToPath(new URL('../', import.meta.url))
function fixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'nuxtjp-patch-test-'))
  try { fn(root) } finally { rmSync(root, { recursive: true, force: true }) }
}
test('explicit application preserves unrelated settings and is idempotent', () => fixture(root => {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ private: true, pnpm: { overrides: { sample: '1.0.0' } } }))
  applySecurityPatches(root, source)
  const before = readFileSync(join(root, 'package.json'))
  applySecurityPatches(root, source)
  assert.deepEqual(readFileSync(join(root, 'package.json')), before)
  const data = JSON.parse(before)
  assert.deepEqual(data.pnpm.overrides, { sample: '1.0.0', ...JSON.parse(readFileSync(join(source, 'dependency-versions.json'))).overrides })
  assert.deepEqual(Object.keys(data.pnpm.patchedDependencies), ['braces@3.0.3'])
}))
test('conflicting configuration is rejected without changing the manifest', () => fixture(root => {
  const original = JSON.stringify({ pnpm: { patchedDependencies: { 'braces@3.0.3': 'custom.patch' } } })
  writeFileSync(join(root, 'package.json'), original)
  assert.throws(() => applySecurityPatches(root, source), /conflicts/)
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), original)
}))
test('symlink patch storage is rejected before writing outside the project', () => fixture(root => {
  writeFileSync(join(root, 'package.json'), '{}')
  mkdirSync(join(root, 'outside'))
  symlinkSync(join(root, 'outside'), join(root, '.nuxtjp-security'))
  assert.throws(() => applySecurityPatches(root, source), /real directory/)
}))

import { createRequire } from 'node:module'
const { installedDependencies } = createRequire(import.meta.url)('../resolved-dependency.cjs')
test('dependency regressions follow the active graph and ignore unused store copies', () => fixture(root => {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { braces: '3.0.3' } }))
  const active = join(root, 'node_modules', 'braces')
  const unused = join(root, 'node_modules', '.pnpm', 'unused', 'node_modules', 'braces')
  mkdirSync(active, { recursive: true })
  mkdirSync(unused, { recursive: true })
  for (const folder of [active, unused]) {
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'braces', version: '3.0.3' }))
  }
  assert.deepEqual(installedDependencies(root, 'braces', '3.0.3'), [join(active, 'package.json')])
}))

test('conflicting version selectors reject before project or patch mutation', () => fixture(root => {
  const original = JSON.stringify({ pnpm: { overrides: { 'nuxt>simple-git@*': '4.0.1' } } })
  writeFileSync(join(root, 'package.json'), original)
  assert.throws(() => applySecurityPatches(root, source), /override conflicts/)
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), original)
}));

test('a declared workspace dependency stays inside the selected root', () => fixture(root => {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { sample: '1.0.0' } }))
  mkdirSync(join(root, 'packages', 'sample'), { recursive: true })
  mkdirSync(join(root, 'node_modules'))
  writeFileSync(join(root, 'packages', 'sample', 'package.json'), '{"name":"sample","version":"1.0.0"}')
  symlinkSync('../packages/sample', join(root, 'node_modules', 'sample'))
  assert.deepEqual(installedDependencies(root, 'sample', '1.0.0'), [join(root, 'packages', 'sample', 'package.json')])
}))

test('a linked dependency outside the selected project remains rejected', () => fixture(root => fixture(outside => {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { sample: '1.0.0' } }))
  mkdirSync(join(root, 'node_modules'))
  writeFileSync(join(outside, 'package.json'), '{"name":"sample","version":"1.0.0"}')
  symlinkSync(outside, join(root, 'node_modules', 'sample'))
  assert.throws(() => installedDependencies(root, 'sample', '1.0.0'), /outside the selected project/)
})))

test('optional absence is distinct from a malformed active dependency', () => fixture(root => {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ optionalDependencies: { 'simple-git': '4.0.2' } }))
  assert.deepEqual(installedDependencies(root, 'simple-git', undefined, { allowMissing: true }), [])
  assert.throws(() => installedDependencies(root, 'simple-git'), /not present/)
  const folder = join(root, 'node_modules/simple-git')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), '{invalid')
  assert.throws(() => installedDependencies(root, 'simple-git', undefined, { allowMissing: true }), /Malformed/)
}))

test('an absent optional target does not leave an unused generated patch binding', () => fixture(root => {
  writeFileSync(join(root, 'package.json'), '{}')
  applySecurityPatches(root, source)
  const f = join(root, 'package.json')
  const data = JSON.parse(readFileSync(f, 'utf8'))
  data.pnpm.patchedDependencies['simple-git@4.0.2'] = '.nuxtjp-security/simple-git-4.0.2.patch'
  writeFileSync(f, JSON.stringify(data))
  applySecurityPatches(root, source)
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).pnpm.patchedDependencies['simple-git@4.0.2'], undefined)
}))

test('node-forge patch follows the installed graph and refuses an unreviewed version', () => fixture(root => {
  const manifest = join(root, 'package.json')
  writeFileSync(manifest, JSON.stringify({ dependencies: { 'node-forge': '1.4.0' } }))
  const folder = join(root, 'node_modules', 'node-forge')
  mkdirSync(folder, { recursive: true })
  const dependency = join(folder, 'package.json')
  writeFileSync(dependency, JSON.stringify({ name: 'node-forge', version: '1.4.0' }))
  applySecurityPatches(root, source)
  assert.equal(JSON.parse(readFileSync(manifest)).pnpm.patchedDependencies['node-forge@1.4.0'], '.nuxtjp-security/node-forge-1.4.0.patch')
  for (const version of ['1.4.2', '1.4.4']) {
    writeFileSync(dependency, JSON.stringify({ name: 'node-forge', version }))
    applySecurityPatches(root, source)
    assert.equal(JSON.parse(readFileSync(manifest)).pnpm.patchedDependencies['node-forge@1.4.0'], undefined)
  }
  writeFileSync(manifest, JSON.stringify({}))
  applySecurityPatches(root, source)
  assert.equal(JSON.parse(readFileSync(manifest)).pnpm.patchedDependencies['node-forge@1.4.0'], undefined)
  writeFileSync(manifest, JSON.stringify({ dependencies: { 'node-forge': '1.4.1' } }))
  writeFileSync(dependency, JSON.stringify({ name: 'node-forge', version: '1.4.1' }))
  const before = readFileSync(manifest)
  assert.throws(() => applySecurityPatches(root, source), /version changed/)
  assert.deepEqual(readFileSync(manifest), before)
}))

test('deepmerge patch is selected only for its reviewed active version', () => fixture(root => {
  const manifest = join(root, 'package.json')
  writeFileSync(manifest, JSON.stringify({ dependencies: { deepmerge: '4.3.1' } }))
  const folder = join(root, 'node_modules', 'deepmerge')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'deepmerge', version: '4.3.1' }))
  applySecurityPatches(root, source)
  assert.equal(JSON.parse(readFileSync(manifest)).pnpm.patchedDependencies['deepmerge@4.3.1'], '.nuxtjp-security/deepmerge-4.3.1.patch')
  writeFileSync(manifest, '{}')
  applySecurityPatches(root, source)
  assert.equal(JSON.parse(readFileSync(manifest)).pnpm.patchedDependencies['deepmerge@4.3.1'], undefined)
}))

test('audit exceptions require a known identifier and an active tested target', () => fixture(root => {
  writeFileSync(join(root, 'package.json'), '{}')
  assert.throws(() => verifyAuditedAdvisories(root, ['GHSA-0000-0000-0000']), /Unremediated advisory/)
  assert.throws(() => verifyAuditedAdvisories(root, ['GHSA-gcqx-w48m-w2h4']), /no active regression target/)
  assert.throws(() => verifyAuditedAdvisories(root, []), /regressions failed/)
  const totals = { info: 0, low: 1, moderate: 0, high: 0, critical: 0 }
  assert.throws(() => verifyAuditReport(root, { advisories: {}, metadata: { vulnerabilities: totals } }), /Unaccounted low/)
  totals.low = 0
  totals.moderate = 1
  assert.throws(() => verifyAuditReport(root, { advisories: {}, metadata: { vulnerabilities: totals } }), /Unexpected moderate/)
  assert.throws(() => verifyAuditReport(root, {}), /Invalid audit report/)
}))

test('workspace YAML remains the sole owner configuration; no competing manifest policy is created', () => fixture(root => {
  const original = '{"private":true}'
  writeFileSync(join(root, 'package.json'), original)
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: ["."]\noverrides:\n  undici: 7.29.1\n')
  assert.throws(() => applySecurityPatches(root, source), error => error.code === 'UNSUPPORTED_WORKSPACE_CONFIGURATION')
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), original)
  assert.equal(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'), 'packages: ["."]\noverrides:\n  undici: 7.29.1\n')
}))
