/**
 * Un lien GitHub vers un dossier d'un dépôt (`https://github.com/<compte>/<dépôt>/tree/<branche>/<dossier>`) : cloner le dépôt à la branche du lien,
 * et n'auditer que ce dossier.
 *
 * Git ne connaît pas ces adresses : cloner le lien tel quel donne « repository not found ». Le lien ne dit pas où finit la branche et où commence le
 * dossier (`feature/x/projects/w` : la branche est `feature`, `feature/x` ou `feature/x/projects` ?) : on lit les branches et les étiquettes du dépôt
 * (`git ls-remote`) et on retient la plus longue qui commence le lien. Le clone est léger (un seul commit de la branche) ; le dossier est ensuite
 * cherché dans le clone, et nulle part ailleurs : le dépôt est une donnée hostile, un lien symbolique ne doit pas faire sortir l'audit du clone.
 *
 * Ce module ne valide pas l'hôte (SSRF) : l'appelant l'a fait sur le lien entier avant, et ici seul `https://github.com` est lu.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { neutraliser } from '../moteur/texte-du-widget.js';

/** Un lien refusé ou un dossier introuvable : une cible qui ne convient pas, non une panne de l'outil. */
export class LienRefuse extends Error {}

const LIEN = /^https:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tree(?:\/([^?#]*))?(?:[?#].*)?$/i;
const OPTIONS_GIT = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 };
const DELAI_LISTE = 60_000;
const DELAI_CLONE = 120_000;
const A_MONTRER = 10;

const dire = (texte) => neutraliser(String(texte));

/**
 * Pourquoi `git clone` (ou `git ls-remote`) a échoué, dit sans la pile de Node : délai, ou dernières lignes de git.
 * @param {string} cible l'adresse que git a reçue
 * @param {*} e l'erreur de `execFileSync`
 */
export function expliquerEchecClonage(cible, e) {
  const sortieGit = String(e?.stderr ?? '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  const dernieres = sortieGit.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' | ');
  if (e?.killed || e?.signal === 'SIGTERM' || e?.code === 'ETIMEDOUT') return `le clonage de ${cible} n'a pas abouti dans le délai de ${DELAI_CLONE / 1000} s.`;
  return `le clonage de ${cible} a échoué (git a rendu le code ${e?.status ?? 'inconnu'})${dernieres ? ` : ${dernieres}` : ''}`;
}

/**
 * Lit un lien de dossier GitHub. `null` : ce n'est pas un lien de ce genre (l'adresse suit son cours : clonée telle quelle).
 * Lève `LienRefuse` quand c'en est un dont le chemin est inutilisable (`..`, séparateur caché par un `%2F`, rien après `/tree/`).
 * @returns {?{depot: string, segments: string[]}} `depot` : l'adresse à cloner ; `segments` : ce qui suit `/tree/` (branche puis dossier), décodé
 */
export function lireLienDeDossier(cible) {
  const m = LIEN.exec(cible);
  if (!m) return null;
  const segments = (m[3] ?? '').split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { throw new LienRefuse(`le lien contient un chemin mal formé (« ${dire(s)} »).`); }
  });
  if (!segments.length) throw new LienRefuse("le lien /tree/ ne nomme aucune branche : attendu https://github.com/<compte>/<dépôt>/tree/<branche>/<dossier>.");
  for (const s of segments) {
    if (s === '.' || s === '..' || /[\\/\0]/.test(s)) throw new LienRefuse(`le chemin du lien est refusé (« ${dire(s)} ») : il ne peut ni remonter d'un dossier ni contenir de séparateur caché.`);
  }
  return { depot: `https://github.com/${m[1]}/${m[2]}`, segments };
}

/** Les branches et les étiquettes que `git ls-remote --heads --tags` a listées. */
export function nomsDeRefs(sortie) {
  const branches = new Set();
  const etiquettes = new Set();
  for (const ligne of String(sortie).split('\n')) {
    const m = /^[0-9a-f]{40,64}\trefs\/(heads|tags)\/(.+?)(\^\{\})?$/.exec(ligne.trim());
    if (m) (m[1] === 'heads' ? branches : etiquettes).add(m[2]);
  }
  return { branches, etiquettes };
}

/**
 * Où finit la branche : la plus longue suite de segments, depuis le début, qui nomme une branche ou une étiquette ; le reste est le dossier.
 * @returns {?{branche: string, chemin: string[]}}
 */
export function choisirBrancheEtChemin(segments, { branches, etiquettes }) {
  for (let k = segments.length; k >= 1; k--) {
    const nom = segments.slice(0, k).join('/');
    if (branches.has(nom) || etiquettes.has(nom)) return { branche: nom, chemin: segments.slice(k) };
  }
  return null;
}

const dedans = (base, cible) => {
  const rel = path.relative(base, cible);
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
};

/** Les sous-dossiers de `dossier` (réel, dans le clone), pour dire à celui qui s'est trompé de chemin ce qui existe. */
function sousDossiersDe(base, dossier) {
  try {
    if (!dedans(base, fs.realpathSync(dossier))) return [];
    return fs.readdirSync(dossier, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== '.git').map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/**
 * Le dossier du lien dans le clone. Introuvable, fichier, ou lien symbolique qui sort du clone : refus net.
 * @param {string} dest le clone
 * @param {string[]} chemin le dossier, segment par segment (vide : tout le dépôt)
 * @returns {string} le chemin réel du dossier
 */
export function localiserDossier(dest, chemin, { depot = '', branche = '' } = {}) {
  const base = fs.realpathSync(dest);
  const nom = chemin.join('/');
  const ou = `dans la branche « ${dire(branche)} »${depot ? ` de ${depot}` : ''}`;
  let reel;
  try {
    reel = fs.realpathSync(path.join(base, ...chemin));
  } catch {
    // Le plus profond dossier du chemin qui existe, et ce qu'il contient.
    for (let k = chemin.length - 1; k >= 0; k--) {
      const voisins = sousDossiersDe(base, path.join(base, ...chemin.slice(0, k)));
      if (!voisins.length && k > 0) continue;
      const montres = voisins.slice(0, A_MONTRER).map(dire).join(', ');
      const lieu = k === 0 ? 'La racine du dépôt' : `« ${dire(chemin.slice(0, k).join('/'))} »`;
      throw new LienRefuse(`le dossier « ${dire(nom)} » n'existe pas ${ou}.${voisins.length ? ` ${lieu} contient les dossiers : ${montres}${voisins.length > A_MONTRER ? ', …' : ''}.` : ''}`);
    }
    throw new LienRefuse(`le dossier « ${dire(nom)} » n'existe pas ${ou}.`);
  }
  if (!dedans(base, reel)) throw new LienRefuse(`le dossier « ${dire(nom)} » est un lien symbolique qui sort du dépôt cloné : refusé.`);
  if (!fs.statSync(reel).isDirectory()) throw new LienRefuse(`« ${dire(nom)} » est un fichier, non un dossier : donner le lien du dossier qui le contient.`);
  return reel;
}

/** Les dossiers du clone qui contiennent `dossier`, du plus proche à la racine du clone comprise (vide si `dossier` est la racine). */
export function dossiersParents(dest, dossier) {
  const base = fs.realpathSync(dest);
  const liste = [];
  for (let d = path.dirname(dossier); dedans(base, d); d = path.dirname(d)) {
    liste.push(d);
    if (d === base || d === path.dirname(d)) break;
  }
  return liste;
}

/**
 * Clone le dépôt du lien à la branche du lien (un seul commit) dans `dest` (un dossier vide) et rend le dossier à auditer.
 * @param {{depot: string, segments: string[]}} lien ce que `lireLienDeDossier` a rendu (les tests y mettent un dépôt local)
 * @returns {{racine: string, branche: string, chemin: string[], parents: string[]}} `racine` : le dossier du lien dans le clone ; `parents` : les dossiers qui le contiennent dans le clone
 */
export function clonerLeDossier({ depot, segments }, dest) {
  const git = (args, delai) => execFileSync('git', args, { ...OPTIONS_GIT, timeout: delai });
  let liste;
  try {
    liste = git(['ls-remote', '--heads', '--tags', '--', depot], DELAI_LISTE);
  } catch (e) {
    if (e?.code === 'ENOENT') throw e; // git absent : une panne d'installation, pas une cible refusée
    throw new LienRefuse(expliquerEchecClonage(depot, e));
  }
  const refs = nomsDeRefs(liste);
  const choix = choisirBrancheEtChemin(segments, refs);
  if (!choix) {
    if (/^[0-9a-f]{40}$/i.test(segments[0])) throw new LienRefuse('un lien vers un commit (…/tree/<empreinte du commit>/…) n\'est pas pris en charge : donner le lien de la branche ou de l\'étiquette.');
    const habituelle = (b) => b === 'main' || b === 'master';
    const branches = [...refs.branches].sort((a, b) => Number(habituelle(b)) - Number(habituelle(a)) || a.localeCompare(b));
    throw new LienRefuse(`aucune branche ni étiquette de ${depot} ne commence le lien « ${dire(segments.join('/'))} ».${branches.length ? ` Branches : ${branches.slice(0, A_MONTRER).map(dire).join(', ')}${branches.length > A_MONTRER ? ', …' : ''}.` : ''}`);
  }
  try {
    // `--branch=` collé à sa valeur : un nom de branche ne peut pas passer pour une option.
    git(['clone', '--depth', '1', `--branch=${choix.branche}`, '--', depot, dest], DELAI_CLONE);
  } catch (e) {
    if (e?.code === 'ENOENT') throw e;
    throw new LienRefuse(expliquerEchecClonage(depot, e));
  }
  const racine = localiserDossier(dest, choix.chemin, { depot, branche: choix.branche });
  return { racine, branche: choix.branche, chemin: choix.chemin, parents: dossiersParents(dest, racine) };
}
