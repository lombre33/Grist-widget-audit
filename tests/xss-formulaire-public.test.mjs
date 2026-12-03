/**
 * Le texte d'un formulaire public arrive dans une cellule, et le widget l'affiche : l'axe D doit l'atteindre quelle que soit la colonne que le widget lit (`r.Message`, une colonne qu'il déclare
 * par `columns`, un lien) et comment il reçoit ses lignes (`onRecords`, ou `onRecord` quand le curseur passe sur une ligne). Avant ces essais le document de test n'avait que `Nom`, `Email`,
 * `Montant` et `Commentaire`, ne liait aucune colonne déclarée et ne posait jamais le curseur : la charge n'atteignait que les widgets qui lisaient `r.Nom` par `onRecords`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { axeDNonExecute } from './aide-chromium.mjs';
import { construireContexte } from '../src/contexte/inventaire.js';
import { colonnesLuesParLeWidget } from '../src/moteur/colonnes-lues.js';
import { auditDynamique, documentDeTest } from '../src/runtime/dynamique.js';

/** Un widget d'essai : `app.js` est son code. */
function widget(t, app) {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'gwaudit-formulaire-'));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  fs.writeFileSync(path.join(racine, 'index.html'),
    '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Widget de test</title><script src="https://docs.getgrist.com/grist-plugin-api.js"></script></head>'
    + '<body><main id="app"></main><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(racine, 'app.js'), app);
  return racine;
}
const regles = (constats) => constats.map((c) => c.regle).join(' ');

test("les noms que le widget lit sur ses lignes entrent dans le document de test, chacun avec la charge ; ce qu'il appelle, écrit ou ce qui existe déjà n'y entre pas", (t) => {
  const racine = widget(t, [
    "grist.onRecords((rows) => {",
    "  const { Titre, 'Date de naissance': naissance } = rows[0];",
    "  rows.forEach((r) => { const li = document.createElement('li'); li.className = 'x'; li.textContent = r.Message + r['Pièce jointe'] + r.Nom; document.body.appendChild(li); console.log(r.__proto__, r.constructor, r.id); });",
    "});",
  ].join('\n'));
  const lues = colonnesLuesParLeWidget(construireContexte(racine));
  for (const nom of ['Titre', 'Date de naissance', 'Message', 'Pièce jointe', 'Nom']) assert.ok(lues.includes(nom), `${nom} : ${lues.join(', ')}`);
  for (const nom of ['createElement', 'appendChild', 'className', 'textContent', 'body', 'log', '__proto__', 'constructor', 'id', 'forEach']) assert.ok(!lues.includes(nom), `${nom} n'est pas une colonne`);

  const doc = documentDeTest(null, [...lues, '__proto__']);
  assert.equal(doc.colonnes.Message.length, doc.colonnes.id.length);
  assert.ok(doc.colonnes.Message.every((v) => v.includes('__poc_xss_exec')), 'chaque ligne porte la charge');
  assert.equal(doc.colonnes.Nom[0], 'Alice Dupont', 'une colonne qui existe garde ses valeurs');
  assert.equal(Object.getPrototypeOf(doc.colonnes), Object.prototype, 'un nom comme __proto__ ne change pas la forme du document');
  assert.deepEqual(documentDeTest(null).colonnes, documentDeTest(null, []).colonnes, 'sans nom lu, le document est celui de toujours');
});

test("un widget qui affiche en HTML une colonne que le document de test n'avait pas (r.Message) : D-XSS-01, preuve d'exécution, critique et bloquant", async (t) => {
  const racine = widget(t, [
    "grist.ready({ requiredAccess: 'read table' });",
    "grist.onRecords((rows) => { document.getElementById('app').innerHTML = rows.map((r) => '<p>' + r.Message + '</p>').join(''); });",
  ].join('\n'));
  const { constats, nonExecute } = await auditDynamique(construireContexte(racine), {});
  if (nonExecute) { axeDNonExecute(t, constats); return; }
  const d = constats.find((c) => c.regle === 'D-XSS-01');
  assert.ok(d, `D-XSS-01 attendu : ${regles(constats)}`);
  assert.equal(`${d.severite} ${d.bloquant} ${d.confiance}`, 'critique true prouve');
});

