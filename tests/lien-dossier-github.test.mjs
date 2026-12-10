/**
 * Un lien GitHub vers un dossier (`…/tree/<branche>/<dossier>`) : le dépôt est cloné à la branche du lien, seul le dossier est audité.
 * Les dépôts de ces essais sont locaux (adresse `file://`) : aucun réseau. La validation de l'hôte (SSRF), elle, porte sur le lien entier
 * avant tout (tests/ssrf.test.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { lireLienDeDossier, nomsDeRefs, choisirBrancheEtChemin, clonerLeDossier, LienRefuse } from '../src/contexte/lien-dossier.js';
import { construireContexte } from '../src/contexte/inventaire.js';
import { analyserHistorique } from '../src/regles/c-historique.js';
import { analyserLicence } from '../src/regles/e-dependances.js';
import { tirer, URL64 } from './aide-secrets.mjs';

const BIN = path.join(import.meta.dirname, '../bin/gwaudit.js');
const git = (racine, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', '-C', racine, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function ecrire(racine, fichiers) {
  for (const [nom, contenu] of Object.entries(fichiers)) {
    if (contenu === null) { fs.rmSync(path.join(racine, nom), { force: true }); continue; }
    fs.mkdirSync(path.dirname(path.join(racine, nom)), { recursive: true });
    fs.writeFileSync(path.join(racine, nom), contenu);
  }
  git(racine, 'add', '-A');
  git(racine, 'commit', '-q', '-m', 'étape');
}

/** Un dépôt local jetable : `main` sans dossier de widget, `feature/x` avec `projects/w` (et `autre/`) ; rend son adresse `file://`. */
async function avecDepot(suite, { apres = () => {} } = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'gwaudit-lien-'));
  try {
    const depot = path.join(parent, 'depot');
    fs.mkdirSync(depot);
    git(depot, 'init', '-q', '-b', 'main');
    ecrire(depot, { 'README.md': '# recueil\n' });
    git(depot, 'checkout', '-q', '-b', 'feature/x');
    ecrire(depot, { 'projects/w/index.html': '<!doctype html><title>w</title>\n', 'projects/w/app.js': 'const a = 1;\n', 'autre/z.js': 'const z = 1;\n' });
    apres(depot, parent);
    return await suite({ url: pathToFileURL(depot).href, depot, parent });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
}

const clone = (parent) => fs.mkdtempSync(path.join(parent, 'clone-'));

test('le lien d\'un dossier est lu (requête, ancre, barre finale, %20) ; ce qui n\'en est pas un suit son cours ; un chemin qui remonte est refusé', () => {
  const lu = lireLienDeDossier('https://github.com/nic01asFr/Widgets-Grist/tree/main/projects/grist_forms');
  assert.deepEqual(lu, { depot: 'https://github.com/nic01asFr/Widgets-Grist', segments: ['main', 'projects', 'grist_forms'] });
  assert.deepEqual(lireLienDeDossier('https://github.com/o/r/tree/main/mon%20dossier/?tab=readme#x').segments, ['main', 'mon dossier']);
  assert.deepEqual(lireLienDeDossier('https://www.github.com/o/r/tree/feature/x').segments, ['feature', 'x']);
  for (const autre of ['https://github.com/o/r', 'https://github.com/o/r.git', 'https://github.com/o/r/blob/main/x.js', 'https://gitlab.com/o/r/tree/main/x', 'https://github.com.evil.example/o/r/tree/main/x', 'https://un-id@github.com/o/r/tree/main/x', 'git@github.com:o/r.git']) {
    assert.equal(lireLienDeDossier(autre), null, autre);
  }
  for (const piege of ['https://github.com/o/r/tree/main/../x', 'https://github.com/o/r/tree/main/%2e%2e/x', 'https://github.com/o/r/tree/main/a%2F..%2Fb', 'https://github.com/o/r/tree/main/a%5Cb', 'https://github.com/o/r/tree/', 'https://github.com/o/r/tree/main/%E0%A4%A']) {
    assert.throws(() => lireLienDeDossier(piege), LienRefuse, piege);
  }
});

