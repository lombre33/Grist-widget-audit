import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { construireContexte } from '../src/contexte/inventaire.js';
import { analyserScriptDynamique } from '../src/regles/c-securite.js';

/**
 * Une fonction du widget qui donne son argument au `src` d'un `<script>` qu'elle crée (`load(url)`) : l'adresse écrite à chaque appel est celle qui est chargée.
 * Le constat de la fonction, lui, reste (adresse calculée, à vérifier) tant qu'un appel ne dit pas la sienne.
 */

function scripts(fichiers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-chargeur-'));
  const f = typeof fichiers === 'string' ? { 'app.js': fichiers } : fichiers;
  const balises = Object.keys(f).map((n) => `<script type="module" src="${n}"></script>`).join('');
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>t</title></head><body>${balises}</body></html>`);
  for (const [nom, contenu] of Object.entries(f)) fs.writeFileSync(path.join(dir, nom), contenu);
  const ctx = construireContexte(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return analyserScriptDynamique(ctx).filter((c) => c.regle === 'C-EXFIL-05');
}
const CHARGEUR = "function load(u) { const s = document.createElement('script'); s.src = u; document.head.appendChild(s); }\n";
const nommes = (cs) => cs.filter((c) => c.confiance === 'certain');

test("C-EXFIL-05 : l'adresse écrite à l'appel d'un chargeur de script est nommée, bloquante comme pour un script créé en place", () => {
  for (const code of [
    `${CHARGEUR}load('https://cdn.example/lib.js');`,
    `const load = (u) => new Promise((ok) => { const s = document.createElement('script'); s.src = u; s.onload = ok; document.head.appendChild(s); });\nawait load('https://cdn.example/lib.js');`,
    "function load(u) { const s = document.createElement('script'); s.setAttribute('src', u); document.head.appendChild(s); }\nload('https://cdn.example/lib.js');",
    "function inject(doc, u) { const s = doc.createElement('script'); s.src = u; doc.head.appendChild(s); }\ninject(document, 'https://cdn.example/lib.js');",
  ]) {
    const [c, ...autres] = nommes(scripts(code));
    assert.ok(c, code);
    assert.equal(autres.length, 0, code);
    assert.equal(c.severite, 'critique');
    assert.equal(c.bloquant, true);
    assert.match(c.titre, /cdn\.example/);
    assert.equal(c.ligne, code.split('\n').findIndex((l) => /^(await )?(load|inject)\(/.test(l)) + 1, `l'appel : ${code}`);
  }
  const deux = nommes(scripts(`${CHARGEUR}load('https://a.example/x.js');\nload('./local.js');\nload('https://b.example/y.js');`));
  assert.deepEqual(deux.map((c) => c.ligne), [2, 4]);
});

test("C-EXFIL-05 : un chargeur qui fixe l'intégrité n'est pas bloquant ; l'adresse calculée, locale ou venue d'une liste reste à vérifier, sans hôte", () => {
  const [sri] = nommes(scripts("function load(u, h) { const s = document.createElement('script'); s.src = u; s.integrity = h; document.head.appendChild(s); }\nload('https://cdn.example/lib.js', 'sha384-abc');"));
  assert.equal(sri.severite, 'critique');
  assert.notEqual(sri.bloquant, true);
  for (const appel of ["load(base + '/lib.js');", "load('./local.js');", "for (const u of ['https://a.example/x.js']) load(u);", "load('https://docs.getgrist.com/grist-plugin-api.js');"]) {
    const cs = scripts(`${CHARGEUR}${appel}`);
    assert.deepEqual(nommes(cs), [], appel);
    assert.equal(cs.length, 1, appel);       // le constat de la fonction elle-même, adresse calculée
    assert.equal(cs[0].confiance, 'a_verifier', appel);
  }
});

