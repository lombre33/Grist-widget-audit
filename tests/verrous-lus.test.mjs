/**
 * Les verrous de Yarn, pnpm et Bun sont lus comme celui de npm : ce que le fichier écrit (adresse, empreinte) dit E-VERROU-01 et E-VERROU-02, et les paquets verrouillés
 * dont le nom et la version sont exacts sont demandés à OSV.dev. Une entrée qui n'est pas sûrement un paquet du registre (alias, dossier, espace de travail) n'est pas lue.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lireUnVerrou } from '../src/moteur/verrous-lus.js';
import { construireContexte } from '../src/contexte/inventaire.js';
import { bilanDependances } from '../src/regles/e-bilan.js';
import { analyserPaquetNpm } from '../src/regles/e-dependances.js';
import { cleDe } from '../src/regles/e-osv.js';
import { auditer, page } from './aide-surface.mjs';

const lire = (chemin, contenu) => lireUnVerrou({ fichiers: [{ chemin, contenu }] });
const noms = (v) => v.paquets.map((p) => `${p.nom}@${p.version}`);

const YARN1 = `# yarn lockfile v1


"@babel/core@^7.0.0", "@babel/core@^7.1.0":
  version "7.1.2"
  resolved "https://registry.yarnpkg.com/@babel/core/-/core-7.1.2.tgz#abc"
  integrity sha512-AAA
  dependencies:
    integrity "^1.0.0"

lodash@^4.0.0:
  version "4.17.21"
  resolved "http://registry.yarnpkg.com/lodash/-/lodash-4.17.21.tgz#x"

"alias@npm:real@^1.0.0":
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/real/-/real-1.0.0.tgz#x"
  integrity sha512-B

foo@github:user/foo:
  version "1.0.0"
  resolved "https://codeload.github.com/user/foo/tar.gz/abc"
`;

const BERRY = `__metadata:
  version: 6
  cacheKey: 8

"lodash@npm:^4.17.21":
  version: 4.17.21
  resolution: "lodash@npm:4.17.21"
  checksum: abc
  languageName: node
  linkType: hard

"a@npm:b@^1.0.0":
  version: 1.0.0
  resolution: "b@npm:1.0.0"
  checksum: zzz

"x@https://github.com/u/x.git#commit=abc":
  version: 0.1.0
  resolution: "x@https://github.com/u/x.git#commit=abc"
  checksum: q

"w@workspace:.":
  version: 0.0.0-use.local
  resolution: "w@workspace:."
`;

const PNPM9 = `lockfileVersion: '9.0'

importers:
  .:
    dependencies:
      lodash:
        specifier: ^4
        version: 4.17.21

packages:

  lodash@4.17.21:
    resolution: {integrity: sha512-AAA}

  '@scope/pkg@1.2.3':
    resolution: {integrity: sha512-BBB, tarball: http://x.example/p.tgz}

  gitpkg@1.0.0:
    resolution: {commit: abc, repo: https://github.com/u/g.git, type: git}

  local@1.0.0:
    resolution: {directory: ../local, type: directory}

snapshots:
  autre@1.0.0: {}
`;

const PNPM5 = `lockfileVersion: 5.4

packages:

  /lodash/4.17.21:
    resolution: {integrity: sha512-AAA}
    dev: false

  /@scope/pkg/1.2.3_react@18.0.0:
    resolution: {integrity: sha512-BBB}
`;

const BUN = `{
  "lockfileVersion": 1,
  // un commentaire
  "workspaces": { "": { "name": "w", }, },
  "packages": {
    "lodash": ["lodash@4.17.21", "", {}, "sha512-AAA"],
    "left-pad": ["left-pad@1.3.0", "https://npm.example/", {}, "sha512-BBB"],
    "gitp": ["gitp@github:u/gitp#abc", {}, "u-gitp-abc"],
    "w": ["w@workspace:."],
    "nosri": ["nosri@1.0.0", "", {}],
  },
}`;

test('yarn.lock classique : nom, version, adresse, empreinte et ligne ; un alias n\'est pas lu ; une dépendance qui se nomme integrity n\'est pas l\'empreinte', () => {
  const v = lire('yarn.lock', YARN1);
  assert.equal(v.format, 'yarn');
  assert.deepEqual(noms(v), ['@babel/core@7.1.2', 'lodash@4.17.21', 'foo@1.0.0']);
  assert.deepEqual(v.paquets.map((p) => p.ligne), [4, 11, 20]);
  assert.equal(v.paquets[0].integrity, 'sha512-AAA');
  assert.equal(v.paquets[1].integrity, undefined);
  assert.match(v.paquets[1].resolved, /^http:\/\/registry\.yarnpkg\.com/);
});

test('yarn.lock Berry : le registre n\'a pas d\'adresse, un alias, un espace de travail ne sont pas lus, une adresse git est dite', () => {
  const v = lire('yarn.lock', BERRY);
  assert.deepEqual(noms(v), ['lodash@4.17.21', 'x@0.1.0']);
  assert.equal(v.paquets[0].resolved, undefined);
  assert.equal(v.paquets[0].integrity, 'abc');
  assert.equal(v.paquets[1].resolved, 'https://github.com/u/x.git#commit=abc');
});

test('pnpm-lock.yaml : la section packages seule, version 9 (nom@version) et version 5 (/nom/version_pairs), un dossier local n\'est pas lu', () => {
  const v9 = lire('pnpm-lock.yaml', PNPM9);
  assert.deepEqual(noms(v9), ['lodash@4.17.21', '@scope/pkg@1.2.3', 'gitpkg@1.0.0']);
  assert.equal(v9.paquets[1].resolved, 'http://x.example/p.tgz');
  assert.equal(v9.paquets[2].resolved, 'https://github.com/u/g.git');
  assert.deepEqual(noms(lire('pnpm-lock.yaml', PNPM5)), ['lodash@4.17.21', '@scope/pkg@1.2.3']);
});

test('bun.lock : le JSON avec virgules finales et commentaires, un espace de travail n\'est pas lu, un dépôt git est dit, bun.lockb n\'est pas lu', () => {
  const v = lire('bun.lock', BUN);
  assert.deepEqual(noms(v), ['lodash@4.17.21', 'left-pad@1.3.0', 'gitp@github:u/gitp#abc', 'nosri@1.0.0']);
  assert.equal(v.paquets[0].resolved, undefined);
  assert.equal(v.paquets[1].resolved, 'https://npm.example/');
  assert.equal(v.paquets[2].resolved, 'github:u/gitp#abc');
  assert.equal(lire('bun.lockb', 'binaire'), null);
});

test('un verrou illisible ou hostile ne lève pas et ne rend rien de faux', () => {
  assert.deepEqual(lire('bun.lock', '{ "packages": ').paquets, []);
  assert.deepEqual(lire('bun.lock', '{ "packages": { "a": ["a@", ""], "b": 3, "c": [7] } }').paquets, []);
  assert.deepEqual(lire('yarn.lock', 'n\'importe quoi\n  version "1"\n').paquets, []);
  assert.deepEqual(lire('pnpm-lock.yaml', 'packages:\n  : \n    resolution: {}\n').paquets, []);
  assert.equal(lire('package-lock.json', '{}'), null);
  const gros = `${'x@1.0.0:\n  version "1.0.0"\n'.repeat(5)}`;
  assert.equal(lire('yarn.lock', gros).paquets.length, 5);
});

const base = { 'index.html': page('<script src="app.js"></script>'), 'app.js': 'const a = 1;\n', 'package.json': JSON.stringify({ name: 'w', version: '1.0.0', dependencies: { lodash: '^4.0.0' } }) };
const dit = (a, ...regles) => regles.flatMap((r) => a.de(r)).map((c) => `${c.regle} ${c.severite}${c.bloquant ? ' bloquant' : ''}`);

test('E-VERROU-01 et E-VERROU-02 lisent yarn.lock : http majeur, hors registre mineur, sans empreinte mineur, à la ligne du paquet ; le registre en https avec empreinte ne dit rien', async () => {
  const a = await auditer({ ...base, 'yarn.lock': YARN1 });
  assert.deepEqual(dit(a, 'E-VERROU-01'), ['E-VERROU-01 majeur', 'E-VERROU-01 mineur']);
  const http = a.de('E-VERROU-01').find((c) => c.severite === 'majeur');
  assert.equal(http.fichier, 'yarn.lock');
  assert.equal(http.ligne, 11);
  assert.deepEqual(http.preuve.noms, ['lodash']);
  assert.deepEqual(dit(a, 'E-INSTALL-02'), [], 'hasInstallScript est le drapeau de package-lock.json seul');
  const propre = await auditer({ ...base, 'yarn.lock': 'lodash@^4.0.0:\n  version "4.17.21"\n  resolved "https://registry.yarnpkg.com/lodash/-/lodash-4.17.21.tgz#x"\n  integrity sha512-AAA\n' });
  assert.deepEqual(dit(propre, 'E-VERROU-01', 'E-VERROU-02'), []);
  const nu = await auditer({ ...base, 'yarn.lock': 'lodash@^4.0.0:\n  version "4.17.21"\n  resolved "https://registry.yarnpkg.com/lodash/-/lodash-4.17.21.tgz#x"\n' });
  assert.deepEqual(dit(nu, 'E-VERROU-02'), ['E-VERROU-02 mineur']);
  assert.match(nu.de('E-VERROU-02')[0].remediation, /yarn install/);
});

test('E-VERROU-01 lit pnpm-lock.yaml et bun.lock ; Berry, pnpm et Bun n\'écrivent pas l\'adresse du registre par défaut : l\'absence d\'adresse ou d\'empreinte n\'y est pas un défaut', async () => {
  const p = await auditer({ ...base, 'pnpm-lock.yaml': PNPM9 });
  assert.deepEqual(p.de('E-VERROU-01').map((c) => `${c.severite} ${c.preuve.noms.join()}`).sort(), ['majeur @scope/pkg', 'mineur gitpkg']);
  const b = await auditer({ ...base, 'bun.lock': BUN });
  assert.deepEqual(b.de('E-VERROU-01').map((c) => `${c.severite} ${c.preuve.noms.join()}`), ['mineur left-pad,gitp']);
  assert.deepEqual(dit(b, 'E-VERROU-02'), []);
  const berry = await auditer({ ...base, 'yarn.lock': BERRY });
  assert.deepEqual(berry.de('E-VERROU-01').map((c) => c.preuve.noms.join()), ['x']);
  assert.deepEqual(dit(berry, 'E-VERROU-02'), []);
  const lourd = await auditer({ ...base, 'bun.lock': BUN });
  assert.ok(lourd.de('E-VERROU-01').every((c) => c.bloquant === false));
});

test('le verrou npm lisible prime ; un verrou npm illisible n\'est pas remplacé par celui d\'un autre outil', async () => {
  const npm = JSON.stringify({ name: 'w', lockfileVersion: 3, packages: { '': { name: 'w' }, 'node_modules/lodash': { version: '4.17.21', resolved: 'https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz', integrity: 'sha512-AAA' } } });
  const a = await auditer({ ...base, 'package-lock.json': npm, 'yarn.lock': YARN1 });
  assert.deepEqual(dit(a, 'E-VERROU-01'), []);
  const casse = await auditer({ ...base, 'package-lock.json': '{ pas du json', 'yarn.lock': YARN1 });
  assert.deepEqual(dit(casse, 'E-VERROU-01'), []);
});

test('OSV est interrogé sur les paquets que yarn.lock, pnpm-lock.yaml ou bun.lock verrouillent au registre public ; un paquet malveillant est critique et bloquant, nommé dans son fichier et à sa ligne', async () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'gwaudit-osv-lus-'));
  try {
    fs.writeFileSync(path.join(dossier, 'index.html'), page('<main><h1>w</h1></main>'));
    fs.writeFileSync(path.join(dossier, 'package.json'), JSON.stringify({ name: 'w', version: '1.0.0', dependencies: { lodash: '^4.0.0', pirate: '1.0.0' } }));
    fs.writeFileSync(path.join(dossier, 'yarn.lock'), `# yarn lockfile v1

lodash@^4.0.0:
  version "4.17.21"
  resolved "https://registry.yarnpkg.com/lodash/-/lodash-4.17.21.tgz#x"
  integrity sha512-AAA

pirate@1.0.0:
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/pirate/-/pirate-1.0.0.tgz#x"
  integrity sha512-BBB

prive@1.0.0:
  version "1.0.0"
  resolved "https://npm.exemple.org/prive/-/prive-1.0.0.tgz#x"

depot@1.0.0:
  version "1.0.0"
  resolved "git+ssh://git@github.com/u/depot.git#abc"
`);
    const ctx = construireContexte(dossier);
    const demandes = [];
    const osv = async (paires) => {
      demandes.push(paires.map((p) => cleDe(p.nom, p.version)));
      return { erreur: null, lus: new Map([[cleDe('pirate', '1.0.0'), [{ id: 'MAL-2025-1', resume: 'Malicious code in pirate', gravite: 'inconnue', malveillant: true }]]]) };
    };
    const r = await bilanDependances(ctx, [], { reseau: true }, async () => new Map(), osv);
    assert.deepEqual(demandes, [['lodash@4.17.21', 'pirate@1.0.0']], 'ni le registre privé ni le dépôt git');
    const mal = r.find((c) => c.regle === 'E-VULN-04');
    assert.equal(mal.severite, 'critique');
    assert.equal(mal.bloquant, true);
    assert.equal(mal.fichier, 'yarn.lock');
    assert.match(mal.constat, /verrouillé dans yarn\.lock/);
    assert.match(r[0].constat, /OSV\.dev interrogé sur 0 bibliothèque chargée de loin et 2 paquets verrouillés : 0 avis, 1 paquet malveillant/);
    assert.equal(r.find((c) => c.regle === 'E-DEP-07').preuve.dependances.find((d) => d.nom === 'lodash').version, '4.17.21');
  } finally { fs.rmSync(dossier, { recursive: true, force: true }); }
});

test("npm audit ne lit pas yarn.lock, pnpm-lock.yaml ni bun.lock : E-VULN-00 le dit, avec le fichier et ce qui le lirait, et l'axe E reste une mesure partielle", async () => {
  for (const [nom, contenu] of [['yarn.lock', YARN1], ['pnpm-lock.yaml', PNPM9], ['bun.lock', BUN]]) {
    const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'gwaudit-audit-autre-'));
    try {
      fs.writeFileSync(path.join(dossier, 'index.html'), page('<main><h1>w</h1></main>'));
      fs.writeFileSync(path.join(dossier, 'package.json'), base['package.json']);
      fs.writeFileSync(path.join(dossier, nom), contenu);
      const [c] = (await analyserPaquetNpm(construireContexte(dossier), { reseau: true })).filter((x) => x.regle === 'E-VULN-00');
      assert.ok(c, nom);
      assert.match(c.constat, new RegExp(`ne lit que package-lock\\.json et npm-shrinkwrap\\.json, pas ${nom.replace('.', '\\.')}`));
      assert.match(c.remediation, /package-lock\.json/);
      assert.equal(c.mesurePartielle, true);
    } finally { fs.rmSync(dossier, { recursive: true, force: true }); }
  }
});
