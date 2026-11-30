import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { construireContexte } from '../src/contexte/inventaire.js';
import { analyserAlea } from '../src/regles/c-securite.js';

/**
 * C-CRYPTO-01 quand le tirage de `Math.random()` est rendu par une fonction du widget : la fonction se lit comme le tirage là où le widget s'en sert (une variable qui dit
 * un jeton, un secret, une clé), et une fonction dont le nom dit qu'elle fabrique un secret est dite à son tirage. Jamais pour un identifiant d'affichage.
 */
function alea(fichiers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-alea-'));
  const f = typeof fichiers === 'string' ? { 'app.js': fichiers } : fichiers;
  const scripts = Object.keys(f).map((n) => `<script type="module" src="${n}"></script>`).join('');
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>t</title></head><body>${scripts}</body></html>`);
  for (const [nom, contenu] of Object.entries(f)) fs.writeFileSync(path.join(dir, nom), contenu);
  const ctx = construireContexte(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return analyserAlea(ctx).map((c) => `${c.fichier}@${c.ligne}`);
}
/** La fonction dans un fichier, son emploi dans un autre : le tirage direct de la fonction ne se lit pas par ce que l'emploi écrit (la règle lit jusqu'à six niveaux autour d'un tirage direct, le fichier entier compris pour un code court). */
const deux = (fonction, emploi) => alea({ 'util.js': fonction, 'app.js': emploi });

const VUES = [
  // le tirage est rendu, et la variable qui le reçoit dit un secret
  ['function aleatoire() { return Math.random().toString(36).slice(2); }', 'const token = aleatoire();', ['app.js@1']],
  ['const aleatoire = () => Math.random().toString(36);', 'let sessionToken;\nsessionToken = aleatoire();', ['app.js@2']],
  ["const hex = () => 'x' + Math.random().toString(16);", 'const headers = { csrf: hex() };', ['app.js@1']],
  ["function r() { return 'a' + Math.random(); }", "const reponse = {};\nreponse['csrf'] = r();", ['app.js@2']],
  ['function r() { return Math.random(); }', "localStorage.setItem('token', r());", ['app.js@1']],
  ['function r() { return Math.random(); }', "entetes.set('X-CSRF', r());", ['app.js@1']],
  ["function r() { return 'a' + Math.random(); }", 'class A {\n  jeton = r();\n}', ['app.js@2']],
  ["export const aleatoire = () => Math.random().toString(36);", "import { aleatoire } from './util.js';\nconst secretPartage = await aleatoire();", ['app.js@2']],
];

test("C-CRYPTO-01 : un tirage rendu par une fonction du widget est dit là où la valeur sert à un secret", () => {
  for (const [fonction, emploi, attendu] of VUES) assert.deepEqual(deux(fonction, emploi), attendu, `${fonction} | ${emploi}`);
});

test("C-CRYPTO-01 : une fonction dont le nom dit qu'elle fabrique un secret est dite à son tirage, appelée ou non, et une fois", () => {
  assert.deepEqual(alea('function generateToken() {\n  return Math.random().toString(36).slice(2);\n}'), ['app.js@2']);
  assert.deepEqual(alea('const nouveauJeton = () => Math.random().toString(36);'), ['app.js@1']);
  assert.deepEqual(alea('function make_nonce() { return String(Math.random()); }'), ['app.js@1']);
  assert.deepEqual(alea('function generateToken() { const token = Math.random().toString(36); return token; }'), ['app.js@1']);
  assert.deepEqual(alea('const token = Math.random().toString(36);'), ['app.js@1']);
});

const MUETTES = [
  // le mot d'un jeton est dans l'instruction, non dans le nom qui reçoit la valeur : un identifiant de note, un rappel qui reçoit un « token » de Markdown
  ['function r() { return Math.random().toString(36); }', "const rendu = { renderer(token) { return '<sup data-id=\"' + escapeAttr(token.text) + r() + '\">'; } };"],
  // un identifiant d'affichage, une couleur, une animation : le tirage n'est pas un secret
  ["function newCommentId() { return 'cm-' + Math.random().toString(36).slice(2, 6); }", "const id = newCommentId();\nconst el = { dataset: { id: newCommentId() } };"],
  ['const couleur = () => Math.random() * 255;', 'const fond = couleur();'],
  // la variable dit un secret mais la fonction ne rend pas de tirage (valeur gardée ailleurs, fonction qu'on rend, autre appel)
  ['function f() { const a = Math.random(); return 1; }', 'const token = f();'],
  ['function f() { return () => Math.random(); }', 'const token = f();'],
  ['function f() { return crypto.randomUUID(); }', 'const token = f();'],
  ['function r() { return Math.random(); }', "localStorage.setItem('theme', r());\nlog('token', r());"],
  // une fonction définie deux fois, ou dont le nom est aussi un paramètre : on ne sait pas laquelle s'exécute
  ['function f() { return Math.random(); }\nfunction f() { return 1; }', 'const token = f();'],
  ['function f() { return Math.random(); }', 'function g(f) { const token = f(); return token; }'],
];

test("C-CRYPTO-01 : un identifiant d'affichage, une couleur, une fonction qui ne rend pas le tirage, un nom défini deux fois ou lié ailleurs ne sont pas dits", () => {
  for (const [fonction, emploi] of MUETTES) assert.deepEqual(deux(fonction, emploi), [], `${fonction} | ${emploi}`);
});

test("C-CRYPTO-01 : `key` et `session` seuls ne font pas d'un nom de fonction un fabricant de secret", () => {
  for (const code of ['function cacheKey() { return Math.random(); }', 'function sessionStorageLabel() { return Math.random(); }', 'function tokenizer() { return Math.random(); }']) assert.deepEqual(alea(code), [], code);
});

test("C-CRYPTO-01 : l'appel se lit par ce qui reçoit sa valeur, non par ce que sa fonction englobante dit ailleurs", () => {
  const page = "function page() {\n  const token = 'fixe';\n  const clef = 3;\n  const hasard = aleatoire();\n  return [token, clef, hasard];\n}";
  assert.deepEqual(deux('export function aleatoire() { return Math.random(); }', page), []);
});

test("C-CRYPTO-01 : un nom en casse mixte qui dit un jeton reçoit un tirage direct comme un tirage rendu par une fonction", () => {
  assert.deepEqual(alea('const sessionToken = Math.random().toString(36);'), ['app.js@1']);
  assert.deepEqual(alea('const cacheKey = Math.random();'), []);
  assert.deepEqual(alea('const tokenizer = Math.random();'), []);
  // un `token` de Markdown dans la même instruction que le tirage n'en fait pas un secret
  assert.deepEqual(alea("const r = { renderer(token) {\n  return '<sup data-id=\"' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + escapeAttr(token.text) + '\">';\n} };"), []);
});