test("C-EXFIL-05 : une fonction qui ne donne pas son argument au script, ou définie deux fois, n'est pas un chargeur", () => {
  const nonChargeur = "function f(u) { const s = document.createElement('script'); s.src = './local.js'; s.dataset.origine = u; document.head.appendChild(s); }\nf('https://cdn.example/lib.js');";
  assert.deepEqual(scripts(nonChargeur), []);
  const deuxFois = scripts({ 'a.js': CHARGEUR.trim(), 'app.js': "function load(u) { return u; }\nload('https://cdn.example/lib.js');" });
  assert.deepEqual(nommes(deuxFois), []);
});

const CORPS = "{ const s = document.createElement('script'); s.src = u; document.head.appendChild(s); }";

test("C-EXFIL-05 : un chargeur appelé comme méthode (objet littéral, classe statique ou d'instance, affectation) nomme lui aussi l'adresse écrite à l'appel", () => {
  const appels = [
    [`const Chargeur = { load(u) ${CORPS} };\nChargeur.load('https://cdn.example/lib.js');`, 'Chargeur.load'],
    [`const Chargeur = { charger: (u) => ${CORPS} };\nChargeur.charger('https://cdn.example/lib.js');`, 'Chargeur.charger'],
    [`const Chargeur = { 'load': function (u) ${CORPS} };\nChargeur.load('https://cdn.example/lib.js');`, 'Chargeur.load'],
    [`class Chargeur { static load(u) ${CORPS} }\nChargeur.load('https://cdn.example/lib.js');`, 'Chargeur.load'],
    [`class Chargeur { load(u) ${CORPS} }\nnew Chargeur().load('https://cdn.example/lib.js');`, 'new Chargeur().load'],
    [`const Chargeur = class { static load(u) ${CORPS} };\nChargeur.load('https://cdn.example/lib.js');`, 'Chargeur.load'],
    [`const Chargeur = {};\nChargeur.load = function (u) ${CORPS};\nChargeur.load('https://cdn.example/lib.js');`, 'Chargeur.load'],
  ];
  for (const [code, appel] of appels) {
    const [c, ...autres] = nommes(scripts(code));
    assert.ok(c, code);
    assert.equal(autres.length, 0, code);
    assert.equal(c.severite, 'critique', code);
    assert.equal(c.bloquant, true, code);
    assert.match(c.titre, /cdn\.example/, code);
    assert.ok(c.titre.includes(`par ${appel}()`), `${c.titre} : ${code}`);
    assert.equal(c.ligne, code.split('\n').length, `l'appel est la dernière ligne : ${code}`);
  }
  const [sri] = nommes(scripts("const Chargeur = { load(u, h) { const s = document.createElement('script'); s.src = u; s.integrity = h; document.head.appendChild(s); } };\nChargeur.load('https://cdn.example/lib.js', 'sha384-abc');"));
  assert.notEqual(sri.bloquant, true, "l'intégrité fixée par la méthode");
});

test("C-EXFIL-05 : une méthode définie deux fois, un objet déclaré deux fois, un autre objet qui a la même méthode ou une méthode qui ne donne pas son argument au script ne sont pas des chargeurs", () => {
  for (const code of [
    `const C = { load(u) ${CORPS}, load(u) { return u; } };\nC.load('https://cdn.example/lib.js');`,
    `const C = { load(u) ${CORPS} };\nC.load = function (u) { return u; };\nC.load('https://cdn.example/lib.js');`,
    `function a() { const C = { load(u) ${CORPS} }; return C; }\nfunction b() { const C = { load(u) { return u; } }; C.load('https://cdn.example/lib.js'); }`,
    `const C = { load(u) ${CORPS} };\nimage.load('https://cdn.example/lib.js');\nautre.C.load('https://cdn.example/lib.js');`,
    `class C { load(u) ${CORPS} }\nC.load('https://cdn.example/lib.js');`,
    `class C { static load(u) ${CORPS} }\nnew C().load('https://cdn.example/lib.js');`,
    "const C = { load(u) { const s = document.createElement('script'); s.src = './local.js'; s.dataset.origine = u; } };\nC.load('https://cdn.example/lib.js');",
  ]) assert.deepEqual(nommes(scripts(code)), [], code);
});