test("un widget qui déclare ses colonnes (columns) et affiche la ligne sous le curseur (onRecord) : l'hôte lie les colonnes, pose le curseur, et la charge s'exécute", async (t) => {
  const racine = widget(t, [
    "grist.ready({ requiredAccess: 'read table', columns: [{ name: 'Titre', type: 'Text' }, { name: 'Message', type: 'Text' }] });",
    "grist.onRecord((record) => {",
    "  const m = grist.mapColumnNames(record);",
    "  if (!m) { document.getElementById('app').textContent = 'Associez les colonnes'; return; }",
    "  document.getElementById('app').innerHTML = '<h3>' + m.Titre + '</h3><p>' + m.Message + '</p>';",
    "});",
  ].join('\n'));
  const { constats, nonExecute } = await auditDynamique(construireContexte(racine), {});
  if (nonExecute) { axeDNonExecute(t, constats); return; }
  assert.ok(constats.some((c) => c.regle === 'D-XSS-01' && c.bloquant), `D-XSS-01 attendu : ${regles(constats)}`);
  assert.ok(constats.some((c) => c.regle === 'D-XSS-02'), 'la batterie atteint aussi la colonne déclarée');
});

test("un widget qui fait d'une cellule l'adresse d'un lien (a.href = r.Lien) : la charge javascript: s'exécute au clic (D-XSS-02)", async (t) => {
  const racine = widget(t, [
    "grist.ready({ requiredAccess: 'read table' });",
    "grist.onRecords((rows) => { const app = document.getElementById('app'); rows.forEach((r) => { const a = document.createElement('a'); a.href = r.Lien; a.textContent = 'ouvrir'; app.appendChild(a); }); });",
  ].join('\n'));
  const { constats, nonExecute } = await auditDynamique(construireContexte(racine), {});
  if (nonExecute) { axeDNonExecute(t, constats); return; }
  const d = constats.find((c) => c.regle === 'D-XSS-02');
  assert.ok(d, `D-XSS-02 attendu : ${regles(constats)}`);
  assert.match(d.constat, /adresse de lien javascript:/);
});

test("un widget qui rend les mêmes colonnes en texte (textContent) : rien ne s'exécute, et l'erreur d'une image `x` introuvable n'est pas mise sur son compte", async (t) => {
  const racine = widget(t, [
    "grist.ready({ requiredAccess: 'read table', columns: ['Titre', 'Message'] });",
    "grist.onRecord((record) => {",
    "  const m = grist.mapColumnNames(record);",
    "  const app = document.getElementById('app'); app.textContent = '';",
    "  const img = document.createElement('img'); img.alt = ''; img.src = String(m.Message); app.appendChild(img);",
    "  const p = document.createElement('p'); p.textContent = m.Titre + ' ' + r(m.Message); app.appendChild(p);",
    "});",
    "function r(v) { return String(v).slice(0, 40); }",
  ].join('\n'));
  const { constats, nonExecute } = await auditDynamique(construireContexte(racine), {});
  if (nonExecute) { axeDNonExecute(t, constats); return; }
  assert.ok(!constats.some((c) => c.regle === 'D-XSS-01' || c.regle === 'D-XSS-02'), regles(constats));
  assert.ok(!constats.some((c) => c.regle === 'D-CONSOLE-01'), "l'adresse d'image faite de la charge n'est pas une erreur du widget");
  const info = constats.find((c) => c.regle === 'D-XSS-03');
  assert.ok(info && info.preuve.donneesLues, 'la batterie dit que le widget a bien lu les données');
});
