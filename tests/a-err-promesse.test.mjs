import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { construireContexte } from '../src/contexte/inventaire.js';
import { analyserGestionErreurs } from '../src/regles/a-qualite.js';

/**
 * A-ERR-01 pour les promesses : `.catch(() => {})` avale l'erreur comme un `catch {}` vide. Mineur (souvent un nettoyage voulu), jamais bloquant ;
 * un commentaire dans le rappel, sur la ligne de l'appel ou juste au-dessus dit que c'est voulu.
 */
function erreurs(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-aerr-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>t</title></head><body><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'app.js'), code);
  const ctx = construireContexte(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return analyserGestionErreurs(ctx).filter((c) => c.regle === 'A-ERR-01');
}

const VUES = [
  ['task.destroy().catch(() => {});', 1],
  ['p().catch(function () {});', 1],
  ['p().catch((e) => {});', 1],
  ['p().catch(async () => {});', 1],
  ['fetch(u)\n  .then((r) => r.json())\n  .catch(() => {});', 1],
  ['// une autre ligne\n\np().catch(() => {});', 3],
  ['a?.b().catch(() => {});', 1],
  ['new Promise((ok) => setTimeout(ok)).catch(() => {});', 1],
  ['await GristAPI.refreshSchema().catch(() => {});', 1],
  ['load().catch(() => {}).then(() => suite());', 1],
  ['const x = 1; // note\n\n\np().catch(() => {});', 4],
];

test("A-ERR-01 : un rappel vide passé à .catch() est dit, mineur, non bloquant, à la ligne de l'appel", () => {
  for (const [code, ligne] of VUES) {
    const [c, ...autres] = erreurs(code);
    assert.ok(c, code);
    assert.equal(autres.length, 0, code);
    assert.equal(c.severite, 'mineur', code);
    assert.notEqual(c.bloquant, true, code);
    assert.equal(c.ligne, ligne, code);
  }
});

const MUETTES = [
  'p().catch(() => {   // le nettoyage est sans conséquence\n});',
  'p().catch(() => { /* sans conséquence */ });',
  "p().catch(() => {});   // l'erreur est dite ailleurs",
  "// sans conséquence : le dessin dit l'erreur\np().catch(() => {});",
  '/* sans conséquence */\np().catch(function () {});',
  // une promesse que le code garde dans un nom : une branche à côté, dont l'échec reste lisible par qui la tient
  'tail = run.catch(() => {});',
  'const lu = lireMeta();\nlu.catch(() => {});',
  'this.file.catch(() => {});',
  'await chargement.catch(() => {});',
  'a?.catch(() => {});',
  'p().catch(() => { console.error("x"); });',
  'p().catch(() => null);',
  'p().catch(() => undefined);',
  'p().catch((e) => reporter(e));',
  'p().catch(noop);',
  'p().catch();',
  'p().catch(() => {}, 1);',
  'p().then(() => {}, () => {});',
  'p().catch(function () { return 1; });',
  'const o = { catch(f) { return f; } };\no()["catch"](() => {});',
  'try { f(); } catch (e) { reporter(e); }',
];

test("A-ERR-01 : un rappel commenté (dedans, sur la ligne, au-dessus), qui agit, qui rend une valeur, ou autre chose que .catch() ne sont pas dits", () => {
  for (const code of MUETTES) assert.deepEqual(erreurs(code), [], code);
});

test("A-ERR-01 : le bloc catch vide garde sa règle, majeur, à part du rappel de promesse", () => {
  const [c, ...autres] = erreurs('try { f(); } catch (e) {}\np().catch(() => {});');
  assert.equal(autres.length, 1);
  assert.deepEqual([c.severite, c.ligne], ['majeur', 1]);
  assert.deepEqual([autres[0].severite, autres[0].ligne], ['mineur', 2]);
});

test("A-ERR-01 : dans un script en ligne, la ligne dite est celle de la page, et le commentaire au-dessus se lit aussi", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-aerr-html-'));
  const page = (corps) => `<!doctype html>\n<html lang="fr"><head><meta charset="utf-8"><title>t</title></head>\n<body>\n<script>\n${corps}\n</script>\n</body></html>`;
  const lire = (corps) => {
    fs.writeFileSync(path.join(dir, 'index.html'), page(corps));
    return analyserGestionErreurs(construireContexte(dir)).filter((c) => c.regle === 'A-ERR-01');
  };
  try {
    const [c, ...autres] = lire('const x = 1;\np().catch(() => {});');
    assert.equal(autres.length, 0);
    assert.equal(c.ligne, 6, 'la ligne de la page');
    assert.deepEqual(lire('// sans conséquence\np().catch(() => {});'), []);
    assert.deepEqual(lire('p().catch(() => {}); // sans conséquence'), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
