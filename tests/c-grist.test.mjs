import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyserAccesGrist } from '../src/regles/c-securite.js';

/**
 * C-GRIST-01 à 04 lisent l'AST en suivant l'objet `grist` (alias, déstructuration, `await`,
 * `window.grist`). Un constat ne s'appuie jamais sur l'absence d'un usage que le suivi n'a
 * pas pu établir : un objet de l'API transmis à une fonction rend le widget `opaque`.
 */

function fichier(contenu, chemin = 'app.js') {
  return { chemin, contenu, lignes: contenu.split('\n'), ext: '.js', binaire: false, executee: true, vendorise: false };
}

const FULL = "grist.ready({ requiredAccess: 'full' });\n";

function audit(contenu) {
  const ctx = { fichiers: [fichier(contenu)] };
  const constats = analyserAccesGrist(ctx);
  return { ctx, par: (regle) => constats.find((c) => c.regle === regle) };
}

const verdict = (c) => (c ? `${c.severite}/${c.confiance}` : 'rien');

test('C-GRIST-03 : une écriture par getTable(), un alias de table ou de docApi est une écriture, pas un privilège inutile', () => {
  const ecritures = [
    "const t = grist.getTable();\nasync function maj() { await t.update({ id: 1, fields: {} }); }",
    "async function f() { const table = await grist.getTable('T'); await table.create({ fields: {} }); }",
    'grist.getTable().destroy([1]);',
    "grist.getTable?.()?.upsert([]);",
    "const api = grist.docApi;\napi.applyUserActions([['UpdateRecord', 'T', 1, {}]]);",
    "const { docApi } = window.grist;\ndocApi.applyUserActions([]);",
  ];
  for (const code of ecritures) assert.equal(verdict(audit(FULL + code).par('C-GRIST-03')), 'majeur/certain', code);
});

test("C-GRIST-03 : le critique reste pour un widget qui ne fait que lire sa table liée, jamais quand l'usage dépasse ou échappe à la lecture", () => {
  assert.equal(verdict(audit(FULL + 'grist.onRecords((r) => r.length);').par('C-GRIST-03')), 'critique/certain');
  const c = audit(FULL + "grist.docApi.fetchTable('Autre');").par('C-GRIST-03');
  assert.equal(verdict(c), 'majeur/probable');
  assert.ok(!/read table/.test(c.remediation), "ne conseille pas de rétrograder un widget qui lit une autre table");
  assert.equal(verdict(audit(FULL + 'grist.docApi.getAccessToken({ readOnly: true });').par('C-GRIST-03')), 'majeur/probable');
  assert.equal(verdict(audit(FULL + 'function sauver(t) { t.update({}); }\nsauver(grist.getTable());').par('C-GRIST-03')), 'majeur/probable');
});

test("C-GRIST-01/02 : grist.ready appelé par déstructuration ou window.grist existe ; le niveau d'une constante est lu", () => {
  for (const code of ["const { ready } = grist;\nready({ requiredAccess: 'read table' });", "window.grist.ready({ requiredAccess: 'none' });"]) {
    const { par, ctx } = audit(code);
    assert.equal(par('C-GRIST-01'), undefined, code);
    assert.equal(par('C-GRIST-02'), undefined, code);
    assert.equal(ctx.usagesGrist.acces.length, 1, code);
  }
  for (const code of ["const NIVEAU = 'full';\ngrist.ready({ requiredAccess: NIVEAU });", "const options = { requiredAccess: 'full' };\ngrist.ready(options);"]) {
    const { par, ctx } = audit(`${code}\ngrist.selectedTable.update({});`);
    assert.equal(par('C-GRIST-02'), undefined, code);
    assert.equal(ctx.usagesGrist.acces[0].niveau, 'full', code);
    assert.equal(verdict(par('C-GRIST-03')), 'majeur/certain', code);
  }
});

test("C-GRIST-01/02 : ce qui manque reste dit, et un niveau calculé n'est pas dit « non déclaré »", () => {
  assert.equal(verdict(audit('console.info(1);').par('C-GRIST-01')), 'majeur/certain');
  assert.equal(audit('init(grist);').par('C-GRIST-01'), undefined, 'grist transmis : on ne sait pas');
  assert.equal(verdict(audit("grist.ready({ columns: ['A'] });").par('C-GRIST-02')), 'majeur/certain');
  assert.equal(verdict(audit('grist.ready({ requiredAccess: niveauDuReglage() });').par('C-GRIST-02')), 'majeur/probable');
});

