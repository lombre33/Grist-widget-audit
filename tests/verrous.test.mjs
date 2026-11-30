/**
 * Les fichiers de verrouillage que reconnaît l'audit : `npm-shrinkwrap.json` (que npm lit avant `package-lock.json`), `bun.lock` et `bun.lockb` comme `package-lock.json`,
 * `yarn.lock` et `pnpm-lock.yaml`. Un dépôt qui en versionne un n'est pas « sans verrouillage » (E-DEP-04), et le verrou au format de npm se lit hors ligne comme l'autre.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { auditer, page } from './aide-surface.mjs';

const base = { 'index.html': page('<script src="app.js"></script>'), 'app.js': 'const a = 1;\n' };
const paquet = JSON.stringify({ name: 'w', version: '1.0.0', dependencies: { leftpad: '1.3.0' } }, null, 2);
const REGISTRE = 'https://registry.npmjs.org';
const verrouNpm = JSON.stringify({
  name: 'w', lockfileVersion: 3,
  packages: { '': { name: 'w' }, 'node_modules/esbuild': { version: '1.0.0', resolved: `${REGISTRE}/esbuild/-/esbuild-1.0.0.tgz`, integrity: 'sha512-AAAA', hasInstallScript: true } },
}, null, 2);
const regles = (a, ...ids) => ids.flatMap((r) => a.de(r)).map((c) => c.regle);

test('E-DEP-04 : un verrou de npm, de Yarn, de pnpm ou de Bun versionné lève « sans verrouillage » ; sans verrou, il reste majeur', async () => {
  for (const nom of ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']) {
    const a = await auditer({ ...base, 'package.json': paquet, [nom]: nom.endsWith('.json') ? verrouNpm : '# verrou\n' });
    assert.deepEqual(regles(a, 'E-DEP-04'), [], nom);
  }
  const sans = await auditer({ ...base, 'package.json': paquet });
  assert.deepEqual(regles(sans, 'E-DEP-04'), ['E-DEP-04']);
  assert.equal(sans.de('E-DEP-04')[0].severite, 'majeur');
});

test("E-INSTALL-02 : npm-shrinkwrap.json se lit comme package-lock.json, et le constat nomme le fichier lu", async () => {
  for (const nom of ['package-lock.json', 'npm-shrinkwrap.json']) {
    const a = await auditer({ ...base, 'package.json': paquet, [nom]: verrouNpm });
    const [c] = a.de('E-INSTALL-02');
    assert.ok(c, nom);
    assert.equal(c.fichier, nom);
  }
});
