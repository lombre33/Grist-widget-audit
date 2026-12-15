// Le prompt d'audit par IA (docs/PROMPT-AUDIT-LLM.md) décrit le périmètre de l'outil et sa ligne de commande :
// ces essais le tiennent à jour. Une règle ajoutée ou retirée, une option renommée, un poids changé : le prompt le dit ou l'essai échoue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AXES, constat } from '../src/moteur/modele.js';
import { validerScenario } from '../src/runtime/scenario.js';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lire = (...p) => fs.readFileSync(path.join(RACINE, ...p), 'utf8');
const PROMPT = lire('docs', 'PROMPT-AUDIT-LLM.md');

function fichiersJs(dossier) {
  return fs.readdirSync(dossier, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dossier, e.name);
    return e.isDirectory() ? fichiersJs(p) : p.endsWith('.js') ? [p] : [];
  });
}

/** Les familles de règles posées par le code (`C-XSS` pour `C-XSS-03`) : les deux premiers segments de chaque identifiant `regle: '…'`. */
function famillesDuCode() {
  const familles = new Set();
  for (const f of fichiersJs(path.join(RACINE, 'src'))) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/regle:\s*'([A-G]-[A-Z]+)(?:-|')/g)) familles.add(m[1]);
  }
  return familles;
}

test('le prompt nomme chaque famille de règles du code, et aucune qui n\'existe plus', () => {
  const code = famillesDuCode();
  assert.ok(code.size > 40, `peu de familles lues dans src/ (${code.size}) : l'extraction est cassée`);
  const citees = new Set([...PROMPT.matchAll(/`([A-G]-[A-Z]+)`/g)].map((m) => m[1]));
  const absentes = [...code].filter((f) => !citees.has(f));
  const disparues = [...citees].filter((f) => !code.has(f));
  assert.deepEqual(absentes, [], `familles de règles que le prompt ne nomme pas : ${absentes.join(', ')}`);
  assert.deepEqual(disparues, [], `familles citées par le prompt que le code ne pose plus : ${disparues.join(', ')}`);
});

test('les poids d\'axes du prompt sont ceux du modèle', () => {
  for (const [code, axe] of Object.entries(AXES)) {
    const ligne = PROMPT.split('\n').find((l) => l.startsWith(`- ${code}, `));
    assert.ok(ligne, `le prompt n'a pas de ligne pour l'axe ${code}`);
    assert.ok(ligne.includes(`(${axe.poids})`) || ligne.includes(`poids ${axe.poids}`), `poids de l'axe ${code} : le modèle dit ${axe.poids}, la ligne du prompt : ${ligne.slice(0, 100)}`);
  }
});

test('chaque option de ligne de commande citée par le prompt existe dans bin/gwaudit.js', () => {
  const cli = lire('bin', 'gwaudit.js');
  const options = new Set([...PROMPT.matchAll(/(?<![-\w])--([a-z][a-z-]*)/g)].map((m) => m[1]));
  for (const requise of ['json', 'sortie', 'sans-reseau', 'sans-dynamique', 'grist-reel', 'scenario', 'verifier']) {
    assert.ok(options.has(requise), `le prompt ne cite plus --${requise}`);
  }
  for (const o of options) {
    assert.match(cli, new RegExp(`(?:flag|valeur)\\('${o}'|'--${o}'`), `--${o} est cité par le prompt, pas lu par bin/gwaudit.js`);
  }
});

test('les fichiers et les champs que le prompt cite existent', () => {
  for (const f of ['installer.cmd', 'bin/gwaudit.js', 'docs/PROMPT-ATTAQUANT-LLM.md', 'docs/METHODOLOGIE.md']) {
    assert.ok(PROMPT.includes(f) || PROMPT.includes(f.replace(/\//g, '\\')), `le prompt ne cite plus ${f}`);
    assert.ok(fs.existsSync(path.join(RACINE, f)), `${f} est cité par le prompt et n'existe pas`);
  }
  // Les champs de rapport.json lus à l'étape 3, tels que l'export les écrit.
  const json = lire('src', 'rapport', 'json.js');
  for (const champ of ['verdict', 'motif', 'scoreGlobal', 'bloquants', 'axesNonExecutes', 'axesPartiels', 'axesEmpeches', 'roadmap', 'axes']) {
    assert.ok(PROMPT.includes(`\`${champ}`), `le prompt ne nomme plus le champ ${champ}`);
    assert.ok(new RegExp(`\\b${champ}\\b`).test(json), `${champ} est cité par le prompt, absent de src/rapport/json.js`);
  }
  // Les champs d'un constat.
  const c = constat({ regle: 'X-TEST-01', axe: 'C', titre: 't', severite: 'majeur', constat: 'c' });
  for (const champ of ['regle', 'severite', 'bloquant', 'confiance', 'fichier', 'ligne', 'constat', 'impact', 'remediation']) {
    assert.ok(champ in c, `le champ ${champ} n'existe plus dans un constat`);
    assert.ok(PROMPT.includes(`\`${champ}\``), `le prompt ne nomme plus le champ ${champ}`);
  }
  // Les trois verdicts que le prompt demande à l'IA de rendre sont ceux de l'outil.
  const notation = lire('src', 'moteur', 'notation.js');
  for (const v of ['NON CONFORME', 'CONFORME SOUS RÉSERVE', 'CONFORME']) {
    assert.ok(PROMPT.includes(v) && notation.includes(`'${v}'`), `verdict ${v} : absent du prompt ou de la notation`);
  }
});

test('la simulation est une option éteinte par défaut, et son exemple de scénario est accepté par l\'outil', () => {
  assert.match(PROMPT, /^- SIMULATION = non\b/m, 'le prompt doit livrer SIMULATION = non');
  assert.ok(PROMPT.includes('ÉTAPE 2bis. SIMULATION (OPTION'), "l'étape 2bis n'est plus présentée comme une option");
  const ligne = PROMPT.split('\n').find((l) => l.startsWith('{"tableId"'));
  assert.ok(ligne, "le prompt n'a plus d'exemple de scénario sur une ligne");
  const scenario = validerScenario(JSON.parse(ligne));
  assert.ok(Object.keys(scenario.colonnes).length >= 2);
});