test("C-GRIST-04 : les actions de structure sont lues dans l'action, pas dans les valeurs ; une action rangée dans une variable est vue", () => {
  const schema = [
    "grist.docApi.applyUserActions([['AddVisibleColumn', 'T', 'c', {}]]);",
    "grist.docApi.applyUserActions([['RenameColumn', 'T', 'a', 'b']]);",
    "const act = ['AddColumn', 'T', 'c', {}];\ngrist.docApi.applyUserActions([act]);",
    "const lot = [];\nlot.push(['RemoveTable', 'T']);\ngrist.docApi.applyUserActions(lot);",
    "grist.docApi.applyUserActions([['BulkUpdateRecord', '_grist_Tables_column', [1], { type: ['Text'] }]]);",
  ];
  for (const code of schema) assert.ok(audit(FULL + code).par('C-GRIST-04'), code);
  const donnees = [
    "grist.docApi.applyUserActions([['UpdateRecord', 'Notes', 1, { Titre: 'AddTable' }]]);",
    "grist.docApi.applyUserActions([['BulkAddRecord', 'Notes', [1, 2], { Titre: ['AddTable', 'RemoveColumn'] }]]);",
  ];
  for (const code of donnees) assert.equal(audit(FULL + code).par('C-GRIST-04'), undefined, code);
});

test("C-GRIST : un accesseur sans paramètre qui rend grist se lit comme grist (arrow, function, constante, getTable, docApi)", () => {
  const ECRIT = "api().docApi.applyUserActions([['AddTable', 'T', []]]);";
  const accesseurs = [
    `const api = () => window.grist;\napi().ready({ requiredAccess: 'full' });\n${ECRIT}`,
    `function api() { return window.grist; }\napi().ready({ requiredAccess: 'full' });\n${ECRIT}`,
    `const api = function () { return grist; };\napi().ready({ requiredAccess: 'full' });\n${ECRIT}`,
    `const api = () => { return globalThis.grist; };\napi().ready({ requiredAccess: 'full' });\n${ECRIT}`,
    `const api = () => grist;\nconst alias = api;\nalias().ready({ requiredAccess: 'full' });\nconst lancer = async () => (await api()).docApi.applyUserActions([['AddTable', 'T', []]]);`,
    `const doc = () => grist.docApi;\ngrist.ready({ requiredAccess: 'full' });\ndoc().applyUserActions([['AddTable', 'T', []]]);`,
    `const table = () => grist.getTable();\ngrist.ready({ requiredAccess: 'full' });\ntable().update({});`,
  ];
  for (const code of accesseurs) {
    const { par, ctx } = audit(code);
    assert.equal(ctx.usagesGrist.opaque, false, code);
    assert.equal(verdict(par('C-GRIST-03')), 'majeur/certain', code);
    assert.equal(par('C-GRIST-01'), undefined, code);
    assert.equal(par('C-GRIST-02'), undefined, code);
  }
  assert.deepEqual(audit(accesseurs[0]).ctx.usagesGrist.acces.map((a) => a.niveau), ['full']);
  assert.ok(audit(accesseurs[0]).par('C-GRIST-04'), 'l\'action de schéma passée par api() est lue');
  const lecture = audit("const api = () => window.grist;\napi().ready({ requiredAccess: 'read table' });").par('C-GRIST-03');
  assert.equal(lecture, undefined, 'read table : rien à dire sur full');
});

test("C-GRIST : un accesseur qui sort de sa position d'appel rend le widget opaque ; un accesseur jamais appelé n'est pas « grist jamais appelé » caché", () => {
  assert.equal(audit('const api = () => window.grist;\ninit(api);').par('C-GRIST-01'), undefined, "api transmis : on ne sait pas ce que l'autre en fait");
  assert.equal(audit('const api = () => window.grist;\nuse(api());').par('C-GRIST-01'), undefined, 'api() transmis : idem');
  assert.equal(audit('const api = () => window.grist;\napi.call(null);').par('C-GRIST-01'), undefined, 'api.call() : le suivi ne va pas plus loin, il le dit');
  assert.equal(verdict(audit('const api = () => window.grist;\nconsole.info(1);').par('C-GRIST-01')), 'majeur/certain', 'défini mais jamais appelé : grist.ready ne l\'est pas non plus');
});

test("C-GRIST-02 : un .ready({ requiredAccess }) dont le receveur ne remonte pas à grist est dit illisible (probable), jamais « grist.ready jamais appelé »", () => {
  const cas = [
    "const g = pick('gri' + 'st');\ng.ready({ requiredAccess: 'full' });",
    "const api = (x) => window.grist;\napi(1).ready({ requiredAccess: 'full' });",
    "const api = () => { log(); return window.grist; };\napi().ready({ requiredAccess: 'full' });",
    "class Port { constructor() { this.g = window.grist; } start() { this.g.ready({ requiredAccess: 'full' }); } }",
    "const options = { requiredAccess: 'full' };\nport.ready(options);",
  ];
  for (const code of cas) {
    const { par, ctx } = audit(code);
    assert.equal(verdict(par('C-GRIST-02')), 'majeur/probable', code);
    assert.equal(par('C-GRIST-01'), undefined, code);
    assert.equal(par('C-GRIST-03'), undefined, 'aucun niveau n\'est affirmé : rien ne s\'appuie sur une lecture qui n\'a pas eu lieu');
    assert.equal(ctx.usagesGrist.acces.length, 0, code);
  }
  assert.match(audit(cas[0]).par('C-GRIST-02').constat, /ne remonte pas à `grist`/);
});

