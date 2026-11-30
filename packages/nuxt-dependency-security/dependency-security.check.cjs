const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRequire } = require('node:module');
const { generateKeyPairSync, sign, privateEncrypt, constants } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { reviewedNodeForgeVersions } = require('./version-policy.cjs');
const graphOptions = process.env.NUXTJP_SECURITY_PROJECTS
  ? { projects: JSON.parse(process.env.NUXTJP_SECURITY_PROJECTS) } : {};
function dependency(name, version) {
  const { installedDependencies } = require('./resolved-dependency.cjs');
  const matches = installedDependencies(process.cwd(), name, version, graphOptions);
  assert.equal(matches.length, 1, 'Expected one active locked dependency implementation');
  return createRequire(matches[0])(name);
}
const braces = dependency('braces', '3.0.3');
const forgeManifests = require('./resolved-dependency.cjs').installedDependencies(process.cwd(), 'node-forge', undefined, { ...graphOptions, allowMissing: true });
const deepmergeManifests = require('./resolved-dependency.cjs').installedDependencies(process.cwd(), 'deepmerge', '4.3.1', { ...graphOptions, allowMissing: true });
test('brace compilation, expansion and stringification retain ordinary behavior', () => {
  assert.equal(braces.compile('src/{a,b}.vue'), 'src/(a|b).vue');
  assert.deepEqual(braces.expand('src/{a,b}.vue'), ['src/a.vue', 'src/b.vue']);
  assert.equal(braces.stringify(braces.parse('src/{a,b}.vue')), 'src/{a,b}.vue');
  assert.equal(braces.compile('src/\\{a,b\\}.vue'), 'src/{a,b}.vue');
});
test('deep brace, parenthesis and caller AST inputs reject before stack exhaustion', () => {
  for (const pattern of ['{'.repeat(6000) + 'a,b' + '}'.repeat(6000), '('.repeat(6000) + 'x' + ')'.repeat(6000), '{'.repeat(6000) + 'x']) {
    for (const fn of [braces.compile, braces.expand, braces.stringify, braces.parse]) assert.throws(() => fn(pattern), SyntaxError);
  }
  let ast = { type: 'text', value: 'x' };
  for (let i = 0; i < 6000; i++) ast = { type: 'root', nodes: [ast] };
  for (const fn of [braces.compile, braces.expand, braces.stringify]) assert.throws(() => fn(ast), SyntaxError);
  const cyclic = { type: 'root', nodes: [] }; cyclic.nodes.push(cyclic);
  assert.throws(() => braces.compile(cyclic), SyntaxError);
});
test('RSA verifier accepts standard signatures and rejects extra or malformed DigestAlgorithm elements', context => {
  if (!forgeManifests.length) { context.skip('No active node-forge: RSA regression is not applicable'); return; }
  for (const manifest of forgeManifests) {
  assert.ok(reviewedNodeForgeVersions.includes(JSON.parse(fs.readFileSync(manifest, 'utf8')).version), 'Unreviewed node-forge version');
  const forge = createRequire(manifest)('node-forge');
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKey = forge.pki.publicKeyFromPem(keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const data = Buffer.from('never-issued security regression fixture');
  const md = forge.md.sha256.create(); md.update(data.toString('binary'));
  const digest = md.digest().getBytes();
  assert.equal(publicKey.verify(digest, sign('sha256', data, keys.privateKey).toString('binary')), true);
  const a = forge.asn1;
  const oid = () => a.create(a.Class.UNIVERSAL, a.Type.OID, false, a.oidToDer(forge.oids.sha256).getBytes());
  const nil = value => a.create(a.Class.UNIVERSAL, a.Type.NULL, false, value);
  for (const parameters of [[oid(), nil(''), oid()], [oid(), a.create(a.Class.UNIVERSAL, a.Type.SEQUENCE, true, [oid()])], [oid(), nil('x')]]) {
    const info = a.create(a.Class.UNIVERSAL, a.Type.SEQUENCE, true, [a.create(a.Class.UNIVERSAL, a.Type.SEQUENCE, true, parameters), a.create(a.Class.UNIVERSAL, a.Type.OCTETSTRING, false, digest)]);
    const encoded = Buffer.from(a.toDer(info).getBytes(), 'binary');
    const signature = privateEncrypt({ key: keys.privateKey, padding: constants.RSA_PKCS1_PADDING }, encoded).toString('binary');
    let accepted = false;
    try { accepted = publicKey.verify(digest, signature); } catch { /* Rejection is the expected result for a malformed signature. */ }
    assert.equal(accepted, false, 'Malformed algorithm must not verify');
  }
  }
});

test('active dependency graph uses every required upstream security version', () => {
  const policy = JSON.parse(fs.readFileSync(path.join(__dirname, 'dependency-versions.json'), 'utf8'));
  require('./version-policy.cjs').verifyInstalledPolicy(process.cwd(), policy, graphOptions);
});

test('deepmerge rejects prototype keys in both inputs and preserves ordinary merges', context => {
  if (!deepmergeManifests.length) { context.skip('No active deepmerge: prototype regression is not applicable'); return; }
  for (const manifest of deepmergeManifests) {
    for (const entry of ['dist/cjs.js', 'dist/umd.js']) {
      const merge = require(path.join(path.dirname(manifest), entry));
      const malicious = JSON.parse('{"session":{"__proto__":{"admin":true}},"__proto__":{"admin":true}}');
      for (const target of [{ session: null }, Object.create(null), JSON.parse('{"__proto__":{"admin":true}}')]) {
        const result = merge(target, malicious);
        assert.equal(result.admin, undefined);
        assert.equal(result.session?.admin, undefined);
        assert.equal(Object.getPrototypeOf(result), Object.prototype);
        assert.equal(Object.getPrototypeOf(result.session), Object.prototype);
      }
      const result = merge({ nested: { a: 1 }, list: [1] }, { nested: { b: 2 }, list: [2] });
      assert.deepEqual(result, { nested: { a: 1, b: 2 }, list: [1, 2] });
    }
  }
});

// Preserve the ESM entry point expected by current Nuxt devtools without downgrading Git protections.
test('fixed simple-git retains named and legacy ESM factory exports', async context => {
  const { pathToFileURL } = require('node:url');
  const { installedDependencies } = require('./resolved-dependency.cjs');
  const manifests = installedDependencies(process.cwd(), 'simple-git', '4.0.2', { ...graphOptions, allowMissing: true });
  if (!manifests.length) { context.skip('No active simple-git: compatibility check is not applicable'); return; }
  for (const manifest of manifests) {
    const module = await import(pathToFileURL(path.join(path.dirname(manifest), 'dist/index.mjs')).href);
    assert.equal(typeof module.simpleGit, 'function');
    assert.equal(module.default, module.simpleGit);
  }
});