test('la branche est la plus longue suite de segments qui existe : feature/x avant feature, une étiquette aussi, un commit est dit non pris en charge', async () => {
  const refs = nomsDeRefs(['a'.repeat(40) + '\trefs/heads/main', 'b'.repeat(40) + '\trefs/heads/feature', 'c'.repeat(40) + '\trefs/heads/feature/x', 'd'.repeat(40) + '\trefs/tags/v1.0', 'e'.repeat(40) + '\trefs/tags/v1.0^{}'].join('\n'));
  assert.deepEqual(choisirBrancheEtChemin(['feature', 'x', 'projects', 'w'], refs), { branche: 'feature/x', chemin: ['projects', 'w'] });
  assert.deepEqual(choisirBrancheEtChemin(['feature', 'projects'], refs), { branche: 'feature', chemin: ['projects'] });
  assert.deepEqual(choisirBrancheEtChemin(['v1.0', 'a'], refs), { branche: 'v1.0', chemin: ['a'] });
  assert.deepEqual(choisirBrancheEtChemin(['main'], refs), { branche: 'main', chemin: [] });
  assert.equal(choisirBrancheEtChemin(['inconnue', 'a'], refs), null);

  await avecDepot(({ url, parent }) => {
    assert.throws(() => clonerLeDossier({ depot: url, segments: ['inconnue', 'projects'] }, clone(parent)), /aucune branche ni étiquette.*Branches : main, feature\/x\./);
    assert.throws(() => clonerLeDossier({ depot: url, segments: ['a'.repeat(40), 'projects'] }, clone(parent)), /commit .* n'est pas pris en charge/);
  });
});

test('le clone est celui de la branche du lien (avec un « / » dans son nom) et seul le dossier du lien est rendu ; le dossier absent, un fichier ou un lien qui sort du clone sont refusés en clair', async () => {
  await avecDepot(({ url, parent }) => {
    const dest = clone(parent);
    const { racine, branche, chemin } = clonerLeDossier({ depot: url, segments: ['feature', 'x', 'projects', 'w'] }, dest);
    assert.equal(branche, 'feature/x');
    assert.deepEqual(chemin, ['projects', 'w']);
    assert.deepEqual(fs.readdirSync(racine).sort(), ['app.js', 'index.html']);
    assert.equal(construireContexte(racine).fichiers.length, 2, "l'inventaire ne voit que le dossier du lien");
    assert.deepEqual(clonerLeDossier({ depot: url, segments: ['feature', 'x', 'projects', 'w'] }, clone(parent)).parents.map((d) => path.basename(d)).slice(0, 1), ['projects']);

    const tout = clonerLeDossier({ depot: url, segments: ['feature', 'x'] }, clone(parent));
    assert.deepEqual(tout.chemin, []);
    assert.ok(fs.existsSync(path.join(tout.racine, 'autre', 'z.js')), 'un lien de branche sans dossier : tout le dépôt');

    assert.throws(() => clonerLeDossier({ depot: url, segments: ['feature', 'x', 'projects', 'absent'] }, clone(parent)), /« projects\/absent » n'existe pas dans la branche « feature\/x ».*« projects » contient les dossiers : w\./);
    assert.throws(() => clonerLeDossier({ depot: url, segments: ['feature', 'x', 'nulle', 'part'] }, clone(parent)), /La racine du dépôt contient les dossiers : autre, projects\./);
    assert.throws(() => clonerLeDossier({ depot: url, segments: ['feature', 'x', 'projects', 'w', 'app.js'] }, clone(parent)), /est un fichier, non un dossier/);
  });

  // Un lien symbolique du dépôt vers l'extérieur du clone ne fait pas sortir l'audit (la création d'un lien demande des droits sous Windows).
  if (process.platform !== 'win32') {
    await avecDepot(({ url, parent }) => {
      assert.throws(() => clonerLeDossier({ depot: url, segments: ['feature', 'x', 'projects', 'evasion'] }, clone(parent)), /lien symbolique qui sort du dépôt cloné/);
    }, {
      apres: (depot, parent) => { fs.symlinkSync(parent, path.join(depot, 'projects', 'evasion')); git(depot, 'add', '-A'); git(depot, 'commit', '-q', '-m', 'lien'); },
    });
  }
});

test("C-SECRET-02 sur un dossier d'un dépôt : l'historique de ce dossier seul, chemins relatifs à lui ; le secret d'un autre dossier n'est pas le sien", async () => {
  const cleDuWidget = `sk${'-ant-api03-'}${tirer(93, URL64)}`;
  const cleVoisine = `sk${'-ant-api03-'}${tirer(93, URL64)}`;
  await avecDepot(({ depot }) => {
    const sous = path.join(depot, 'projects', 'w');
    const ctx = construireContexte(sous);
    assert.deepEqual(analyserHistorique(ctx), [], "sans le lien d'un dossier, ce n'est pas un dépôt : rien n'est dit");
    ctx.sousDossierDeDepot = true;
    const trouves = analyserHistorique(ctx).filter((c) => c.regle === 'C-SECRET-02');
    assert.equal(trouves.length, 1, JSON.stringify(trouves.map((c) => [c.fichier, c.titre])));
    assert.equal(trouves[0].fichier, 'app.js', 'chemin relatif au dossier audité');
  }, {
    apres: (depot) => {
      ecrire(depot, { 'projects/w/app.js': `const t = '${cleDuWidget}';\n`, 'autre/z.js': `const k = '${cleVoisine}';\n` });
      ecrire(depot, { 'projects/w/app.js': 'const t = 1;\n', 'autre/z.js': 'const k = 1;\n' });
    },
  });
});

test("la licence de la racine du dépôt vaut pour le dossier audité (sinon E-LIC-01 bloque à tort un widget d'un recueil) ; sans licence nulle part, elle bloque", async () => {
  const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software\n';
  await avecDepot(({ url, parent }) => {
    const { racine, parents } = clonerLeDossier({ depot: url, segments: ['feature', 'x', 'projects', 'w'] }, clone(parent));
    const ctx = construireContexte(racine);
    assert.deepEqual(analyserLicence(ctx).map((c) => c.regle), ['E-LIC-01'], "sans lien d'un dossier : rien au-dessus n'est lu");
    ctx.dossiersParents = parents;
    const [licence, ...autres] = analyserLicence(ctx);
    assert.equal(licence.regle, 'E-LIC-02', JSON.stringify(licence));
    assert.deepEqual([licence.titre, licence.fichier, autres.length], ['Licence du dépôt : MIT', '../../LICENSE', 0]);

    const sansLicence = clonerLeDossier({ depot: url, segments: ['feature', 'x', 'autre'] }, clone(parent));
    const ctx2 = construireContexte(sansLicence.racine);
    ctx2.dossiersParents = sansLicence.parents;
    assert.equal(analyserLicence(ctx2).length, 1, 'LICENSE à la racine du dépôt : ce dossier-là en profite aussi');
  }, { apres: (depot) => ecrire(depot, { LICENSE: MIT }) });

  await avecDepot(({ url, parent }) => {
    const { racine, parents } = clonerLeDossier({ depot: url, segments: ['feature', 'x', 'projects', 'w'] }, clone(parent));
    const ctx = construireContexte(racine);
    ctx.dossiersParents = parents;
    const [c] = analyserLicence(ctx);
    assert.equal(c.regle, 'E-LIC-01');
    assert.match(c.constat, /ni dans le dossier audité, ni dans les dossiers du dépôt qui le contiennent/);
  });
});

test('en ligne de commande, un lien de dossier qui remonte est refusé en clair (code 4, sans pile), avant toute connexion', async () => {
  try {
    await promisify(execFile)(process.execPath, [BIN, 'https://github.com/o/r/tree/main/%2e%2e/%2e%2e', '--sans-dynamique', '--sans-reseau'], { timeout: 30_000 });
    assert.fail('aurait dû être refusé');
  } catch (e) {
    assert.equal(e.code, 4);
    assert.match(String(e.stderr), /^Cible refusée ou inaccessible : le chemin du lien est refusé/m);
    assert.doesNotMatch(String(e.stderr), /\n\s+at \S/);
  }
});
