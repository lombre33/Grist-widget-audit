/**
 * « X is not defined » quand X est la globale d'une bibliothèque connue que le widget charge depuis un CDN que l'audit a coupé : un artefact de l'audit (D-CONSOLE-02, information), pas une erreur du widget
 * (D-CONSOLE-01). Toute autre globale introuvable reste une erreur du widget.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { axeDNonExecute } from './aide-chromium.mjs';
import { construireContexte } from '../src/contexte/inventaire.js';
import { auditDynamique } from '../src/runtime/dynamique.js';
import { globaleIntrouvable, globaleDUneBibliothequeCoupee } from '../src/moteur/globales-de-bibliotheques.js';

test("globaleIntrouvable : le nom d'un « X is not defined », sous toutes les formes que Chromium écrit ; rien pour une autre erreur", () => {
  assert.equal(globaleIntrouvable('Vue is not defined'), 'Vue');
  assert.equal(globaleIntrouvable('Uncaught ReferenceError: $ is not defined'), '$');
  assert.equal(globaleIntrouvable('ReferenceError: tui is not defined\n    at http://x/app.js:3:1'), 'tui');
  assert.equal(globaleIntrouvable("Cannot read properties of undefined (reading 'x')"), null);
  assert.equal(globaleIntrouvable('x.y is not defined'), null, 'une propriété n\'est pas une globale');
  assert.equal(globaleIntrouvable(undefined), null);
});

test("globaleDUneBibliothequeCoupee : une globale connue et l'adresse de sa bibliothèque, ou un nom que l'adresse porte ; jamais une globale que rien ne charge", () => {
  const cdn = ['https://cdn.jsdelivr.net/npm/vue@3.4.0/dist/vue.global.prod.js', 'https://unpkg.com/jquery@3/dist/jquery.min.js', 'https://cdn.jsdelivr.net/npm/marked@12/marked.min.js', 'https://uicdn.toast.com/calendar/latest/toastui-calendar.min.js'];
  for (const nom of ['Vue', '$', 'jQuery', 'marked', 'tui']) assert.equal(globaleDUneBibliothequeCoupee(nom, cdn), true, nom);
  for (const nom of ['maVariable', 'L', 'd3', 'Chart', 'x']) assert.equal(globaleDUneBibliothequeCoupee(nom, cdn), false, nom);
  assert.equal(globaleDUneBibliothequeCoupee('Vue', []), false, 'aucune adresse coupée : rien à excuser');
});

function widget(t, tete, app) {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'gwaudit-console-'));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  fs.writeFileSync(path.join(racine, 'index.html'), `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Widget de test</title><script src="https://docs.getgrist.com/grist-plugin-api.js"></script>${tete}</head><body><main id="app"></main><script src="app.js"></script></body></html>`);
  fs.writeFileSync(path.join(racine, 'app.js'), app);
  return racine;
}

test("un widget qui charge Vue depuis un CDN coupé : D-CONSOLE-02 (information), pas D-CONSOLE-01 ; une globale qu'aucune adresse ne charge reste une erreur du widget", async (t) => {
  const vue = '<script src="https://cdn.jsdelivr.net/npm/vue@3.4.0/dist/vue.global.prod.js"></script>';
  const sain = widget(t, vue, "grist.ready({ requiredAccess: 'none' });\nVue.createApp({}).mount('#app');\n");
  const a = await auditDynamique(construireContexte(sain), {});
  if (a.nonExecute) { axeDNonExecute(t, a.constats); return; }
  assert.equal(a.constats.some((c) => c.regle === 'D-CONSOLE-01'), false, `pas d'erreur du widget : ${a.constats.filter((c) => c.regle === 'D-CONSOLE-01').map((c) => c.constat)}`);
  const info = a.constats.find((c) => c.regle === 'D-CONSOLE-02');
  assert.ok(info, 'D-CONSOLE-02 attendu');
  assert.equal(info.severite, 'info');

  const fautif = widget(t, vue, "grist.ready({ requiredAccess: 'none' });\nsetTimeout(() => maVariableOubliee.faire(), 0);\nVue.createApp({}).mount('#app');\n");
  const b = await auditDynamique(construireContexte(fautif), {});
  const erreur = b.constats.find((c) => c.regle === 'D-CONSOLE-01');
  assert.ok(erreur, 'une globale que rien ne charge reste une erreur du widget');
  assert.match(erreur.constat, /maVariableOubliee is not defined/);
  assert.doesNotMatch(erreur.constat, /Vue is not defined/);
  assert.ok(b.constats.find((c) => c.regle === 'D-CONSOLE-02'), 'la part de l\'audit est dite à part');

  const sansCdn = widget(t, '', "grist.ready({ requiredAccess: 'none' });\nVue.createApp({}).mount('#app');\n");
  const c = await auditDynamique(construireContexte(sansCdn), {});
  assert.match(c.constats.find((x) => x.regle === 'D-CONSOLE-01')?.constat ?? '', /Vue is not defined/, 'sans adresse coupée, Vue introuvable est une erreur du widget');
});
