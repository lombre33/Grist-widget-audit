// Essai 1 : la charge n'atteint le widget que si le document a la colonne qu'il lit. Le jeu du vrai Grist reçoit donc, en plus des colonnes de base, une colonne par nom que le widget lit sur ses lignes,
// chargée comme les autres. Le test de bout en bout, qui lance un vrai Grist Desktop, est joué à la demande : GWAUDIT_GRIST_REEL_E2E=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import './aide-chromium.mjs';
import { construireJeu, nomsDeColonneUtilisables } from '../src/runtime/grist-reel/donnees.js';
import { auditer, page } from './aide-surface.mjs';
import { colonnesLuesParLeWidget } from '../src/moteur/colonnes-lues.js';

const colonne = (jeu, id) => jeu.table.colonnes.find((c) => c.id === id);

test('construireJeu : une colonne lue par le widget et absente du document est créée, avec la charge de l\'essai dans chaque ligne', () => {
  const sans = construireJeu(undefined, 'cafe0100');
  const avec = construireJeu(undefined, 'cafe0100', ['Message', 'Titre']);
  assert.equal(colonne(sans, 'Message'), undefined);
  for (const id of ['Message', 'Titre']) {
    const c = colonne(avec, id);
    assert.equal(c.type, 'Text', id);
    assert.equal(c.valeurs.length, avec.nbLignes, id);
    assert.ok(c.valeurs.every((v) => v.includes(`fetchTable('${avec.appat.id}')`)), `${id} porte la charge du vrai Grist, pas celle du faux hôte`);
  }
  assert.equal(avec.table.colonnes.length, sans.table.colonnes.length + 2);
});

test('nomsDeColonneUtilisables : seuls les identifiants que Grist garde, sans doublon à la casse près ni avec les colonnes de base', () => {
  assert.deepEqual(nomsDeColonneUtilisables(['Message', 'message', 'Date de naissance', 'class', 'from', 'manualSort', 'id', 'gristHelper_X', '1abc', 'ok_2', 'nom', 'Nom'], ['Nom', 'Commentaire']), ['Message', 'ok_2']);
  assert.deepEqual(nomsDeColonneUtilisables(undefined), []);
  const jeu = construireJeu(undefined, 'cafe0101', ['commentaire', 'Date de naissance', 'class']);
  assert.deepEqual(jeu.table.colonnes.map((c) => c.id).sort(), construireJeu(undefined, 'cafe0101').table.colonnes.map((c) => c.id).sort(), 'rien de plus qu\'au départ');
});

test('un widget qui lit `Message` sans le déclarer : le nom lu devient une colonne du jeu du vrai Grist', async () => {
  const r = await auditer({ 'index.html': page('<main id="out"></main><script src="app.js"></script>'), 'app.js': "grist.ready({ requiredAccess: 'read table' });\ngrist.onRecords((rows) => { document.getElementById('out').innerHTML = rows.map((r) => `<p>${r.Message}</p>`).join(''); });\n" });
  const lues = colonnesLuesParLeWidget(r.ctx);
  assert.deepEqual(lues, ['Message']);
  assert.ok(colonne(construireJeu(undefined, 'cafe0102', lues), 'Message'));
});