test("C-GRIST-02 : un autre .ready() (sans requiredAccess) ne se prend pas pour celui de Grist", () => {
  assert.equal(verdict(audit('emitter.ready({ timeout: 3 });').par('C-GRIST-01')), 'majeur/certain');
  assert.equal(audit('emitter.ready({ timeout: 3 });').par('C-GRIST-02'), undefined);
  assert.equal(verdict(audit('$(document).ready(() => init());').par('C-GRIST-01')), 'majeur/certain');
  // Un appel lu et un appel non relié : le niveau lu reste affirmé, le non relié ne le contredit pas en silence.
  const { par } = audit("grist.ready({ requiredAccess: 'read table' });\nautre.ready({ requiredAccess: 'full' });");
  assert.equal(par('C-GRIST-02'), undefined, "un niveau est lu : pas de constat « illisible »");
});

test("C-GRIST-04 : une action de structure rangée dans une variable d'un autre fichier est localisée à l'appel, jamais à une ligne d'un fichier qui ne l'a pas", () => {
  const long = `${"// ligne\n".repeat(30)}const lot = [['AddTable', 'T', []]];\n`;
  const ctx = { fichiers: [fichier(long, 'actions.js'), fichier(`${FULL}grist.docApi.applyUserActions(lot);\ngrist.docApi.applyUserActions([['RemoveTable', 'U']]);`, 'port.js')] };
  const c = analyserAccesGrist(ctx).find((x) => x.regle === 'C-GRIST-04');
  const [venue, ecrite] = c.preuve.emplacements;
  assert.deepEqual([venue.fichier, venue.ligne], ['port.js', 2], "l'action est dans actions.js (ligne 31) : on donne l'appel, ligne 2 de port.js");
  assert.deepEqual([ecrite.fichier, ecrite.ligne], ['port.js', 3], "écrite dans l'appel : sa propre ligne");
});

test("C-GRIST-02/03 : `this.grist.ready({ requiredAccess })` se lit comme `grist.ready`, par `this.grist` ou `this.#grist`, directement ou rangé dans une variable", () => {
  for (const code of [
    "class Kit { constructor(grist) { this.grist = grist; } start() { this.grist.ready({ requiredAccess: 'full' }); } }",
    "class Kit { #grist = window.grist; start() { this.#grist.ready({ requiredAccess: 'full' }); } }",
    "class Kit { start() { const api = this.grist; api.ready({ requiredAccess: 'full' }); } }",
    "class Kit { start() { this.grist?.ready({ requiredAccess: 'full' }); } }",
  ]) {
    const { par, ctx } = audit(code);
    assert.equal(ctx.usagesGrist.acces[0]?.niveau, 'full', code);
    assert.equal(par('C-GRIST-02'), undefined, code);
    assert.ok(par('C-GRIST-03'), code);
  }
  // Ce que le widget en fait se lit aussi : une écriture par `this.grist` est une écriture.
  const ecrit = audit("class Kit { start() { this.grist.ready({ requiredAccess: 'full' }); this.grist.docApi.applyUserActions([['AddTable', 'T', []]]); } }");
  assert.equal(verdict(ecrit.par('C-GRIST-03')), 'majeur/certain');
  assert.ok(ecrit.par('C-GRIST-04'));
});

test("C-GRIST-02 : `this.grist.ready(options)` dont le niveau ne se lit pas est dit illisible, et sans niveau est dit non déclaré (lire de plus ne rend rien muet)", () => {
  assert.equal(verdict(audit('class Kit { start() { this.grist.ready(reglages()); } }').par('C-GRIST-02')), 'majeur/probable');
  assert.equal(verdict(audit("class Kit { start() { this.grist.ready({ columns: ['A'] }); } }").par('C-GRIST-02')), 'majeur/certain');
});

test("C-GRIST-02 : seul le nom `grist` est lu sur `this` ; un autre nom, un autre receveur ou une clé calculée restent « illisibles »", () => {
  for (const code of [
    "class Kit { constructor() { this.g = window.grist; } start() { this.g.ready({ requiredAccess: 'full' }); } }",
    "class Kit { start() { autre.grist.ready({ requiredAccess: 'full' }); } }",
    "class Kit { start() { this['gr' + 'ist'].ready({ requiredAccess: 'full' }); } }",
  ]) {
    const { par, ctx } = audit(code);
    assert.equal(verdict(par('C-GRIST-02')), 'majeur/probable', code);
    assert.equal(ctx.usagesGrist.acces.length, 0, code);
  }
});
