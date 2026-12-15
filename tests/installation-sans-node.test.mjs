// Installation sur un poste Windows sans Node.js (installer.cmd, scripts/installer.ps1, lancer-interface.cmd).
// Le déroulement réel (téléchargement, empreinte, extraction, npm ci, Chromium, lanceur) se joue sur un vrai Windows :
// .github/workflows/installation.yml. Ici : ce qui se vérifie sans réseau ni PowerShell.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lire = (...chemin) => fs.readFileSync(path.join(RACINE, ...chemin), 'utf8');
const ps1 = lire('scripts', 'installer.ps1');
const valeur = (nom) => ps1.match(new RegExp(`^\\$${nom} = '([^']+)'`, 'm'))?.[1];

test("installer : le Node.js portable est épinglé (version assez récente, empreinte SHA-256, zip win-x64 de nodejs.org)", () => {
  const version = valeur('NodeVersion');
  assert.match(version, /^v\d+\.\d+\.\d+$/);
  const minimum = Number(JSON.parse(lire('package.json')).engines.node.match(/\d+/)[0]);
  assert.ok(Number(version.match(/^v(\d+)/)[1]) >= minimum, `le Node.js portable doit répondre à engines.node (${minimum} ou plus)`);
  assert.match(valeur('NodeSha256'), /^[0-9a-f]{64}$/);
  // Le nom du zip et l'adresse se composent de la version épinglée : on ne peut pas changer l'une sans l'autre.
  assert.ok(ps1.includes('$NodeZip = "node-$NodeVersion-win-x64.zip"'));
  assert.ok(ps1.includes('$NodeUrl = "https://nodejs.org/dist/$NodeVersion/$NodeZip"'));
});

test("installer : l'empreinte est comparée avant l'extraction, et un fichier à l'empreinte différente est supprimé et refusé", () => {
  const verification = ps1.indexOf('$empreinte = Empreinte-Sha256');
  const extraction = ps1.indexOf('ExtractToDirectory');
  assert.ok(verification > 0 && extraction > verification, "l'empreinte se lit avant toute extraction");
  const refus = ps1.slice(ps1.indexOf('if ($empreinte -ne $NodeSha256)'), extraction);
  assert.match(refus, /Remove-Item[^\n]*\$zip[^\n]*\n\s*throw/, 'le fichier refusé est supprimé puis une erreur est levée');
});

test("installer : npm et Playwright sont lancés par node lui-même (pas de npm.cmd ni npm.ps1 en premier choix), et le script reste en ASCII", () => {
  assert.match(ps1, /Lancer \$node @\(\$npmCli, 'ci'/);
  assert.match(ps1, /Lancer \$node @\(\$cliPlaywright, 'install', 'chromium'\)/);
  for (const fichier of [['installer.cmd'], ['scripts', 'installer.ps1'], ['lancer-interface.cmd']]) {
    assert.doesNotMatch(lire(...fichier), /[^\x00-\x7F]/, `${fichier.join('/')} : un caractère hors ASCII s'afficherait de travers dans la console Windows`);
  }
  // Le .cmd lit le .ps1 comme un bloc : `-File` serait refusé par une politique d'exécution imposée au poste.
  const cmd = lire('installer.cmd');
  assert.match(cmd, /ScriptBlock\]::Create\(\[IO\.File\]::ReadAllText\(/);
  assert.doesNotMatch(cmd, /-File\b/);
});

test("lanceur : le Node.js portable passe en tête du PATH avant la recherche de node ; les messages renvoient vers installer.cmd ; .outils n'est pas versionné", () => {
  const lanceur = lire('lancer-interface.cmd');
  const portable = lanceur.indexOf('if exist ".outils\\node\\node.exe" set "PATH=%~dp0.outils\\node;%PATH%"');
  assert.ok(portable > 0, 'le dossier du Node.js portable est ajouté au PATH quand il existe');
  assert.ok(portable < lanceur.indexOf('where node'), "avant la recherche de node");
  assert.match(lanceur.slice(lanceur.indexOf(':sansnode')), /installer\.cmd/);
  assert.match(lanceur.slice(lanceur.indexOf(':sansdependances')), /installer\.cmd/);
  assert.ok(lire('.gitignore').split(/\r?\n/).includes('.outils/'), ".outils/ (Node.js portable, plusieurs dizaines de Mio) n'entre pas dans git");
});
