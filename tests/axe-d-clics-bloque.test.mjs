import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { axeDNonExecute } from './aide-chromium.mjs';
import { construireContexte } from '../src/contexte/inventaire.js';

// Le délai de la phase des clics se lit à l'import du module : un widget dont un clic bloque le navigateur ne doit pas faire durer l'essai dix secondes.
// Seul cet essai le raccourcit (les autres, dans axe-d-clics.test.mjs, gardent le délai de l'outil : douze clics ne tiennent pas toujours en trois secondes sous Windows).
process.env.GWAUDIT_DELAI_CLICS_MS = '3000';
const { auditDynamique } = await import('../src/runtime/dynamique.js');

/** Un gestionnaire de clic qui occupe le navigateur arrête la phase des clics : ce n'est pas le chargement qui bloque, et la suite de l'axe D (la batterie) se joue. */

function widget(t, corps, js) {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'gwaudit-test-clics-'));
  fs.writeFileSync(path.join(racine, 'index.html'),
    '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Widget de test des clics</title>'
    + '<script src="https://docs.getgrist.com/grist-plugin-api.js"></script></head>'
    + `<body>${corps}<script src="app.js"></script></body></html>`);
  fs.writeFileSync(path.join(racine, 'app.js'), `grist.ready({ requiredAccess: 'full' });\n${js}\n`);
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  return racine;
}
const regle = (r, id) => r.constats.filter((c) => c.regle === id);

test("axe D : un gestionnaire qui occupe le navigateur arrête la phase des clics sans D-TIMEOUT-01 ni constat de plus, et D-RESEAU-00 dit que le clic n'est pas allé au bout", async (t) => {
  const r = await auditDynamique(construireContexte(widget(t, '<button id="a">Boucle</button><button id="b">Suite</button>',
    "document.getElementById('a').onclick = () => { for (;;) {} };\ndocument.getElementById('b').onclick = () => fetch('https://jamais.exemple.org/');")), {});
  if (r.nonExecute) { axeDNonExecute(t, r.constats); return; }
  assert.equal(regle(r, 'D-TIMEOUT-01').length, 0, 'le scénario est fini : un clic qui bloque n\'est pas le chargement qui bloque');
  assert.equal(r.brut.clics.interrompu, true);
  assert.equal(r.brut.clics.essayes, 1, 'le premier bouton est essayé, le suivant ne l\'est jamais');
  assert.ok(r.brut.clics.cliques <= 1);
  assert.equal(regle(r, 'D-RESEAU-01').length, 0, 'le bouton suivant n\'a pas été actionné');
  const [c] = regle(r, 'D-RESEAU-00');
  assert.ok(c);
  assert.doesNotMatch(c.constat, /2 boutons/);
  assert.match(c.constat, /essayé une fois.*arrêtée avant la fin.*boutons suivants n'ont pas été essayés/);
  const [batterie] = regle(r, 'D-XSS-03');
  assert.match(batterie.titre, /jouée : aucune exécutée/, 'la batterie, jouée ensuite sur une page à part, n\'est pas gênée par la phase des clics');
  assert.ok(!r.constats.some((x) => x.bloquant));
});
