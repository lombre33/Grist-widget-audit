/**
 * Axe C — Sécurité applicative, analyse statique (point de vue RSSI).
 *
 * Modèle de menace retenu pour un widget Grist :
 * un widget est une page web tierce chargée dans une iframe de la page du
 * document, à laquelle l'agent accorde un niveau d'accès (`none`,
 * `read table`, `full`). Avec `full`, le widget lit ET écrit l'intégralité du
 * document via `grist.docApi`. Le risque dominant n'est donc pas la
 * compromission du widget par un tiers : c'est le widget lui-même, qui
 * dispose légitimement des données et peut les faire sortir — volontairement,
 * ou parce qu'une dépendance CDN a été compromise.
 *
 * D'où l'ordre des priorités : sortie de données > privilège excessif >
 * injection > stockage hors Grist > le reste.
 */
import path from 'node:path';
import * as acornWalk from 'acorn-walk';
import { constat } from '../moteur/modele.js';
import { pourChaqueUniteJs, nomPointe, chaineLitterale, estDynamique, extraireImportMaps, parser, syntaxeDeModule, colonneDans } from '../moteur/analyse-js.js';
import { importsDistants, raisonsEntreeNonProtegee } from '../contexte/imports-distants.js';
import { lirePage, integriteProtege, urlDe, urlDeCarte, mentionDe } from '../moteur/page-html.js';
import { nomFinal, plierLitteraux, decoderAtobLitteral, decoderFromCharCodeLitteral, coercerLitteralNonChaine, prefixeConcatenationLitteral, classifierSourceWorker, extraireCodeLitteralWorker } from '../moteur/litteraux.js';
import { lireFeuille, nouveauBudgetCss, LIMITES_CSS } from '../moteur/css.js';
import { numeroLigne } from '../moteur/lignes.js';
import { analyserSecrets } from './c-secrets.js';
import { analyserHistorique } from './c-historique.js';
import { analyserInvisibles } from './c-invisibles.js';
import { analyserRelecteur } from './c-relecteur.js';
import { estGrist, documentGristVise } from '../contexte/hotes-grist.js';
import { analyserAccesGrist } from './c-grist.js';
import { analyserHtmlDeFrameworks } from './c-xss-frameworks.js';
import { preuveDeChargement } from '../moteur/bibliotheque.js';
import { nomSousAlias, aliasDesGlobales, elementsCrees, nomLieDansLeWidget, declarationsDe, baliseCreee, texteDe } from '../moteur/alias-globales.js';
import { methodesPriveesDuWidget, estMethodePriveeDuWidget } from '../moteur/methodes-privees.js';

export { analyserAccesGrist };

const REF_ANSSI = 'ANSSI — Recommandations pour la sécurisation des sites web';
const REF_GUIDE = 'Guide de contribution Grist.Gouv — « Safe : no requests to undocumented external services »';

function hote(url) {
  try { return new URL(url, 'https://widget.local/').hostname; } catch { return null; }
}
const estLocal = (h) => !h || h === 'widget.local' || h === 'localhost' || h === '127.0.0.1';
/** Une adresse écrite en entier (un schéma ou `//`) : relative, elle se lit contre le widget ; absolue, `localhost` désigne le poste de qui ouvre la page. */
const estAbsolue = (url) => typeof url === 'string' && /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url);
/** Le poste de qui ouvre le widget : `localhost`, le bouclage IPv4 (127.0.0.0/8) et IPv6, `0.0.0.0`. Un sous-domaine (`api.localhost`) reste jugé comme avant, un hôte nommé. */
const estPosteLocal = (h) => typeof h === 'string' && /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1?\]|0\.0\.0\.0)$/i.test(h);
/** Des relais publics qui font passer une requête par un inconnu pour contourner CORS : domaine exact ou sous-domaine. */
const PROXYS_CORS = ['corsproxy.io', 'allorigins.win', 'cors-anywhere.herokuapp.com', 'thingproxy.freeboard.io', 'cors.bridged.cc', 'crossorigin.me', 'yacdn.org', 'cors.eu.org', 'cors.sh'];
const estProxyCors = (h) => typeof h === 'string' && PROXYS_CORS.some((d) => h === d || h.endsWith(`.${d}`));

/** Mémorise un hôte externe réellement contacté, pour le contrôle croisé « documenté dans le README » de l'axe B (B-DOC-04). */
function enregistrerDestination(ctx, h) {
  if (!h) return;
  (ctx.destinationsExternes ?? (ctx.destinationsExternes = new Set())).add(h);
}

// ---------------------------------------------------------------------------
// C-EXFIL — sortie de données hors du périmètre
// ---------------------------------------------------------------------------

const DESTINATION_CALCULEE = '(URL calculée)';

/**
 * La destination d'un appel réseau : l'adresse quand elle se lit en entier, un littéral ou une concaténation de
 * littéraux (`'https://a' + '.org/x'` est l'adresse `https://a.org/x`, pas une inconnue), sinon une destination
 * calculée, que l'axe D tranche en observant la requête.
 */
function destination(noeud) {
  const url = plierLitteraux(noeud);
  return url === null ? { cible: DESTINATION_CALCULEE, dynamique: estDynamique(noeud) } : { cible: url, dynamique: false };
}

/** C-EXFIL-08 : une requête vers un document précis de l'API Grist, dont l'identifiant est écrit dans le code (voir `documentGristVise`). */
function constatDocumentGrist({ unite, ligne, canal, h, document, cible }) {
  return constat({
    regle: 'C-EXFIL-08', axe: 'C', severite: 'majeur', confiance: 'probable',
    titre: `Requête vers un document Grist précis, écrit dans le code : ${document}`,
    fichier: unite.chemin, ligne, extrait: cible,
    constat: `Le widget émet une requête ${canal} vers le document \`${document}\` de \`${h}\`, dont l'identifiant est écrit dans le code.`,
    impact: "Le document que l'agent a ouvert ne se connaît qu'à l'exécution, par l'adresse que renvoie `grist.docApi.getAccessToken()`. Un identifiant écrit dans le code désigne un autre document, celui de l'auteur ou un document public : ce que le widget y envoie sort du document de l'agent sans passer pour un hôte tiers, puisque l'hôte est celui de Grist.",
    remediation: "Viser le document ouvert par la `baseUrl` de `getAccessToken()`. Si un autre document est voulu, documenter dans le README lequel, pourquoi, et qui en contrôle l'accès.",
    referentiels: [REF_GUIDE, 'RGPD art. 5 (minimisation)'],
  });
}

/**
 * C-EXFIL-09 : le code appelle une adresse du poste de qui ouvre le widget (`http://localhost:11434/…`). Le plus souvent un reste de développement ; c'est aussi
 * la manière dont un widget sonde les services locaux de l'agent. Jamais bloquant : un service local voulu (un modèle d'IA, un serveur MCP) s'écrit ainsi.
 * Majeur seulement quand c'est du code qu'on charge de là, que tout programme qui écoute sur ce port peut remplacer.
 */
function constatPosteLocal({ unite, ligne, canal, h, cible, chargeDuCode }) {
  return constat({
    regle: 'C-EXFIL-09', axe: 'C', severite: chargeDuCode ? 'majeur' : 'mineur', bloquant: false, confiance: 'certain',
    titre: `Appel vers un service du poste local (${h}) : ${canal}`,
    fichier: unite.chemin, ligne, extrait: String(cible).slice(0, 200),
    constat: `Le code appelle \`${String(cible).slice(0, 120)}\` (${canal}) : une adresse du poste de qui ouvre le widget (\`${h}\`), et non un serveur partagé.`,
    impact: chargeDuCode
      ? "Du code chargé depuis un serveur local s'exécute avec tous les privilèges du widget : quiconque contrôle ce port sur le poste de l'agent (un serveur de développement, un autre programme) contrôle le widget."
      : "Chez chaque personne qui ouvre le widget, cet appel vise un service de son propre poste, non le vôtre : si rien n'écoute, l'appel échoue ; si quelque chose répond (un modèle d'IA local, une base, une interface d'administration), ses données entrent dans le widget. C'est le plus souvent un reste de développement, et c'est aussi ainsi qu'un widget sonde les services locaux de l'agent.",
    remediation: "Retirer l'appel. Si un service local est voulu (un modèle d'IA ou un serveur MCP sur le poste), le dire dans le README : l'audit le signale, il ne le tient pas pour une fuite.",
    referentiels: [REF_GUIDE, 'OWASP Top 10 A10:2021 — SSRF / flux sortants'],
    preuve: { hote: h, canal, absolue: true },
  });
}

/** C-EXFIL-10 : l'appel passe par un relais CORS public. Une information : l'appel est déjà signalé comme service externe (C-EXFIL-01). */
function constatProxyCors({ unite, ligne, canal, h, cible }) {
  return constat({
    regle: 'C-EXFIL-10', axe: 'C', severite: 'info', bloquant: false, confiance: 'certain',
    titre: `Appel par un relais CORS public : ${h}`,
    fichier: unite.chemin, ligne, extrait: String(cible).slice(0, 200),
    constat: `L'appel (${canal}) passe par \`${h}\`, un relais public qui contourne CORS : l'adresse réellement visée se lit dans la requête, et c'est le relais qui parle au service.`,
    impact: "Un relais public voit tout ce qui passe (adresse, paramètres, réponse) et peut modifier la réponse que le widget reçoit : ce que le widget fait de cette réponse (affichage, `innerHTML`, `eval`) est alors à la merci d'un inconnu. Il peut aussi disparaître, ou être racheté.",
    remediation: "Appeler le service directement s'il autorise CORS, ou héberger soi-même le relais ; documenter dans le README ce qui y transite.",
    referentiels: [REF_GUIDE, 'OWASP Top 10 A10:2021 — SSRF / flux sortants'],
    preuve: { hote: h, canal, relais: 'cors-public' },
  });
}

const GLOBALES_DE_TETE = /^(?:window|self|globalThis)\./;

/** Vrai si l'expression n'écrit aucun morceau de texte (`table`, `this.nom`, `lignes[i].id`) : ni littéral, ni gabarit. Une adresse dont le code écrit une partie (`'https://x/' + id`) n'en est pas une. */
function sansTexteEcrit(noeud) {
  let ecrit = false;
  acornWalk.simple(noeud, {
    Literal(l) { if (typeof l.value === 'string' || l.regex) ecrit = true; },
    TemplateElement(q) { if (q.value.cooked !== '') ecrit = true; },
  });
  return !ecrit;
}

/** Appels réseau sortants dans le code JavaScript exécuté. */
export function analyserSortiesReseau(ctx) {
  const constats = [];
  const vus = new Set();
  const estMethodePrivee = methodesPriveesDuWidget(ctx);
  /** Le nom pointé d'un appelé, l'alias d'une API remis sous son nom : `f(url)` après `const f = fetch` se lit `fetch`. */
  const sousAlias = nomSousAlias(ctx);
  const nomDeAppele = (callee) => sousAlias(callee) || '';

  /** `protection` : pour un module chargé par son adresse, ce que `importsDistants` dit de l'empreinte qui le protège (fonction, calculée seulement si le constat est émis). */
  const signaler = ({ unite, ligne, canal, cible, dynamique, protection = null }) => {
    const h = hote(cible);
    if (!dynamique && estPosteLocal(h) && estAbsolue(cible)) {   // une adresse locale écrite en entier : le poste de qui ouvre le widget, non le widget
      const clePoste = `poste:${unite.chemin}:${ligne}:${canal}:${cible}`;
      if (!vus.has(clePoste)) { vus.add(clePoste); constats.push(constatPosteLocal({ unite, ligne, canal, h, cible, chargeDuCode: CANAUX_DE_CODE.has(canal) || canal === 'importScripts()' })); }
      return;
    }
    if (estLocal(h) && !dynamique) return;                 // requête sur soi-même
    if (estGrist(h)) {                                     // API Grist : hors périmètre de ce constat, sauf un document précis écrit dans le code
      const document = documentGristVise(cible);
      const cleDocument = `grist:${unite.chemin}:${ligne}:${canal}:${cible}`;
      if (document && !vus.has(cleDocument)) { vus.add(cleDocument); constats.push(constatDocumentGrist({ unite, ligne, canal, h, document, cible })); }
      return;
    }
    // `cible` fait partie de la clé : `importScripts('./a.js', 'https://x')`
    // signale les deux arguments sur le même nœud, avec le même `canal` —
    // sans elle, le second argument serait pris pour un doublon du premier.
    const cle = `${unite.chemin}:${ligne}:${canal}:${cible}`;
    if (vus.has(cle)) return;
    vus.add(cle);
    if (!dynamique) enregistrerDestination(ctx, h);

    const chargeDuCode = CANAUX_DE_CODE.has(canal);
    // Un module chargé par son adresse est figé quand la clé `integrity` d'une import map de la page le couvre : c'est le même verdict que E-DEP-01
    // (`importsDistants`), majeur alors, jamais quand un worker l'exécute ou que la carte est lue après le script qui le charge.
    const { sri, raisons, obstacle } = chargeDuCode && protection ? protection() : { sri: false, raisons: [], obstacle: null };
    const bloquant = !dynamique && !sri;
    constats.push(constat({
      regle: dynamique ? 'C-EXFIL-02' : 'C-EXFIL-01', axe: 'C',
      // Une destination littérale externe est un fait : elle bloque.
      // Une destination calculée n'est qu'une question ouverte, que l'axe D
      // tranche en capturant le trafic réellement émis. La marquer bloquante
      // reviendrait à condamner sur une hypothèse — et à apprendre au
      // lecteur à ignorer les constats bloquants.
      // Du code tiers figé par une empreinte n'est plus du code que le tiers peut changer : majeur.
      severite: dynamique || sri ? 'majeur' : 'critique', bloquant,
      confiance: dynamique ? 'a_verifier' : 'certain',
      titre: dynamique
        ? `Requête réseau sortante vers une destination calculée à l'exécution (${canal})`
        : `Requête réseau sortante vers un service externe : ${h}`,
      fichier: unite.chemin, ligne,
      extrait: cible ? String(cible).slice(0, 200) : canal,
      constat: dynamique
        ? `Le code construit l'URL de destination à l'exécution : la lecture du code seule ne permet pas de savoir vers où part la requête.`
        : chargeDuCode
          ? `Le widget charge et exécute du code depuis \`${h}\` (${canal}), un service extérieur à l'instance Grist${sri ? " ; l'empreinte de la clé `integrity` d'une import map de la page fige ce code, un remplacement est refusé par le navigateur." : raisons.length ? ` — non protégé : ${raisons.join(', ')}.` : '.'}`
          : `Le widget émet une requête ${canal} vers \`${h}\`, un service extérieur à l'instance Grist.`,
      impact: chargeDuCode
        ? sri
          ? "Un module tiers s'exécute avec tous les privilèges du widget, donc avec l'accès que l'agent a accordé au document. Son contenu est figé par l'empreinte de l'import map, mais le service qui l'héberge voit chaque chargement (adresse IP, navigateur de l'agent) et son indisponibilité casse le widget."
          : "Un module tiers s'exécute avec tous les privilèges du widget, donc avec l'accès que l'agent a accordé au document. Si ce domaine est compromis ou remplacé, le document entier l'est aussi : c'est le scénario type d'attaque par la chaîne d'approvisionnement."
        : "Le widget a accès aux données du document. Toute requête sortante est un canal de sortie possible pour ces données, y compris à l'insu de l'agent. C'est le point qu'un RSSI regarde en premier, et le guide de contribution l'interdit explicitement pour les services non documentés.",
      remediation: dynamique
        ? "Restreindre la destination à une liste blanche de constantes, et documenter dans le README la liste exhaustive des hôtes appelés. L'axe D capture le trafic réellement émis et confirmera ou lèvera ce constat."
        : chargeDuCode
          ? obstacle === 'worker'
            ? "Héberger le module dans le dépôt (vendoring) et l'importer en relatif : dans un worker, l'empreinte d'une import map ne s'applique pas. Documenter le domaine dans le README si l'import distant est conservé."
            : "Héberger le module dans le dépôt (vendoring) et l'importer en relatif. Si l'import distant est réellement nécessaire, le déclarer dans une import map avec `integrity`, et documenter le domaine dans le README."
          : `Supprimer l'appel, ou documenter dans le README ce qui est envoyé à \`${h}\`, pourquoi, et sur quelle base juridique (RGPD) si des données personnelles transitent. Un hébergement sur instance officielle suppose une validation explicite de ce flux.`,
      referentiels: [REF_GUIDE, 'RGPD art. 5 (minimisation)', 'OWASP Top 10 A10:2021 — SSRF / flux sortants'],
      ...(chargeDuCode && !dynamique ? { preuve: preuveDeChargement(cible) } : {}),
    }));
    if (!dynamique && estProxyCors(h)) constats.push(constatProxyCors({ unite, ligne, canal, h, cible }));
  };

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    const appelDe = (n, canal, arg) => signaler({ unite, ligne: ligneDe(n), canal, ...destination(arg) });

    walk.simple(ast, {
      CallExpression(n) {
        // `fetch.call(window, url)` et `fetch.apply(null, [url])` : même appel, les arguments décalés.
        const indirect = /^(.*)\.(call|apply)$/.exec(nomDeAppele(n.callee));
        // `this.#fetch(table)` où `#fetch` est une méthode privée du widget n'est pas l'API du navigateur : ce que sa destination a de calculé (un nom, sans rien d'écrit) ne dit rien,
        // le `fetch(…)` que son corps contient est vu à sa place. Une destination dont le code écrit une partie, ou un littéral, reste lue comme avant.
        const methodeDuWidget = estMethodePriveeDuWidget(indirect ? n.callee.object : n.callee, estMethodePrivee);
        const appel = (nd, canal, arg) => {
          if (methodeDuWidget && arg && destination(arg).dynamique && sansTexteEcrit(arg)) return;
          appelDe(nd, canal, arg);
        };
        const nom = indirect ? indirect[1] : nomDeAppele(n.callee);
        const args = !indirect ? n.arguments : indirect[2] === 'call' ? n.arguments.slice(1) : n.arguments[1]?.type === 'ArrayExpression' ? n.arguments[1].elements : [];
        if (/(^|\.)fetch$/.test(nom)) appel(n, 'fetch()', args[0]);
        // Une bibliothèque d'appel réseau par son nom usuel : `$.get(url)`, `jQuery.ajax({ url })`, `axios.post(url)`.
        const [objet, methode, ...reste] = nom.replace(GLOBALES_DE_TETE, '').split('.');
        const requete = METHODES_DE_BIBLIOTHEQUE[objet]?.includes(methode) && !reste.length ? urlDeLaRequete(args[0]) : null;
        if (requete) appel(n, `${objet}.${methode}()`, requete);
        if (/\.open$/.test(nom) && args.length >= 2) appel(n, 'XMLHttpRequest', args[1]);
        if (/sendBeacon$/.test(nom)) appel(n, 'navigator.sendBeacon()', args[0]);
        if (/importScripts$/.test(nom)) {
          // `importScripts(a, b, c)` charge TOUS ses arguments, pas seulement
          // le premier — un seul appel avec une source sûre en tête et une
          // source externe en second argument échappait entièrement à ce
          // constat avant cette boucle.
          for (const arg of args) appel(n, 'importScripts()', arg);
        }
      },
      NewExpression(n) {
        const nom = nomDeAppele(n.callee).split('.').pop();   // `new window.WebSocket(…)` et `new WS(…)` après `const WS = WebSocket`, comme `new WebSocket(…)`
        if (/^(WebSocket|EventSource)$/.test(nom)) appelDe(n, nom, n.arguments[0]);
      },
      // `import('https://a' + '.org/m.js')` : un littéral simple est lu plus bas par `importsDistants`, sa concaténation de littéraux non.
      ImportExpression(n) {
        if (chaineLitterale(n.source) === null && !destination(n.source).dynamique) appelDe(n, 'import() distant', n.source);
      },
    });
  });

  // Ce qu'un module charge : `import`, `export … from` et `import()` à littéral, lus par le même lecteur que E-DEP-01 (`importsDistants`), avec ce qui les protège.
  for (const { unite, ligne, canal, url, protection } of importsDistants(ctx).imports) {
    signaler({ unite, ligne, canal, cible: url.href, dynamique: false, protection });
  }

  return constats;
}

/** Les canaux par lesquels du code est chargé (et non une requête de données) : le constat le dit. */
const CANAUX_DE_CODE = new Set(['import() distant', 'import statique', 'export … from', '$.getScript()', 'jQuery.getScript()']);

/** `$.get`, `jQuery.ajax`, `axios.post`… : seulement l'objet de la bibliothèque par son nom usuel, jamais une méthode `get` d'un autre objet (`Map.get`). */
const METHODES_DE_JQUERY = ['ajax', 'get', 'post', 'getJSON', 'getScript'];
const METHODES_DE_CLIENT = ['request', 'get', 'post', 'put', 'patch', 'delete', 'head'];
const METHODES_DE_BIBLIOTHEQUE = Object.assign(Object.create(null), { $: METHODES_DE_JQUERY, jQuery: METHODES_DE_JQUERY, axios: METHODES_DE_CLIENT, ky: METHODES_DE_CLIENT });

/** L'adresse que vise l'appel : son premier argument, ou la propriété `url` quand c'est un objet d'options (`$.ajax({ url })`) ; null si l'objet n'en porte pas. */
function urlDeLaRequete(arg) {
  if (arg?.type !== 'ObjectExpression') return arg ?? null;
  const prop = arg.properties.find((p) => p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === 'url');
  return prop ? prop.value : null;
}

const MENTION_GABARIT_RESSOURCE = 'dans un `<template>` : ne se charge et ne s\'active qu\'une fois le gabarit cloné puis inséré';
const precise = (texte, mention) => (mention ? `${texte} Précision : ${mention}.` : texte);
const jetons = (valeur) => (valeur ?? '').toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean);
const MENTION_SANS_EXECUTION = 'le navigateur demande ce fichier sans l\'exécuter (script jamais fermé, ou `src` d\'un script SVG ou MathML)';
// Ce que le navigateur charge vraiment : une URL `http:` ou `https:`, résolue
// depuis la base effective de la page (une `<base href>` externe fait charger
// chez un tiers un `src` relatif, et un `src` relatif sous une base relative
// se résout contre l'URL de la page). Les autres schémas ne chargent rien de tiers.
const cibleReseau = (url) => (url && /^https?:$/.test(url.protocol) ? url : null);

/** Ce qu'un `<link>` charge, par usage (voir `usageLien`) : libellé, sévérité de base et article du libellé. */
const USAGES_LIEN = {
  feuille: ['feuille de style', 'majeur', 'une'],
  icone: ['icône', 'mineur', 'une'],
  modulepreload: ['préchargement de module', 'majeur', 'un'],
  prefetch: ['préchargement (prefetch)', 'majeur', 'un'],
  prerender: ['préchargement (prerender)', 'majeur', 'un'],
  connexion: ['connexion anticipée', 'mineur', 'une'],
};
const PRECHARGE_PAR_AS = { script: 'majeur', style: 'majeur', fetch: 'majeur', track: 'majeur', font: 'mineur', image: 'mineur' };

/**
 * Pourquoi un `<link>` a la sévérité qu'il a, dit dans le constat : la note
 * suit ce que le navigateur en fait, pas le nom de la relation. Une icône, une
 * police, une image ou une connexion anticipée ne sont jamais exécutées ni
 * appliquées ; tout ce qu'une page peut exécuter, appliquer ou lire garde sa
 * sévérité, car on ne sait pas toujours ce qui s'en sert (un `onload` qui
 * passe `rel` à `stylesheet`, un chargeur calculé).
 */
const RAISON_LIEN_AFFICHAGE = "Ce lien ne récupère qu'une ressource d'affichage : le navigateur ne l'exécute ni ne l'applique jamais, mais le tiers y voit l'adresse IP et l'heure de chaque affichage.";
const RAISON_LIEN_CONNEXION = "Le navigateur n'exécute ni n'applique jamais rien de ce lien, qui n'ouvre qu'une connexion : le tiers y voit l'adresse IP (avec `preconnect`) et l'heure de chaque affichage.";
const RAISON_LIEN_EXECUTABLE = "Ce lien récupère de quoi la page peut exécuter, appliquer ou lire, sans que ce qui s'en sert soit toujours visible (un `onload` qui passe `rel` à `stylesheet`, un chargeur calculé) : faute de garantie, la sévérité n'est pas abaissée.";
const RAISON_LIEN_FEUILLE = "Une feuille de style tierce s'applique à la page : ses règles changent ce qui s'affiche, peuvent faire charger d'autres ressources et lire, par leurs sélecteurs, des valeurs présentes dans la page.";
const raisonDeLien = (usage, severite) => (usage.genre === 'feuille' ? RAISON_LIEN_FEUILLE : usage.genre === 'connexion' ? RAISON_LIEN_CONNEXION : severite === 'mineur' ? RAISON_LIEN_AFFICHAGE : RAISON_LIEN_EXECUTABLE);

/** Texte de la ligne `ligne` (à partir de 1) d'un fichier, sans le relire en entier à chaque constat. */
function ligneDe(f, ligne) {
  f.lignesCache ??= f.contenu.split('\n');
  return f.lignesCache[ligne - 1] ?? '';
}

/** Un chargement externe déclaré dans une page ou une feuille : C-EXFIL-03, sauf depuis un hôte Grist. */
function signalerChargementExterne(ctx, f, e) {
  const constats = [];
  const cible = cibleReseau(urlDe(e.url, e.baseBrute, f.chemin));
  if (!cible) return constats;                                      // data:, blob:, about:, file: … : rien n'est chargé chez un tiers
  const h = cible.hostname;
  if (estPosteLocal(h)) {                                           // `localhost` écrit en entier (ou une `<base>` qui y mène) : le poste de qui ouvre le widget
    constats.push(constatPosteLocal({ unite: { chemin: f.chemin }, ligne: e.ligne, canal: `${e.type} de la page`, h, cible: e.balise ?? cible.href, chargeDuCode: Boolean(e.code) }));
    return constats;
  }
  if (estLocal(h)) return constats;                                 // relatif (widget.local) : pas une ressource tierce
  // Le code que sert un hôte Grist (`grist-plugin-api.js` compris, chargé depuis `docs.getgrist.com` comme le documente Grist) n'est pas un tiers : aucun constat.
  if (estGrist(h)) return constats;
  enregistrerDestination(ctx, h);

  const sri = e.protege;
  const bloquant = Boolean(e.code) && !sri;
  constats.push(constat({
    regle: 'C-EXFIL-03', axe: 'C',
    severite: bloquant ? 'critique' : e.severite,
    bloquant,
    confiance: e.confiance ?? 'certain',
    titre: `Ressource externe chargée depuis ${h} (${e.type})`,
    fichier: f.chemin, ligne: e.ligne, extrait: e.balise,
    constat: precise(e.connexion
      ? `Le widget prépare une connexion vers \`${h}\` (\`preconnect\` ou \`dns-prefetch\`) : le navigateur y résout le nom, et pour \`preconnect\` y ouvre une connexion, avant tout usage. Aucune ressource n'est demandée.${e.note ?? ''}`
      : `Le widget charge ${e.article ?? 'une'} ${e.type} depuis \`${h}\`${sri ? ' (avec attribut `integrity`)' : ' sans contrôle d\'intégrité (`integrity`)'}.${e.note ?? ''}`, e.mention),
    impact: e.code
      ? "Un script tiers s'exécute avec tous les privilèges du widget, donc avec l'accès que l'agent a accordé au document. Si ce domaine est compromis ou remplacé, le document entier l'est aussi. C'est le scénario type d'attaque par la chaîne d'approvisionnement."
      : e.connexion
        ? "Le tiers voit l'adresse IP de chaque agent et l'heure de l'affichage, sans que le widget n'ait besoin de lui demander quoi que ce soit."
        : "La ressource est récupérée sur un domaine tiers à chaque affichage : l'adresse IP et l'horodatage de chaque agent sont transmis à ce tiers, et la disponibilité du widget dépend de lui.",
    remediation: e.connexion
      ? "Retirer la connexion anticipée, ou la limiter à une origine que le widget utilise réellement et la documenter dans le README."
      : "Héberger la ressource dans le dépôt du widget (vendoring) et la servir en relatif. Si le chargement distant est réellement nécessaire, ajouter `integrity` et `crossorigin`, et documenter le domaine dans le README.",
    referentiels: [REF_ANSSI, 'OWASP Top 10 A08:2021 — Intégrité logicielle', REF_GUIDE],
  }));
  return constats;
}

/** Ce que lit `lireFeuille` dans une feuille de style, au format des chargements : une référence (`url`, `type`, `severite`, `note`, `confiance`) ou la borne atteinte (`borne`). */
function chargementsDeFeuille(f, feuille, entrees, position) {
  const sortie = [];
  for (const e of entrees) {
    const { ligne, decalage } = position(e);
    // Le fragment autour de la référence quand on sait où elle est ; sinon le début de sa ligne.
    const balise = decalage == null ? ligneDe(f, ligne).slice(0, 300) : extraitAutour(f.contenu, decalage);
    if (e.sorte === 'borne') {
      sortie.push({ borne: true, raison: e.raison, ligne, balise });
      continue;
    }
    const [type, severite] = e.sorte === 'url' ? ['ressource CSS', 'mineur'] : ['@import CSS', 'majeur'];
    const notes = [];
    if (feuille.modele) notes.push("Cette feuille est dans un `<template>` : elle ne s'applique qu'une fois le gabarit inséré dans la page.");
    if (e.apresRegle) notes.push("Cet `@import` suit une règle : le navigateur l'ignore si cette règle est valide, ce que l'analyse ne sait pas trancher.");
    if (e.sorte === 'url') notes.push("Le navigateur ne la demande que si la déclaration est valide et si la règle s'applique à un élément de la page (une police : si un texte l'utilise) ; l'analyse ne le tranche pas, la référence est écrite dans le code.");
    const note = notes.length ? ` ${notes.join(' ')}` : '';
    sortie.push({ url: e.url, type, severite, baseBrute: feuille.baseBrute, ligne, balise, protege: false, note, confiance: note ? 'probable' : 'certain' });
  }
  return sortie;
}

function constatBorne(f, e) {
  return constat({
    regle: 'C-EXFIL-03', axe: 'C', severite: 'critique', bloquant: true, confiance: 'certain',
    titre: 'Feuilles de style `data:` imbriquées : lecture arrêtée',
    axesEmpeches: ['B', 'C', 'F'],
    fichier: f.chemin, ligne: e.ligne, extrait: e.balise,
    constat: `La lecture des feuilles de style \`data:\` imbriquées s'est arrêtée à sa borne de ${e.raison === 'profondeur' ? `profondeur (${LIMITES_CSS.profondeur} niveaux)` : `volume (${LIMITES_CSS.octets} octets)`} : ce qui se trouve au-delà n'a pas été audité.`,
    impact: "Un `@import` peut enchaîner des feuilles `data:` sans limite, chacune pouvant en charger une depuis un hôte externe. Le navigateur les suit toutes : ce qui n'a pas été lu peut contacter n'importe quel hôte.",
    remediation: "Remplacer ces feuilles `data:` par un fichier CSS du dépôt, lu en une fois.",
    referentiels: [REF_ANSSI],
  });
}

// Élément HTML porteur d'une ressource → attribut d'URL, libellé, sévérité de base. `link` a sa propre lecture (`usageLien`).
const RESSOURCES = {
  iframe: { attr: 'src', type: 'iframe', article: 'une', severite: 'majeur' },
  img: { attr: 'src', type: 'image', article: 'une', severite: 'mineur' },
  object: { attr: 'data', type: 'objet (<object>)', article: 'un', severite: 'mineur' },
  embed: { attr: 'src', type: 'contenu embarqué (<embed>)', article: 'un', severite: 'mineur' },
};

/** Une URL vide (ou faite de blancs) ne charge rien : elle se résoudrait vers la page ou son `<base>`, où le navigateur ne demande pourtant rien. */
const urlVide = (url) => /^[\t\n\f\r ]*$/.test(url);

/**
 * Tout ce qu'un fichier HTML ou CSS fait charger, dans l'ordre du document :
 * chaque script à `src`, chaque élément porteur d'une ressource, puis le CSS
 * écrit dans la page. C'est ce que `analyserRessourcesExternes` transforme en
 * constats, sans rien filtrer : les URL locales y figurent, et les tests
 * comparent cette liste à ce que Chromium demande vraiment.
 *
 * `feuilleLibre` : le mode de la page qui charge une feuille `.css` n'est pas
 * connu ; une page en quirks dans le dépôt suffit à faire lire ses
 * `@import data:` de tout type MIME.
 */
export function chargementsDeFichier(f, { feuilleLibre = false } = {}) {
  const sortie = [];
  if (['.html', '.htm'].includes(f.ext)) {
    const { scripts, ressources, feuilles, position } = lirePage(f.contenu);
    // `protege` suit ce que `integrity` protège vraiment (un jeton bien
    // formé) : une valeur vide ou bidon laisse le navigateur charger
    // n'importe quoi, elle ne doit donc pas déclasser.
    // Dans l'ordre du document : chaque URL qu'un script demande (`code` : le navigateur exécute ce qu'il reçoit ; sinon il ne fait que le demander).
    for (const s of scripts) {
      for (const c of s.chargements) {
        sortie.push({
          url: c.valeur, type: c.execute ? 'script' : 'requête de script sans exécution', article: c.execute ? 'un' : 'une',
          severite: c.execute ? 'critique' : 'majeur', code: c.execute,
          protege: integriteProtege(s.attributs.get('integrity')), baseBrute: s.baseBrute, ligne: s.ligne, balise: s.balise,
          mention: mentionDe({ dansTemplate: s.dansTemplate, seulementStandard: c.seulementStandard }) ?? (c.execute ? null : MENTION_SANS_EXECUTION),
        });
      }
    }
    for (const r of ressources) {
      const protege = integriteProtege(r.attributs.get('integrity'));
      if (r.nom === 'link') {
        for (const u of r.usages) {
          const [type, severite, article] = u.genre === 'precharge' ? [`préchargement de ${u.as}`, PRECHARGE_PAR_AS[u.as], 'un'] : USAGES_LIEN[u.genre];
          for (const url of u.urls) sortie.push({ url, type, article, severite, connexion: u.genre === 'connexion', note: ` ${raisonDeLien(u, severite)}`, protege, baseBrute: r.baseBrute, ligne: r.ligne, balise: r.balise, mention: r.dansTemplate ? MENTION_GABARIT_RESSOURCE : null });
        }
        continue;
      }
      const meta = RESSOURCES[r.nom];
      const url = meta && r.attributs.get(meta.attr);
      if (url != null && !urlVide(url)) sortie.push({ url, type: meta.type, article: meta.article, severite: meta.severite, protege, baseBrute: r.baseBrute, ligne: r.ligne, balise: r.balise, mention: r.dansTemplate ? MENTION_GABARIT_RESSOURCE : null });
    }
    // CSS écrit dans la page : `<style>`, attributs `style`, `<link>` vers une feuille `data:`.
    const budget = nouveauBudgetCss();
    for (const feuille of feuilles) {
      sortie.push(...chargementsDeFeuille(f, feuille, lireFeuille(feuille, budget), (e) => position(feuille, e.debut, e.sorte === 'precharge')));
    }
  }
  // Fichier CSS : la même lecture que le CSS écrit dans une page. Une feuille que seul un `<template>` charge ne s'applique qu'une fois le gabarit inséré : ce qu'elle fait charger le dit aussi (`f.mention` est dite pour du code, une feuille n'en est pas).
  if (f.ext === '.css') {
    const feuille = { sorte: 'style', applique: true, precharge: false, modele: false, texte: f.contenu, mimeLibre: feuilleLibre, baseBrute: null };
    const mention = f.mention === mentionDe({ dansTemplate: true }) ? MENTION_GABARIT_RESSOURCE : f.mention;
    for (const e of chargementsDeFeuille(f, feuille, lireFeuille(feuille), (e) => ({ ligne: numeroLigne(f.contenu, e.debut), decalage: e.debut }))) sortie.push(e.borne || !mention ? e : { ...e, mention });
  }
  return sortie;
}

/** Ressources externes déclarées dans le HTML et le CSS. */
export function analyserRessourcesExternes(ctx) {
  const constats = [];
  const feuilleLibre = ctx.fichiers.some((g) => g.executee && !g.binaire && ['.html', '.htm'].includes(g.ext) && lirePage(g.contenu).quirks);

  for (const f of ctx.fichiers) {
    if (!f.executee || f.binaire) continue;

    for (const e of chargementsDeFichier(f, { feuilleLibre })) constats.push(...(e.borne ? [constatBorne(f, e)] : signalerChargementExterne(ctx, f, e)));

    // Import map (<script type="importmap">) : le contenu est du JSON, jamais
    // exécuté (voir `unitesJs`), donc invisible à toute règle qui lit du JS.
    // Une bibliothèque résolue par un import nu après une entrée d'import map
    // est chargée à l'exécution comme un <script src>, avec la même exigence
    // d'intégrité — les import maps prévoient une clé `integrity` de premier
    // niveau à cet effet (WHATWG).
    if (['.html', '.htm'].includes(f.ext)) for (const e of extraireImportMaps(f.contenu, f.chemin)) {
      const cible = cibleReseau(urlDeCarte(e.url, e.baseBrute, f.chemin));
      if (!cible) continue;
      const h = cible.hostname;
      if (estPosteLocal(h)) {
        constats.push(constatPosteLocal({ unite: { chemin: f.chemin }, ligne: numeroLigne(f.contenu, e.index), canal: 'import map', h, cible: e.url, chargeDuCode: true }));
        continue;
      }
      if (estLocal(h) || estGrist(h)) continue;
      enregistrerDestination(ctx, h);
      constats.push(constat({
        regle: 'C-EXFIL-03', axe: 'C',
        severite: e.sri ? 'majeur' : 'critique', bloquant: !e.sri,
        confiance: 'certain',
        titre: `Import map : dépendance chargée depuis ${h} (${e.spec})`,
        fichier: f.chemin, ligne: numeroLigne(f.contenu, e.index), extrait: `"${e.spec}": "${e.url}"`,
        constat: precise(`L'import map fait résoudre \`${e.spec}\` vers \`${e.url}\`${e.sri ? " (couverte par la clé `integrity` de l'import map)" : e.carte === undefined ? ' sans empreinte `integrity` valide dans l\'import map' : ` : la clé \`integrity\` d'une import map de la page porte une empreinte de cette adresse, qui ne la protège pourtant pas — ${raisonsEntreeNonProtegee(e, lirePage(f.contenu)).join(', ')}`}.`, e.mention),
        impact: "Un import nu résolu par cette carte s'exécute avec tous les privilèges du widget, exactement comme une balise <script src> : si ce domaine est compromis ou remplacé, le document entier l'est aussi. C'est le scénario type d'attaque par la chaîne d'approvisionnement.",
        remediation: "Héberger la bibliothèque dans le dépôt (vendoring) et la faire résoudre vers un chemin relatif, ou ajouter une entrée `integrity` pour cette URL dans l'import map et documenter le domaine dans le README.",
        referentiels: [REF_ANSSI, 'OWASP Top 10 A08:2021 — Intégrité logicielle', REF_GUIDE],
      }));
    }
  }
  return constats;
}

// ---------------------------------------------------------------------------
// C-XSS — injection dans le DOM et exécution dynamique
// ---------------------------------------------------------------------------

const SINKS_HTML = /(innerHTML|outerHTML|insertAdjacentHTML|srcdoc)$/;

/** Chaîne littérale résolue (ou son préfixe de concaténation/gabarit) qui commence par l'un des schémas donnés (`data:`, `blob:`, `javascript:`…), sans se soucier de la forme d'écriture. */
function debuteParSchema(noeud, ...schemas) {
  const texte = chaineLitterale(noeud) ?? prefixeConcatenationLitteral(noeud);
  if (texte === null) return false;
  const t = texte.trim();
  return schemas.some((s) => new RegExp(`^${s}:`, 'i').test(t));
}

export const MAX_PROFONDEUR_CODE_IMBRIQUE = 5;

/**
 * Noms liés par un motif de paramètre ou de déclaration, récursivement
 * (`Identifier`, `AssignmentPattern` — valeur par défaut —, `ObjectPattern`,
 * `ArrayPattern`, `RestElement`) : un paramètre déstructuré ou à valeur par
 * défaut (`function f({code}) {}`, `function f(code = x) {}`) ou une
 * variable déstructurée (`const {code} = x`) LIE bien ce nom dans sa portée,
 * même si sa valeur n'est jamais résolvable par ce mécanisme — sans cette
 * liste, une telle liaison était invisible à la recherche de portée, qui ne
 * testait qu'`Identifier`, et laissait la portée continuer vers l'extérieur
 * jusqu'à masquer, par erreur, une déclaration homonyme sans rapport
 * (relevé par la coordination le 2026-09-28).
 */
function nomsLies(motif) {
  if (!motif) return [];
  if (motif.type === 'Identifier') return [motif.name];
  if (motif.type === 'AssignmentPattern') return nomsLies(motif.left);
  if (motif.type === 'RestElement') return nomsLies(motif.argument);
  if (motif.type === 'ObjectPattern') return motif.properties.flatMap((p) => nomsLies(p.type === 'RestElement' ? p : p.value));
  if (motif.type === 'ArrayPattern') return motif.elements.flatMap((e) => nomsLies(e));
  return [];
}

/** Déballe un export (`export function f() {}`, `export const x = …`, `export default function f() {}`) vers sa déclaration réelle : un export N'EST PAS une portée, juste une visibilité en plus, et une déclaration exportée doit être vue comme n'importe quelle autre par la marche de portée — sans ce déballage, `export function tick(){}` ou `export const code = "…"` étaient invisibles à `trouverLiaisonVisible` (relevé par la coordination le 2026-09-28). */
function declarationEffective(stmt) {
  if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) return stmt.declaration;
  if (stmt.type === 'ExportDefaultDeclaration' && stmt.declaration?.type === 'FunctionDeclaration' && stmt.declaration.id) return stmt.declaration;
  return stmt;
}

/**
 * Cherche, du site d'appel vers l'extérieur, la portée la plus proche qui
 * lie `nom` : un paramètre de fonction (y compris déstructuré/par défaut),
 * un paramètre de `catch`, la variable d'un `for`/`for…of`/`for…in`, une
 * déclaration `function`/`const`/`let`/`var` (exportée ou non) d'un bloc ou
 * du programme. Une seule marche d'ancêtres pour tous les cas : la portée JS
 * veut que la plus proche masque tout le reste, quelle que soit sa nature
 * (un paramètre masque une fonction homonyme du fichier, une variable de
 * bloc masque à son tour un paramètre plus extérieur) — les traiter
 * séparément avait laissé passer un paramètre déstructuré/par défaut/de
 * catch, ou une variable locale homonyme d'une fonction du fichier, relevé
 * par la coordination le 2026-09-28. `ancetres` vient de `walk.ancestor` sur
 * le site d'appel (le nœud lui-même en dernier élément).
 *
 * Un bloc est scanné EN ENTIER avant de conclure, jamais sur la première
 * correspondance dans l'ordre du texte. Une `var` n'appartient pas à son
 * bloc mais à la fonction (ou au programme) qui la contient : elle est
 * cherchée n'importe où dans cette fonction, hors fonctions imbriquées (voir
 * `declarateursVar`) — sans quoi `function f(){ if (x) { var code =
 * location.hash } eval(code) }` résolvait vers un `const code` extérieur.
 * Une fonction et une `var` du même nom partagent la même liaison : la `var`
 * écrite après la fonction est une écriture, que `estReaffecte` voit
 * (relevé par la coordination le 2026-09-28 : `function cb(){} var cb =
 * window.name;` résolvait vers la fonction). Une fonction déclarée dans un
 * bloc imbriqué d'une fonction est aussi une `var` de cette fonction (voir
 * `fonctionDeBlocHissee`). Un `with` rend tout nom potentiellement une
 * propriété de son objet : rien n'y est résolu.
 *
 * Retourne `null` si aucune portée visible ne lie ce nom (probablement une
 * globale, ou une déclaration d'une autre unité) ; sinon l'une des formes :
 *   - `{type:'parametre', fonction, index, parent}` : paramètre positionnel
 *     simple d'une fonction — seul cas où la valeur peut être prouvée (un
 *     exécuteur de Promise, voir `estExecuteurPromise`) ;
 *   - `{type:'fonction-nommee', fonction, portee}` : `function nom() {}`
 *     dans `portee`, le bloc ou le programme qui la déclare ;
 *   - `{type:'variable', kind, declarateur, portee}` : `const`/`let nom = …`
 *     du bloc `portee` ;
 *   - `{type:'variable', kind:'var', declarateurs, annexeB, portee}` : `var
 *     nom` de la fonction, du bloc static ou du programme `portee`, avec tous
 *     ses déclarateurs, et `annexeB` si une fonction d'un bloc imbriqué la
 *     déclare aussi ;
 *   - `{type:'nom-de-fonction', fonction}` : le nom propre d'une expression
 *     de fonction (`setTimeout(function boucle() { setTimeout(boucle) })`),
 *     une liaison que le langage rend non modifiable ;
 *   - `{type:'autre'}` : une liaison existe à ce niveau (paramètre
 *     déstructuré/par défaut, catch, boucle, variable déstructurée, classe,
 *     import, `with`) mais n'est jamais résolvable — la recherche s'arrête
 *     ici.
 */
function trouverLiaisonVisible(nom, ancetres) {
  for (let i = ancetres.length - 2; i >= 0; i--) {
    const n = ancetres[i];
    if (n.type === 'WithStatement') return { type: 'autre' };
    if (estFonction(n)) {
      for (let idx = 0; idx < n.params.length; idx++) {
        const p = n.params[idx];
        if (p.type === 'Identifier' && p.name === nom) return { type: 'parametre', fonction: n, index: idx, parent: ancetres[i - 1] ?? null };
        if (nomsLies(p).includes(nom)) return { type: 'autre' };
      }
      if (n.body.type === 'BlockStatement') {
        const declarateurs = declarateursVar(n.body, nom);
        const annexeB = fonctionDeBlocHissee(n.body, nom);
        if (declarateurs.length || annexeB) return { type: 'variable', kind: 'var', declarateurs, annexeB, portee: n };
      }
      if (n.type === 'FunctionExpression' && n.id?.name === nom) return { type: 'nom-de-fonction', fonction: n };
    }
    if ((n.type === 'ClassExpression' || n.type === 'ClassDeclaration') && n.id?.name === nom) return { type: 'autre' };
    if (n.type === 'CatchClause' && n.param && nomsLies(n.param).includes(nom)) return { type: 'autre' };
    // La déclaration d'un `for` classique est dans `init`, celle d'un
    // `for…of`/`for…in` dans `left` : ne lire que `left` laissait `for (let
    // code = r.Formule; ;) eval(code)` résoudre vers un `const code`
    // extérieur (relevé par la coordination le 2026-09-28).
    const teteDeBoucle = n.type === 'ForStatement' ? n.init : (n.type === 'ForOfStatement' || n.type === 'ForInStatement') ? n.left : null;
    if (teteDeBoucle?.type === 'VariableDeclaration') {
      for (const d of teteDeBoucle.declarations) if (nomsLies(d.id).includes(nom)) return { type: 'autre' }; // change à chaque itération : jamais un littéral fiable
    }
    const instructions = instructionsDePortee(n);
    if (instructions) {
      const liaison = liaisonDeBloc(nom, instructions, n);
      if (liaison) return liaison;
      if (n.type === 'Program' || n.type === 'StaticBlock') {
        const declarateurs = declarateursVar(n, nom);
        if (declarateurs.length) return { type: 'variable', kind: 'var', declarateurs, annexeB: false, portee: n };
      }
    }
  }
  return null;
}

/**
 * Vrai si le corps de fonction `corps` déclare `function nom() {}` dans un
 * bloc imbriqué (hors fonctions imbriquées). Hors mode strict, l'annexe B du
 * standard en fait aussi une `var` de la fonction, créée à son entrée même si
 * le bloc ne s'exécute jamais : le reste du corps lit et écrit alors cette
 * `var`, pas une liaison extérieure homonyme. Sans ce cas, `if (0) { function
 * cb() {} } cb = "…"; setTimeout(cb)` résolvait vers un `const cb = () => {}`
 * extérieur. Le mode strict n'est pas distingué : y voir une liaison de plus
 * ne fait que renoncer à une résolution.
 */
function fonctionDeBlocHissee(corps, nom) {
  let trouve = false;
  const neDescendPas = () => {};
  const visiteurs = {
    FunctionDeclaration(n) { if (n.id?.name === nom) trouve = true; },
    FunctionExpression: neDescendPas,
    ArrowFunctionExpression: neDescendPas,
  };
  for (const instruction of corps.body) {
    if (instruction.type !== 'FunctionDeclaration') acornWalk.recursive(instruction, null, visiteurs);
  }
  return trouve;
}

const estFonction = (n) => n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration';

/** Instructions d'un nœud qui ouvre une portée de bloc (un `switch` en ouvre une seule pour tous ses `case`), `null` sinon. */
function instructionsDePortee(n) {
  if (n.type === 'Program' || n.type === 'BlockStatement' || n.type === 'StaticBlock') return n.body;
  if (n.type === 'SwitchStatement') return n.cases.flatMap((c) => c.consequent);
  return null;
}

/** Liaison de portée de bloc (`let`, `const`, `class`, `function`, `import`) de `nom` parmi `instructions`, `null` si aucune. */
function liaisonDeBloc(nom, instructions, portee) {
  let fonction = null;
  let lexicale = null;
  let autre = false;
  for (const brut of instructions) {
    if (brut.type === 'ImportDeclaration' && brut.specifiers.some((s) => s.local.name === nom)) autre = true;
    const stmt = declarationEffective(brut);
    if (stmt.type === 'FunctionDeclaration' && stmt.id?.name === nom) fonction = stmt;
    else if (stmt.type === 'ClassDeclaration' && stmt.id?.name === nom) autre = true;
    else if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
      for (const d of stmt.declarations) {
        if (d.id.type === 'Identifier' && d.id.name === nom) lexicale = { kind: stmt.kind, declarateur: d };
        else if (nomsLies(d.id).includes(nom)) autre = true;
      }
    }
  }
  if (autre || (fonction && lexicale)) return { type: 'autre' };
  if (fonction) return { type: 'fonction-nommee', fonction, portee };
  if (lexicale) return { type: 'variable', ...lexicale, portee };
  return null;
}

/**
 * Déclarateurs `var nom` n'importe où sous `racine`, hors fonctions et blocs
 * `static` imbriqués (qui ont leur propre portée de `var`) : une `var`
 * appartient à la fonction ou au programme qui la contient, quel que soit
 * le bloc où elle est écrite.
 */
function declarateursVar(racine, nom) {
  const trouves = [];
  const neDescendPas = () => {};
  const visiteurs = {
    FunctionDeclaration: neDescendPas,
    FunctionExpression: neDescendPas,
    ArrowFunctionExpression: neDescendPas,
    StaticBlock: neDescendPas,
    VariableDeclaration(n, st, c) {
      for (const d of n.declarations) {
        if (n.kind === 'var' && nomsLies(d.id).includes(nom)) trouves.push(d);
        if (d.init) c(d.init, st);
      }
    },
  };
  for (const depart of racine.type === 'StaticBlock' ? racine.body : [racine]) acornWalk.recursive(depart, null, visiteurs);
  return trouves;
}

/**
 * Vrai si `fonction` est l'exécuteur passé DIRECTEMENT à `new Promise(...)`
 * et `index` désigne son premier (`resolve`) ou second (`reject`)
 * paramètre : le langage GARANTIT que ce sont des fonctions au moment de
 * l'appel, quel que soit leur nom — le seul cas où l'analyse peut être
 * catégorique sans lire une déclaration plus haut dans la portée.
 * `setTimeout(resolve, délai)` dans un exécuteur de Promise est l'idiome
 * d'attente le plus courant en JS : le signaler comme non résolu noierait
 * la quasi-totalité du code honnête sous du bruit (mesuré par la
 * coordination le 2026-09-28 : widget-exemple axe C 95→83, global 92→89
 * pour ce seul motif, sans lui la moindre trace de contenu caché). Ne
 * couvre PAS la réaffectation de ce paramètre (`resolve = r.Formule`) :
 * l'appelant doit toujours vérifier `estReaffecte` en plus (relevé par la
 * coordination le 2026-09-28 : une réaffectation avant l'appel rendait
 * cette exemption exploitable).
 */
function estExecuteurPromise(fonction, parent, index) {
  return index <= 1 && parent?.type === 'NewExpression' && nomFinal(parent.callee) === 'Promise' && parent.arguments[0] === fonction;
}

/**
 * Motifs d'appel dont le paramètre reçoit une DONNÉE parvenue au widget —
 * un enregistrement Grist, une réponse réseau, un message reçu — jamais du
 * code écrit par son auteur. Reconnus par la seule forme du site d'appel
 * (même principe qu'`estExecuteurPromise`), sans suivi de valeur au-delà
 * d'un paramètre. Décision prise avec la coordination le 2026-09-28, après
 * mesure sur 31 widgets honnêtes : `setTimeout(r.Formule, 0)` en clair
 * notait CONFORME 87 avec un simple « à vérifier », quand `eval(r.Formule)`
 * est NON CONFORME 72 pour la même donnée — un widget malveillant gagnait à
 * préférer la première forme. Les deux doivent désormais recevoir le même
 * traitement (calculé à l'exécution, critique et bloquant).
 */
function estParametreDonneeGrist(fonction, parent, index) {
  return index === 0 && parent?.type === 'CallExpression' && /(^|\.)grist\.onRecords?$/.test(nomPointe(parent.callee) || '') && parent.arguments[0] === fonction;
}

/** Le paramètre d'un `.then(...)` enchaîné directement sur un appel réseau (`fetch`, `fetchTable`, `fetchSelectedTable`) reçoit la réponse — une donnée externe, jamais du code du widget. */
function estParametreReponseReseau(fonction, parent, index) {
  if (index !== 0 || parent?.type !== 'CallExpression' || nomFinal(parent.callee) !== 'then') return false;
  const objet = parent.callee.type === 'MemberExpression' ? parent.callee.object : null;
  return objet?.type === 'CallExpression' && /^(fetchTable|fetchSelectedTable|fetch)$/.test(nomFinal(objet.callee)) && parent.arguments[0] === fonction;
}

/** Le premier paramètre du gestionnaire d'un `addEventListener('message', …)` reçoit l'événement d'un message reçu — son contenu (`.data`) n'est jamais garanti par le widget lui-même. */
function estParametreMessageRecu(fonction, parent, index) {
  return index === 0 && parent?.type === 'CallExpression' && nomFinal(parent.callee) === 'addEventListener' &&
    chaineLitterale(parent.arguments[0]) === 'message' && parent.arguments[1] === fonction;
}

function estParametreDonneeWidget(fonction, parent, index) {
  return estParametreDonneeGrist(fonction, parent, index) || estParametreReponseReseau(fonction, parent, index) || estParametreMessageRecu(fonction, parent, index);
}

/**
 * Ce qu'est la valeur d'un accès à `location` (`location`, `window.location`,
 * `self.location`, quel que soit l'alias global de tête), lue sur le nom de
 * la propriété : `'chaine'` pour les neuf propriétés de texte (`href`,
 * `origin`, `protocol`, `host`, `hostname`, `port`, `pathname`, `search`,
 * `hash`), fournies par qui ouvre la page, jamais par le widget ; `'nombre'`
 * pour leur `length` ; `'fonction'` pour `assign`, `replace`, `reload` et
 * `toString` ; `null` pour tout autre accès, dont l'analyse ne sait rien.
 * Seule une chaîne se compile en code : un rappel de fonction ou un nombre
 * passé à un minuteur n'exécute jamais rien de ce qu'un lien fixe.
 */
function typeAccesLocation(noeud) {
  if (noeud?.type !== 'MemberExpression') return null;
  const nom = nomPointe(noeud) || '';
  if (/(^|\.)location\.(?:href|origin|protocol|host|hostname|port|pathname|search|hash)$/.test(nom)) return 'chaine';
  if (/(^|\.)location\.(?:href|origin|protocol|host|hostname|port|pathname|search|hash)\.length$/.test(nom)) return 'nombre';
  if (/(^|\.)location\.(?:assign|replace|reload|toString)$/.test(nom)) return 'fonction';
  return null;
}

/** `location.hash`, `window.location.search`… : une chaîne que n'importe quel lien peut fixer. */
function estAccesLocation(noeud) {
  return typeAccesLocation(noeud) === 'chaine';
}

/** `localStorage.getItem(...)`/`sessionStorage.getItem(...)` : une donnée déposée par n'importe quel script ayant tourné sur cette origine, jamais garantie par le widget. */
function estLectureStockageLocal(noeud) {
  return noeud?.type === 'CallExpression' && /(^|\.)(localStorage|sessionStorage)\.getItem$/.test(nomPointe(noeud.callee) || '');
}

/**
 * Vrai si `noeud` — l'argument d'un minuteur, ou la base d'un accès de
 * membre sur cet argument (`r.Formule`) — provient d'une donnée reçue par
 * le widget : un paramètre reconnu par `estParametreDonneeWidget`
 * (directement, ou via un seul accès de membre dessus), un accès à
 * `location`, ou une lecture de `localStorage`/`sessionStorage`. Ne suit
 * qu'un seul niveau depuis le site d'appel : la base d'un accès de membre
 * doit être l'identifiant lui-même, pas une expression plus profonde — un
 * choix délibérément conservateur, cohérent avec le reste de cette
 * résolution (voir `resoudreArgument`) : plus sûr de manquer une donnée
 * réattribuée à travers plusieurs variables que de suivre un flux que
 * l'analyse ne peut pas garantir.
 */
function estSourceDonneeWidget(noeud, ancetres) {
  if (estAccesLocation(noeud) || estLectureStockageLocal(noeud)) return true;
  const base = noeud?.type === 'MemberExpression' ? noeud.object : noeud;
  if (base?.type !== 'Identifier') return false;
  const liaison = trouverLiaisonVisible(base.name, ancetres);
  return liaison?.type === 'parametre' && estParametreDonneeWidget(liaison.fonction, liaison.parent, liaison.index);
}

/**
 * Vrai si la fonction `fonction` lie elle-même `nom` pour tout son corps :
 * par un paramètre, par son propre nom (expression de fonction nommée), par
 * une déclaration `function nom` au premier niveau de son corps, ou par une
 * `var nom` n'importe où dans son corps hors fonctions imbriquées (une `var`
 * remonte à la fonction qui la contient). Une déclaration `function nom` dans
 * un bloc imbriqué n'en fait pas partie : elle ne lie `nom` que dans ce bloc
 * en mode strict, et `portionsOmbragees` la traite comme tel.
 */
function lieDansSaPorteeDeFonction(fonction, nom) {
  if (fonction.params.some((p) => nomsLies(p).includes(nom))) return true;
  if (fonction.type === 'FunctionExpression' && fonction.id?.name === nom) return true;
  if (fonction.body.type !== 'BlockStatement') return false;
  if (fonction.body.body.some((s) => { const d = declarationEffective(s); return d.type === 'FunctionDeclaration' && d.id?.name === nom; })) return true;
  return declarateursVar(fonction.body, nom).length > 0;
}

/**
 * Plages (`[début, fin[` en positions du source) des sous-arbres de `portee`
 * où `nom` désigne une AUTRE liaison que celle qu'on vérifie : une fonction
 * imbriquée qui lie ce nom pour tout son corps (voir
 * `lieDansSaPorteeDeFonction`), un `catch` qui le lie, une boucle
 * `for (let|const nom …)`, un bloc, un `switch` ou un bloc `static` imbriqué
 * qui déclare son propre `nom`. Une écriture dans une telle plage vise
 * l'homonyme, jamais la liaison vérifiée. Sans cette exclusion, les `r++` de
 * quatre boucles `for (let r = 0; …)` sans rapport désarmaient l'exemption de
 * `await new Promise(r => setTimeout(r, …))` (whackacell, relevé par la
 * coordination le 2026-09-28). `portee` elle-même n'est jamais exclue : c'est
 * elle qui porte la liaison vérifiée. Une `var` n'ouvre pas de portée de
 * bloc : elle n'est une plage d'exclusion que dans sa propre fonction.
 */
function portionsOmbragees(nom, portee, walkAcorn) {
  const plages = [];
  const lie = (declaration) => declaration?.type === 'VariableDeclaration' && declaration.kind !== 'var' && declaration.declarations.some((d) => nomsLies(d.id).includes(nom));
  const fonction = (n) => { if (n !== portee && lieDansSaPorteeDeFonction(n, nom)) plages.push([n.start, n.end]); };
  const bloc = (n) => {
    if (n === portee) return;
    if (liaisonDeBloc(nom, instructionsDePortee(n), n) || (n.type === 'StaticBlock' && declarateursVar(n, nom).length)) plages.push([n.start, n.end]);
  };
  walkAcorn.simple(portee, {
    FunctionDeclaration: fonction,
    FunctionExpression: fonction,
    ArrowFunctionExpression: fonction,
    CatchClause(n) { if (n.param && nomsLies(n.param).includes(nom)) plages.push([n.start, n.end]); },
    ForStatement(n) { if (lie(n.init)) plages.push([n.start, n.end]); },
    ForOfStatement(n) { if (lie(n.left)) plages.push([n.start, n.end]); },
    ForInStatement(n) { if (lie(n.left)) plages.push([n.start, n.end]); },
    BlockStatement: bloc,
    SwitchStatement: bloc,
    StaticBlock: bloc,
  });
  return plages;
}

/**
 * Vrai si la liaison `nom` de `portee` peut être écrite depuis `portee`.
 * Dans une portée de fonction ou de bloc, le langage ne permet que ces
 * écritures, toutes visibles dans le texte : une affectation directe,
 * composée ou déstructurée (`nom = …`, `nom += …`, `({nom} = …)`,
 * `[nom] = […]`), une mise à jour (`nom++`), la variable d'un `for…of`/
 * `for…in` sans déclaration ou en `var` (réaffectée à chaque itération), une
 * redéclaration `var nom = …` (même liaison qu'un paramètre ou une `var`
 * de la même fonction), et un `eval()` direct, qui exécute du code dans
 * cette même portée. La coordination a mesuré plusieurs détournements de la
 * seule forme `nom = …` (2026-09-28) : déstructuration, boucle sans
 * déclaration, écriture par un eval imbriqué. Bornée à la portée qui porte
 * la liaison, homonymes imbriqués exclus (voir `portionsOmbragees`) : une
 * recherche par nom dans tout le fichier confondait des liaisons sans
 * rapport entre elles (les `r++` de boucles sans rapport sur whackacell).
 * `sauf` est le déclarateur `var nom = …` qui initialise la liaison, qui
 * n'est pas une écriture de plus (voir `valeurGarantie`). Rend `'ecriture'`
 * si le texte écrit la liaison, sinon `'eval'` si seul un eval() direct peut
 * l'écrire, sinon `null`.
 */
function estReaffecte(nom, portee, walkAcorn, sauf = null) {
  const plages = portionsOmbragees(nom, portee, walkAcorn);
  const vise = (n) => !plages.some(([debut, fin]) => n.start >= debut && n.start < fin);
  const varDeclare = (d) => d?.type === 'VariableDeclaration' && d.kind === 'var' && d.declarations.some((x) => nomsLies(x.id).includes(nom));
  let ecriture = false;
  let evalDirect = false;
  walkAcorn.simple(portee, {
    AssignmentExpression(n) {
      if (!vise(n)) return;
      if (n.left.type === 'Identifier' && n.left.name === nom) ecriture = true;
      else if ((n.left.type === 'ObjectPattern' || n.left.type === 'ArrayPattern') && nomsLies(n.left).includes(nom)) ecriture = true;
    },
    UpdateExpression(n) { if (vise(n) && n.argument.type === 'Identifier' && n.argument.name === nom) ecriture = true; },
    ForOfStatement(n) { if (vise(n) && ((n.left.type === 'Identifier' && n.left.name === nom) || varDeclare(n.left) || (n.left.type !== 'VariableDeclaration' && nomsLies(n.left).includes(nom)))) ecriture = true; },
    ForInStatement(n) { if (vise(n) && ((n.left.type === 'Identifier' && n.left.name === nom) || varDeclare(n.left) || (n.left.type !== 'VariableDeclaration' && nomsLies(n.left).includes(nom)))) ecriture = true; },
    VariableDeclaration(n) { if (vise(n) && n.kind === 'var' && n.declarations.some((d) => d !== sauf && d.init && nomsLies(d.id).includes(nom))) ecriture = true; },
    CallExpression(n) { if (vise(n) && n.callee.type === 'Identifier' && n.callee.name === 'eval') evalDirect = true; },
  });
  if (ecriture) return 'ecriture';
  return evalDirect ? 'eval' : null;
}

/** Formes qui produisent toujours une chaîne, quel que soit leur contenu : littéral, gabarit, concaténation avec `+`, `atob()`, `String.fromCharCode()`. */
function produitToujoursUneChaine(noeud) {
  return (noeud?.type === 'Literal' && typeof noeud.value === 'string') || noeud?.type === 'TemplateLiteral' ||
    (noeud?.type === 'BinaryExpression' && noeud.operator === '+') ||
    (noeud?.type === 'CallExpression' && (nomFinal(noeud.callee) === 'atob' || /(^|\.)String\.fromCharCode$/.test(nomPointe(noeud.callee) || '')));
}

/**
 * Écritures de la liaison `nom` de `portee` (initialisation ou affectation
 * visible dans `portee`) qui y placent une chaîne (voir
 * `produitToujoursUneChaine`) ou une donnée reçue par le widget (voir
 * `estSourceDonneeWidget`) ; `null` s'il n'y en a aucune. Un minuteur sur une
 * telle liaison exécute une chaîne dont l'analyse ne peut pas garantir le
 * contenu : sans ce contrôle, `let code = "fetch(…)"; setTimeout(code, 0)`
 * ne donnait qu'une information sans pénalité, quand `setTimeout("fetch(…)",
 * 0)` est audité (une liaison `let` n'est plus jamais résolue vers sa
 * valeur). `litteraux` rend les chaînes littérales écrites, pour que leur
 * contenu soit audité comme du code à leur propre emplacement. `ancetres`
 * sont ceux du site d'appel, dont `portee` fait partie : ils complètent ceux
 * de chaque écriture pour résoudre une donnée comme `r.Formule` depuis
 * l'endroit où elle est écrite.
 */
function ecrituresSuspectes(nom, portee, ancetres, walkAcorn) {
  const plages = portionsOmbragees(nom, portee, walkAcorn);
  const vise = (n) => !plages.some(([debut, fin]) => n.start >= debut && n.start < fin);
  const exterieurs = ancetres.slice(0, Math.max(0, ancetres.indexOf(portee)));
  let suspecte = false;
  const litteraux = [];
  const examiner = (valeur, ancetresEcriture) => {
    if (!valeur) return;
    if (produitToujoursUneChaine(valeur)) {
      suspecte = true;
      const texte = plierLitteraux(valeur) ?? decoderAtobLitteral(valeur) ?? decoderFromCharCodeLitteral(valeur);
      if (texte !== null) litteraux.push({ noeud: valeur, valeur: texte });
    } else if (estSourceDonneeWidget(valeur, [...exterieurs, ...ancetresEcriture, valeur])) {
      suspecte = true;
    }
  };
  walkAcorn.ancestor(portee, {
    VariableDeclarator(n, _etat, anc) { if (vise(n) && n.id.type === 'Identifier' && n.id.name === nom) examiner(n.init, anc); },
    AssignmentExpression(n, _etat, anc) { if (vise(n) && n.left.type === 'Identifier' && n.left.name === nom) examiner(n.right, anc); },
  });
  return suspecte ? { litteraux } : null;
}

/**
 * Vrai si `fonction` — un exécuteur `function(resolve, reject) {…}` (jamais
 * une fléchée, qui n'a pas son propre `arguments`) — référence `arguments`
 * n'importe où dans son corps. En mode non strict, `arguments[0] = x`
 * réaffecte silencieusement le paramètre nommé correspondant, contournant
 * toute vérification qui ne regarde que le nom `resolve`/`reject` lui-même
 * (relevé par la coordination le 2026-09-28). Conservateur à dessein : toute
 * référence, même une simple lecture, désarme l'exemption plutôt que
 * d'essayer de distinguer une lecture innocente d'une écriture, ou un
 * `arguments` imbriqué dans une fonction interne qui a le sien.
 */
function executeurUtiliseArguments(fonction, walkAcorn) {
  if (fonction.type !== 'FunctionExpression') return false;
  let trouve = false;
  walkAcorn.simple(fonction, { Identifier(n) { if (n.name === 'arguments') trouve = true; } });
  return trouve;
}

/**
 * Décode le contenu littéral d'un initialisateur, quelle que soit sa forme
 * (chaîne directe, concaténation de constantes, `atob(...)`,
 * `String.fromCharCode(...)`, ou un littéral non-chaîne comme `null`/un
 * nombre — voir `coercerLitteralNonChaine`). Partagé entre la résolution
 * `const` d'eval()/Function() et celle, plus large, d'un minuteur.
 */
function decoderInitialisateur(init) {
  return plierLitteraux(init) ?? decoderAtobLitteral(init) ?? decoderFromCharCodeLitteral(init) ?? coercerLitteralNonChaine(init);
}

/**
 * Vrai si seul le texte de `portee` peut écrire une liaison qu'elle déclare :
 * toute portée sauf le premier niveau d'un script classique. Là, une
 * fonction ou une `var` est une propriété de l'objet global, que tout autre
 * script de la page remplace sans écrire son nom (`window[k] = v`, un alias
 * de `window`, `Object.assign(window, …)`), et un `let` s'écrit depuis tout
 * autre script : la vérification « aucun autre fichier ne l'écrit » ne peut
 * pas le garantir. Seul un `const` y reste garanti. Le premier niveau d'un
 * module est local à ce module (vérifié dans Chromium par la coordination le
 * 2026-09-28) : un importeur ne peut pas écrire ce qu'il importe.
 */
const estPorteeLocale = (portee, estModule) => portee.type !== 'Program' || estModule;

/**
 * Valeur d'une liaison que le langage garantit au moment de l'appel
 * (décision de la coordination le 2026-09-28) :
 *   - un `const` initialisé par une expression de fonction ou un littéral
 *     (pliage compris, voir `decoderInitialisateur`) : aucune écriture, d'où
 *     qu'elle vienne, ne change sa valeur ;
 *   - un `let` ou une `var` d'une portée locale (voir `estPorteeLocale`)
 *     initialisé de même, par un seul déclarateur, et jamais écrit dans sa
 *     portée (mêmes écritures qu'`estReaffecte`, eval direct compris) : une
 *     telle liaison ne s'écrit que depuis le texte de sa portée. Avant son
 *     initialisation, elle vaut `undefined` (`var`) ou ne se lit pas
 *     (`let`) : ni l'un ni l'autre n'exécute de code. Le code transpilé en
 *     ES5, où tout `const` devient `var`, retrouve ainsi le traitement du
 *     `const` qu'il était.
 * Sinon, `motif` dit pourquoi : `partagee` (premier niveau d'un script
 * classique), `annexeB` (voir `fonctionDeBlocHissee`), `plusieurs`
 * déclarateurs initialisés, `illisible` (valeur initiale qui n'est ni une
 * fonction ni un littéral), `ecriture` ou `eval` (voir `estReaffecte`).
 * @returns {{fonction:true} | {litteral:string, init:object} | {motif:string}}
 */
function valeurGarantie(nom, liaison, { walkAcorn, estModule }) {
  let init;
  let sauf = null;
  if (liaison.kind === 'const') init = liaison.declarateur.init;
  else if (!estPorteeLocale(liaison.portee, estModule)) return { motif: 'partagee' };
  else if (liaison.kind === 'let') init = liaison.declarateur.init;
  else {
    if (liaison.annexeB) return { motif: 'annexeB' };
    const initialises = liaison.declarateurs.filter((d) => d.init);
    if (initialises.length > 1) return { motif: 'plusieurs' };
    if (!initialises.length || initialises[0].id.type !== 'Identifier') return { motif: 'illisible' };
    [sauf] = initialises;
    init = sauf.init;
  }
  const fonction = init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression';
  const litteral = fonction ? null : decoderInitialisateur(init);
  if (!fonction && litteral === null) return { motif: 'illisible' };
  const ecriture = liaison.kind === 'const' ? null : estReaffecte(nom, liaison.portee, walkAcorn, sauf);
  if (ecriture) return { motif: ecriture };
  return fonction ? { fonction: true } : { litteral, init };
}

const RAISON_PROPRIETE_GLOBALE = "est déclaré au premier niveau d'un script classique, comme une propriété de l'objet global que tout autre script de la page peut remplacer sans écrire son nom (`window[…] = …`, `Object.assign(window, …)`)";

/** Pourquoi une variable n'a pas de valeur garantie, selon le motif de `valeurGarantie`. */
function raisonVariable(kind, motif) {
  switch (motif) {
    case 'partagee': return kind === 'let' ? "est déclaré en `let` au premier niveau d'un script classique, où tout autre script de la page peut le réaffecter" : RAISON_PROPRIETE_GLOBALE;
    case 'annexeB': return 'est aussi le nom d\'une fonction déclarée dans un bloc imbriqué, qui en fait une `var` de la fonction englobante hors mode strict';
    case 'plusieurs': return 'est une variable `var` qui reçoit une valeur à plusieurs déclarations';
    case 'ecriture': return `est une variable \`${kind}\` que sa portée réécrit`;
    case 'eval': return `est une variable \`${kind}\` qu'un eval() direct de sa portée peut réécrire, puisqu'il y exécute son code`;
    default: return kind === 'const' ? 'est une constante dont la valeur ne se lit pas dans le code' : `est une variable \`${kind}\` dont la valeur initiale ne se lit pas dans le code`;
  }
}

/**
 * Résout un identifiant passé à un minuteur (`setTimeout`/`setInterval`), ou
 * à eval()/Function() quand il n'a pas de littéral garanti, vers l'une de
 * ces issues : une fonction garantie (jamais signalée), un littéral garanti
 * (audité comme le reste du code), une liaison qui reçoit une chaîne ou une
 * donnée ailleurs dans le code (`chaine-non-garantie`, traitée comme un
 * eval() dont l'argument ne peut pas être garanti), ou une valeur inconnue.
 * `raison` dit pourquoi la valeur n'est pas garantie, `motif` le résume
 * (voir `valeurGarantie`) pour choisir la remédiation.
 * Décision de la coordination le 2026-09-28, après plusieurs détournements
 * de l'ancienne approche fondée sur « pas de réaffectation détectée » : n'est
 * résolu que ce dont le LANGAGE garantit la valeur au moment de l'appel.
 *   - un `const`, ou un `let`/une `var` locale jamais écrite (voir
 *     `valeurGarantie`) ;
 *   - une déclaration de fonction seule de son nom dans une portée locale
 *     (voir `trouverLiaisonVisible`), sans aucune écriture possible dans
 *     cette portée (`estReaffecte`, eval direct compris) ;
 *   - le `resolve`/`reject` d'un exécuteur de Promise, aux mêmes conditions,
 *     plus l'absence d'`arguments` dans un exécuteur `function` (voir
 *     `executeurUtiliseArguments`).
 */
function resoudreArgument(noeud, { walkAcorn, ancetres, estModule }) {
  if (!noeud) return { type: 'inconnue' };
  if (noeud.type === 'ArrowFunctionExpression' || noeud.type === 'FunctionExpression') return { type: 'fonction' };
  if (noeud.type !== 'Identifier') return { type: 'autre' };

  // Une liaison non garantie qui reçoit une chaîne ou une donnée exécute un
  // contenu inconnu : même traitement qu'un eval() dont l'argument ne peut
  // pas être garanti (voir `ecrituresSuspectes`).
  const nonGarantie = (portee, raison, motif = null) => {
    const ecritures = ecrituresSuspectes(noeud.name, portee, ancetres, walkAcorn);
    return { type: ecritures ? 'chaine-non-garantie' : 'inconnue', litteraux: ecritures?.litteraux ?? [], raison, motif };
  };

  const liaison = trouverLiaisonVisible(noeud.name, ancetres);
  if (!liaison) return nonGarantie(ancetres[0], "n'est déclaré dans aucune portée visible de ce fichier");
  if (liaison.type === 'autre') return { type: 'inconnue', raison: 'est lié par une forme que l\'analyse ne suit pas (paramètre déstructuré, variable de boucle, `catch`, classe, import ou `with`)' };

  if (liaison.type === 'parametre') {
    const executeur = estExecuteurPromise(liaison.fonction, liaison.parent, liaison.index);
    // Toute la fonction, paramètres compris : la valeur par défaut d'un
    // troisième paramètre (`function (resolve, reject, x = (resolve = …))`)
    // s'évalue avant le corps et peut réécrire `resolve`.
    if (executeur && !estReaffecte(noeud.name, liaison.fonction, walkAcorn) && !executeurUtiliseArguments(liaison.fonction, walkAcorn)) return { type: 'fonction' };
    return nonGarantie(liaison.fonction, executeur
      ? "est le paramètre d'un exécuteur de Promise, mais peut être réécrit avant l'appel"
      : "est un paramètre, dont la valeur dépend de l'appelant");
  }

  // Seul un eval() direct du corps peut encore y déclarer une `var`
  // homonyme qui masque ce nom : `estReaffecte` le voit.
  if (liaison.type === 'nom-de-fonction') {
    if (!estReaffecte(noeud.name, liaison.fonction.body, walkAcorn)) return { type: 'fonction' };
    return nonGarantie(liaison.fonction.body, 'est le nom d\'une expression de fonction, mais un eval() de son corps peut le masquer');
  }

  if (liaison.type === 'fonction-nommee') {
    if (!estPorteeLocale(liaison.portee, estModule)) return nonGarantie(liaison.portee, RAISON_PROPRIETE_GLOBALE, 'partagee');
    const ecriture = estReaffecte(noeud.name, liaison.portee, walkAcorn);
    if (!ecriture) return { type: 'fonction' };
    return nonGarantie(liaison.portee, ecriture === 'eval'
      ? "est une fonction déclarée qu'un eval() direct de sa portée peut réécrire, puisqu'il y exécute son code"
      : 'est une fonction déclarée, mais réécrite dans sa portée', ecriture);
  }

  const valeur = valeurGarantie(noeud.name, liaison, { walkAcorn, estModule });
  if (valeur.fonction) return { type: 'fonction' };
  if (!valeur.motif) return { type: 'litteral', valeur: valeur.litteral, init: valeur.init };
  return nonGarantie(liaison.portee, raisonVariable(liaison.kind, valeur.motif), valeur.motif);
}

/**
 * Cœur du modèle « littéral audité, pas puni » (revu avec la coordination le
 * 2026-09-28 : `Function("return this")`, l'idiome lodash bundlé par l'API
 * Grist officielle elle-même, ne justifiait aucune sanction — C-CSP-01
 * épargne déjà `'unsafe-eval'` pour cette API). Si `texteBrut` se parse comme du JS valide, il
 * devient un fichier de PLUS dans la surface réellement auditée
 * (`ctx.fichiers`, pas une copie isolée) : chaque règle de l'axe C s'y
 * applique à sa propre sévérité (un eval() imbriqué y redevient critique),
 * ET les règles qui portent sur le WIDGET ENTIER (C-GRIST, qui agrège
 * `usagesGrist` sur tout `ctx.fichiers`, ou C-STOCK-01, dont la sévérité
 * dépend du README présent dans `ctx.fichiers`) le voient exactement comme
 * n'importe quel autre fichier — sans traitement spécial, donc sans
 * incitation inversée à cacher un appel dangereux dans une chaîne.
 *
 * Le fichier synthétique porte son PROPRE nom (« … (code littéral, ligne
 * N) ») et sa propre numérotation de ligne : un constat trouvé dedans
 * rapporte SA ligne dans le texte décodé, jamais une ligne recalculée par
 * rapport au fichier source — c'est le point précis que corrige cette
 * réécriture (l'ancien `analyserSiCodeLitteral` remappait
 * `ligne + c.ligne - 1`, faux dès que le littéral décodé ne correspond pas
 * ligne à ligne au texte source, par exemple un contenu base64 décodé).
 * Marqué `vendorise: true` : ni l'auteur du widget ni un tiers ne l'ont écrit
 * comme du code source à relire tel quel, donc hors du jugement de qualité
 * (axe A) et de lisibilité (axe B) — même raisonnement déjà appliqué au code
 * tiers embarqué. `litteralImbrique: true` l'exclut en plus des deux
 * endroits où « vendorise » aurait un sens différent du voulu : E-DEP-02 (ce
 * n'est pas une bibliothèque tierce à documenter) et F-ECO-01 (son poids est
 * déjà compté dans le fichier source qui le contient ; le compter une
 * deuxième fois gonflerait le poids réseau rapporté sans rapport avec la
 * réalité).
 *
 * Bornée en profondeur (`profondeur`) : un widget malveillant pourrait
 * sinon empiler des littéraux emboîtés pour épuiser l'analyse plutôt que
 * pour échapper à une détection précise.
 *
 * Retourne `{ constats, fichier? }` — `fichier` est le fichier synthétique
 * créé (utile à l'appelant pour poursuivre l'extraction en profondeur),
 * absent quand l'argument est calculé ou ne se parse pas.
 */
function traiterSiteConstruction(ctx, { fichierOrigine, ligneAppel, colonneAppel, extrait, texteBrut, profondeur, regle, titreConstruction, texteConstruction, remediationSupprimer, impactConstruction, referentielsSupp = [], worker = false, motifNonGaranti = "L'analyse statique ne peut pas garantir la valeur de son argument au moment de l'appel : ce qui sera réellement exécuté n'est pas lu." }) {
  const constatCalculeOuIllisible = (motif) => constat({
    regle, axe: 'C', severite: 'critique', bloquant: true, confiance: 'certain',
    titre: titreConstruction, fichier: fichierOrigine, ligne: ligneAppel, extrait,
    constat: `${texteConstruction} ${motif}`,
    impact: impactConstruction,
    remediation: remediationSupprimer,
    referentiels: ['CWE-95', REF_ANSSI, 'OWASP Top 10 A03:2021', ...referentielsSupp],
  });

  if (texteBrut === null) {
    return { constats: [constatCalculeOuIllisible(motifNonGaranti)] };
  }

  if (profondeur >= MAX_PROFONDEUR_CODE_IMBRIQUE) {
    // Le code au-delà de la profondeur n'est pas lu : un widget qui s'arrange pour que l'outil n'y arrive pas ne note pas mieux que
    // s'il s'était laissé lire. Le code imbriqué est du code que la page exécute : C (injection), E (chargements distants), F (hôtes
    // contactés) et B (leur documentation, B-DOC-03 et B-DOC-04) ne l'ont pas vu ; A ne juge pas un code littéral imbriqué (`vendorise`).
    return { constats: [constat({
      regle: 'C-XSS-03', axe: 'C', severite: 'critique', bloquant: true, confiance: 'certain', titre: 'Imbrication de code littéral trop profonde pour être auditée',
      axesEmpeches: ['B', 'C', 'E', 'F'],
      fichier: fichierOrigine, ligne: ligneAppel,
      constat: `Ce code contient une chaîne exécutable elle-même imbriquée au-delà de ${MAX_PROFONDEUR_CODE_IMBRIQUE} niveaux : l'outil n'a pas lu ce qui se trouve au-delà.`,
      impact: "Aucune raison légitime à ce niveau d'imbrication ; vise à épuiser l'analyse automatique ou à cacher du code au-delà de ce qu'elle lit. Ce qui n'a pas été lu s'exécute pourtant dans le navigateur de chaque agent.",
      remediation: 'Supprimer cette construction en cascade.',
      referentiels: ['CWE-95'],
    })] };
  }

  if (!parser(texteBrut)) {
    return { constats: [constatCalculeOuIllisible("Son contenu littéral ne se parse pas comme du JS valide : l'analyse ne peut pas l'auditer comme le reste du code.")] };
  }

  // La colonne du site d'appel désambiguïse deux constructions distinctes sur
  // la MÊME ligne (courant en code minifié/empaqueté) : sans elle, deux
  // fichiers synthétiques sans rapport entre eux portaient le même chemin —
  // relevé par la coordination le 2026-09-28.
  const chemin = `${fichierOrigine} (code littéral, ligne ${ligneAppel}${colonneAppel ? `, colonne ${colonneAppel}` : ''})`;
  const fichier = {
    chemin, contenu: texteBrut, lignes: texteBrut.split('\n'), ext: '.js',
    binaire: false, executee: true, vendorise: true, litteralImbrique: true,
    // Le code d'un Worker s'exécute hors du document : l'empreinte d'une import map de la page ne s'y applique pas (E-DEP-01).
    ...(worker ? { executeParUnWorker: true } : {}),
    // Origine réelle (fichier + ligne du site d'appel qui a produit ce
    // fichier synthétique) : sert à deux choses hors de cette fonction — ne
    // pas compter deux fois, dans une règle qui scanne le TEXTE brut (comme
    // F-SOUV-01), une référence déjà visible en clair dans le fichier
    // d'origine (un littéral direct la reproduit textuellement) ; et donner
    // aux formats d'export (SARIF) une localisation qui correspond à un
    // fichier réel du dépôt, plutôt qu'un chemin synthétique introuvable.
    origineReelle: { chemin: fichierOrigine, ligne: ligneAppel },
    taille: Buffer.byteLength(texteBrut, 'utf8'),
  };
  ctx.fichiers.push(fichier);

  return {
    fichier,
    constats: [constat({
      regle, axe: 'C', severite: 'mineur', bloquant: false, confiance: 'certain',
      titre: `${titreConstruction} (contenu littéral, audité comme du code du dépôt)`,
      fichier: fichierOrigine, ligne: ligneAppel, extrait,
      constat: `${texteConstruction} Son contenu est un littéral qui a pu être analysé comme le reste du code : chaque règle de sécurité s'y applique déjà, à sa propre sévérité (voir \`${chemin}\`).`,
      impact: "Reste un obstacle inutile à une politique de sécurité de contenu stricte, et une source de confusion en relecture, mais le contenu lui-même est audité comme n'importe quel autre fichier du dépôt.",
      remediation: remediationSupprimer,
      referentiels: ['CWE-95', ...referentielsSupp],
    })],
  };
}

const IMPACT_EXECUTION_CHAINE = "Toute donnée qui atteint cet appel devient du code exécuté avec l'accès du widget au document. C'est rédhibitoire pour un hébergement sur instance officielle, et cela empêche toute politique de sécurité de contenu stricte.";

const litterauxMaterialises = new WeakSet();

/**
 * Matérialise les chaînes littérales écrites dans une liaison que l'analyse
 * ne peut pas garantir (voir `ecrituresSuspectes`), chacune à son propre
 * emplacement : le constat critique du site d'appel dit que la valeur
 * exécutée n'est pas garantie, jamais que ces contenus échappent à l'audit.
 * Leur rappel mineur est omis, le constat critique le couvre. Plusieurs
 * sites d'appel peuvent lire la même liaison : chaque littéral n'est
 * matérialisé qu'une fois (le chemin synthétique est celui du littéral), et
 * n'est marqué qu'une fois matérialisé, pour qu'un texte qui ne se parse
 * qu'en corps de fonction (`return …`, lu par Function) le soit encore
 * après un eval() qui l'a lu en vain.
 */
function materialiserLitterauxEcrits(ctx, { unite, ligneDe, litteraux, profondeur, envelopper = false }) {
  for (const { noeud, valeur } of litteraux) {
    if (litterauxMaterialises.has(noeud)) continue;
    const { fichier } = traiterSiteConstruction(ctx, {
      fichierOrigine: unite.chemin, ligneAppel: ligneDe(noeud), colonneAppel: colonneDans(unite, noeud), extrait: extraireSource(unite.source, noeud),
      texteBrut: envelopper ? `(function(){${valeur}})` : valeur, profondeur, regle: 'C-XSS-03', titreConstruction: '', texteConstruction: '', remediationSupprimer: '', impactConstruction: '',
    });
    if (fichier) litterauxMaterialises.add(noeud);
  }
}

/**
 * Où déclarer une liaison du premier niveau d'un script classique pour que
 * le langage garantisse sa valeur (voir `estPorteeLocale`), en minuscule
 * initiale : le texte appelant dit ce qu'on y gagne.
 */
function ouDeclarer(nomArg, { fonction = false } = {}) {
  return `déclarer \`${nomArg}\` en \`const\`${fonction ? ` (\`const ${nomArg} = () => …\`)` : ''}, ou dans une fonction englobante ou un module (un \`<script type="module">\` écrit dans la page, ou un fichier qui contient un \`import\` ou un \`export\` ; sans l'un ni l'autre, un fichier peut toujours être chargé comme script classique)`;
}

/**
 * Pour une chaîne exécutée depuis une liaison non garantie : où la déclarer
 * pour que son contenu soit garanti et audité en place, `null` si le motif
 * n'y change rien. Un eval() direct peut réécrire toute liaison de sa portée
 * sauf un `const` : c'est alors la seule déclaration qui garantisse.
 */
function declarationQuiGarantit(nomArg, motif, { evalDirect = false } = {}) {
  if (motif === 'eval' || (motif === 'partagee' && evalDirect)) return `déclarer \`${nomArg}\` en \`const\``;
  if (motif === 'partagee') return ouDeclarer(nomArg);
  return null;
}

/** Pourquoi la valeur d'un identifiant passé à eval()/Function() ou à un minuteur n'est pas garantie, à la suite du texte de la construction. */
const motifIdentifiantNonGaranti = (nomArg, raison) => `L'analyse statique ne peut pas garantir la valeur de son argument au moment de l'appel : \`${nomArg}\` ${raison}.`;

/**
 * eval()/Function() (directs ou indirects). `envelopper` corrige la
 * sémantique de `Function`/`new Function` : leur corps s'exécute comme
 * l'intérieur d'une fonction (où `return` est valide), contrairement à
 * `eval()` ou au script d'un worker, qui s'exécutent en portée de script.
 * Un identifiant n'est résolu que si le langage garantit sa valeur au site
 * d'appel (voir `valeurGarantie`) : `const code = "…"; eval(code)` est audité
 * comme le littéral écrit en place ; tout autre identifiant reste une valeur
 * que l'analyse ne peut pas garantir, et le constat dit pourquoi. Les chaînes
 * littérales écrites dans une telle liaison restent auditées (voir
 * `materialiserLitterauxEcrits`).
 */
function traiterAppelExecution(ctx, { unite, ligneDe, n, argument, walkAcorn, ancetres, estModule, profondeur, titreConstruction, texteConstruction, remediationSupprimer, envelopper = false }) {
  let brut = decoderInitialisateur(argument);
  let motifNonGaranti;
  let remediation = remediationSupprimer;
  if (brut === null && argument?.type === 'Identifier') {
    const resolution = resoudreArgument(argument, { walkAcorn, ancetres, estModule });
    if (resolution.type === 'litteral') brut = resolution.valeur;
    else {
      if (resolution.type === 'chaine-non-garantie') materialiserLitterauxEcrits(ctx, { unite, ligneDe, litteraux: resolution.litteraux, profondeur, envelopper });
      if (resolution.raison) motifNonGaranti = motifIdentifiantNonGaranti(argument.name, resolution.raison);
      const declaration = declarationQuiGarantit(argument.name, resolution.motif, { evalDirect: n.callee.type === 'Identifier' && n.callee.name === 'eval' });
      if (declaration) remediation = `${remediationSupprimer} Si ce code doit rester, ${declaration} : son contenu est alors garanti, et audité comme du code écrit en place.`;
    }
  }
  const texteAnalyse = brut !== null && envelopper ? `(function(){${brut}})` : brut;
  return traiterSiteConstruction(ctx, {
    fichierOrigine: unite.chemin, ligneAppel: ligneDe(n), colonneAppel: colonneDans(unite, n), extrait: extraireSource(unite.source, n),
    texteBrut: texteAnalyse, profondeur, regle: 'C-XSS-03',
    titreConstruction, texteConstruction, remediationSupprimer: remediation, motifNonGaranti,
    impactConstruction: IMPACT_EXECUTION_CHAINE,
  }).constats;
}

/**
 * Sévérité du palier « source non résolue » de `constatMinuteurNonResolu`,
 * gardée à cet unique endroit : décision de la coordination du 2026-09-28,
 * mesurée sur 31 widgets honnêtes (25 widgets officiels de Grist et leurs
 * sous-modules, plus les dépôts de référence) — un « à vérifier » en majeur
 * ajoutait du bruit sur du code entièrement honnête (paramètres de callback,
 * polyfills, minifiés), jusqu'à 35 constats supplémentaires sur les gros
 * bundles. Ramené en simple signal pour la relecture humaine, sans pénalité ;
 * si Antoine choisit de pénaliser ce palier, ce seul mot change.
 */
const SEVERITE_MINUTEUR_NON_RESOLU = 'info';

/**
 * Palier « à vérifier » d'un minuteur. Sa remédiation dépend de la raison :
 * une fonction déclarée au premier niveau d'un script classique EST déjà une
 * fonction, « passer une fonction » n'y voudrait rien dire (relevé par la
 * coordination le 2026-09-28 sur printlabels.js) ; il faut la déclarer là où
 * le langage garantit sa valeur. Ailleurs, une fonction écrite sur place qui
 * appelle la valeur échoue si elle n'est pas une fonction, au lieu de
 * l'exécuter comme du code.
 */
function constatMinuteurNonResolu({ unite, ligneDe, n, nom, motif, nomArg = null, partagee = false }) {
  const remediation = partagee
    ? `${ouDeclarer(nomArg, { fonction: true }).replace(/^d/, 'D')}. Le langage garantit alors qu'aucun autre script ne la remplace.`
    : `Passer à \`${nom}\` une fonction écrite sur place (\`${nom}(() => ${nomArg ? `${nomArg}()` : '…'}, délai)\`) : une valeur qui ne serait pas une fonction y provoque une erreur au lieu d'être exécutée comme du code. À défaut, documenter dans le README la provenance de cette valeur.`;
  return constat({
    regle: 'C-XSS-04', axe: 'C', severite: SEVERITE_MINUTEUR_NON_RESOLU, bloquant: false, confiance: 'a_verifier',
    titre: `Source de ${nom} non résolue par l'analyse statique`,
    fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
    constat: motif,
    impact: "Si cette expression contient une chaîne au moment de l'appel, elle est évaluée comme du code, avec les mêmes conséquences qu'eval(). L'analyse statique ne peut ni le confirmer ni l'exclure depuis ce seul fichier.",
    remediation,
    referentiels: ['CWE-95', REF_GUIDE],
  });
}

/** Vrai si un opérande d'une concaténation `+` est lui-même toujours une chaîne : le résultat l'est alors, quel que soit l'autre opérande. */
function operandeChaine(noeud) {
  if (noeud?.type === 'BinaryExpression' && noeud.operator === '+') return operandeChaine(noeud.left) || operandeChaine(noeud.right);
  return produitToujoursUneChaine(noeud);
}

/**
 * Ce que le constat d'un minuteur affirme de son premier argument, selon ce
 * que l'analyse en sait vraiment. « Est une chaîne » n'est vrai que d'une
 * forme qui en produit toujours une : une donnée reçue (`r.Formule`) a un
 * type inconnu, une concaténation peut donner un nombre, un littéral non
 * chaîne est converti (relevé par la coordination le 2026-09-28).
 */
function formeArgumentMinuteur(nom, forme, nomArg, arg = null) {
  switch (forme) {
    case 'litteral': return {
      titre: `Littéral passé à ${nom} à la place d'une fonction (équivalent à eval)`,
      texte: `Le premier argument de \`${nom}\` est un littéral, pas une fonction : il est converti en chaîne, puis exécuté comme du code.`,
    };
    case 'concatenation': return {
      titre: `Concaténation passée à ${nom} (équivalent à eval)`,
      texte: operandeChaine(arg)
        ? `Le premier argument de \`${nom}\` est une concaténation dont un opérande est une chaîne : le résultat est toujours une chaîne, exécutée comme du code.`
        : `Le premier argument de \`${nom}\` est une concaténation, jamais une fonction : si l'un de ses opérandes est une chaîne au moment de l'appel, le résultat est une chaîne, exécutée comme du code.`,
    };
    case 'donnee':
      if (estAccesLocation(arg)) return {
        titre: `Adresse de la page passée à ${nom} (équivalent à eval)`,
        texte: `Le premier argument de \`${nom}\`, \`${nomPointe(arg)}\`, est lu dans l'adresse de la page, que n'importe quel lien peut fixer : c'est toujours une chaîne, exécutée comme du code.`,
      };
      if (estLectureStockageLocal(arg)) return {
        titre: `Valeur du stockage local passée à ${nom} (équivalent à eval)`,
        texte: `Le premier argument de \`${nom}\` est lu dans le stockage local, que n'importe quel script de cette origine peut remplir : c'est une chaîne (ou null), exécutée comme du code.`,
      };
      return {
        titre: `Donnée reçue par le widget passée à ${nom} (équivalent à eval)`,
        texte: `Le premier argument de \`${nom}\` provient d'une donnée reçue par le widget, dont le type n'est pas connu : si c'est une chaîne, elle est exécutée comme du code.`,
      };
    case 'liaison': return {
      titre: `Valeur qui peut être une chaîne passée à ${nom} (équivalent à eval)`,
      texte: `Le premier argument de \`${nom}\`, \`${nomArg}\`, reçoit une chaîne ou une donnée ailleurs dans le code : si c'en est une au moment de l'appel, elle est exécutée comme du code.`,
    };
    default: return {
      titre: `Chaîne de caractères passée à ${nom} (équivalent à eval)`,
      texte: `Le premier argument de \`${nom}\` est une chaîne, pas une fonction.`,
    };
  }
}

function traiterSiteConstructionMinuteur(ctx, { unite, ligneDe, n, nom, texteBrut, profondeur, forme = 'chaine', nomArg = null, raison = null, motif = null, arg = null }) {
  const { titre, texte } = formeArgumentMinuteur(nom, forme, nomArg, arg);
  const remediation = `Passer une fonction : \`${nom}(() => …, délai)\`.`;
  const declaration = declarationQuiGarantit(nomArg, motif);
  return traiterSiteConstruction(ctx, {
    fichierOrigine: unite.chemin, ligneAppel: ligneDe(n), colonneAppel: colonneDans(unite, n), extrait: extraireSource(unite.source, n),
    texteBrut, profondeur, regle: 'C-XSS-04',
    titreConstruction: titre,
    texteConstruction: texte,
    remediationSupprimer: declaration ? `${remediation} Si cette chaîne doit rester, ${declaration} : son contenu est alors garanti, et audité comme du code écrit en place.` : remediation,
    motifNonGaranti: raison ? motifIdentifiantNonGaranti(nomArg, raison) : undefined,
    impactConstruction: IMPACT_EXECUTION_CHAINE,
  }).constats;
}

/**
 * `setTimeout`/`setInterval` : Chromium compile en code TOUT argument qui
 * évalue en une chaîne, quelle que soit la syntaxe qui la produit
 * (`atob`, `String.fromCharCode`, concaténation, gabarit interpolé) — un
 * texte de chaîne, pas seulement quelques formes syntaxiques reconnues.
 * Une fonction manifeste (fléchée, ou un identifiant qui en résout une —
 * déclarée dans ce fichier, ou paramètre `resolve`/`reject` d'un exécuteur
 * de `new Promise(...)`, garanti par le langage) n'est jamais signalée.
 * Un identifiant qui résout vers une chaîne littérale ailleurs dans le
 * fichier est audité comme si elle était écrite en place. Tout le reste
 * (identifiant non résolu, appel de fonction, accès de membre, ternaire…)
 * reçoit un palier « à vérifier » plutôt que le silence d'avant :
 * `setTimeout(String.fromCharCode(...))`, `setTimeout(f())`,
 * `setTimeout(obj.m)` restaient muets (relevé par la coordination le
 * 2026-09-28) faute d'appartenir aux trois formes syntaxiques reconnues. Ce
 * palier est resté en simple info sans pénalité (voir
 * `SEVERITE_MINUTEUR_NON_RESOLU`) SAUF quand l'analyse reconnaît que la
 * valeur provient d'une donnée reçue par le widget (`estSourceDonneeWidget`)
 * : dans ce cas précis, elle est traitée exactement comme un eval() calculé
 * — critique et bloquant — sans quoi cacher `eval(r.Formule)` derrière
 * `setTimeout(r.Formule, 0)` notait mieux que l'écrire en clair (décision de
 * la coordination le 2026-09-28, après mesure sur 31 widgets honnêtes).
 */
function traiterMinuteur(ctx, { unite, ligneDe, n, nom, arg, ast, walkAcorn, ancetres, estModule, profondeur }) {
  if (!arg) return [];

  if (arg.type === 'ArrowFunctionExpression' || arg.type === 'FunctionExpression') return [];

  // `setTimeout(location.reload, 0)` passe une fonction, `setTimeout(location.hash.length)` un nombre : ni l'un ni l'autre ne se compile en code.
  if (['fonction', 'nombre'].includes(typeAccesLocation(arg))) return [];

  if (estSourceDonneeWidget(arg, ancetres)) {
    return traiterSiteConstructionMinuteur(ctx, { unite, ligneDe, n, nom, texteBrut: null, profondeur, forme: 'donnee', arg });
  }

  // Un identifiant est le seul cas où « inconnu » veut dire : peut-être une
  // fonction (le motif `setTimeout(callback, delai)`, très courant) — d'où
  // le palier « à vérifier », pas une critique systématique.
  if (arg.type === 'Identifier') {
    const resolution = resoudreArgument(arg, { walkAcorn, ancetres, estModule });
    if (resolution.type === 'fonction') return [];
    if (resolution.type === 'litteral') {
      return traiterSiteConstructionMinuteur(ctx, { unite, ligneDe, n, nom, texteBrut: resolution.valeur, profondeur, forme: coercerLitteralNonChaine(resolution.init) === null ? 'chaine' : 'litteral' });
    }
    if (resolution.type === 'chaine-non-garantie') {
      materialiserLitterauxEcrits(ctx, { unite, ligneDe, litteraux: resolution.litteraux, profondeur });
      return traiterSiteConstructionMinuteur(ctx, { unite, ligneDe, n, nom, texteBrut: null, profondeur, forme: 'liaison', nomArg: arg.name, raison: resolution.raison, motif: resolution.motif });
    }
    return [constatMinuteurNonResolu({
      unite, ligneDe, n, nom, nomArg: arg.name, partagee: resolution.motif === 'partagee',
      motif: `Le premier argument de \`${nom}\`, \`${arg.name}\`, ${resolution.raison} : l'analyse statique ne peut pas garantir qu'il s'agit encore d'une fonction au moment de l'appel.`,
    })];
  }

  // Un opérateur binaire AUTRE que `+` (soustraction, comparaison,
  // bit-à-bit…) ne produit JAMAIS de chaîne, quels que soient ses opérandes
  // (coercion numérique ou booléenne garantie par la spécification) : même
  // non résolu (`a - b` où ni `a` ni `b` n'est connu), le résultat ne peut
  // être qu'un nombre ou un booléen, jamais du texte attaquable. Le traiter
  // comme un candidat « chaîne garantie » produisait un faux bloquant sur
  // `setTimeout(a - b, …)` (relevé par la coordination le 2026-09-28) :
  // provablement sûr, donc aucun constat, pas même une information.
  if (arg.type === 'BinaryExpression' && arg.operator !== '+') return [];

  // Un littéral NON-chaîne (null, nombre, booléen) a une valeur ENTIÈREMENT
  // connue à la lecture — `ToString()` la détermine de façon déterministe,
  // ce n'est pas moins un littéral qu'une chaîne. `setTimeout(null, 1)` et
  // `setTimeout(0)` ressortaient à tort en critique+bloquant avec le texte
  // « calculé à l'exécution », alors que rien n'est calculé (relevé par la
  // coordination le 2026-09-28). Audité comme le reste du modèle du
  // littéral : mineur, jamais un faux bloquant.
  const nonChaineLitterale = coercerLitteralNonChaine(arg);
  if (nonChaineLitterale !== null) {
    return traiterSiteConstructionMinuteur(ctx, { unite, ligneDe, n, nom, texteBrut: nonChaineLitterale, profondeur, forme: 'litteral' });
  }

  // Formes qui produisent TOUJOURS une chaîne, quel que soit leur contenu
  // (littéral, gabarit, concaténation avec `+`, atob()/String.fromCharCode())
  // : si le contenu ne se replie pas en littéral, il est réellement
  // « calculé à l'exécution », au même titre qu'un eval() à argument calculé
  // — pas une simple inconnue à vérifier, `traiterSiteConstruction`
  // (texteBrut===null) s'en charge.
  if (produitToujoursUneChaine(arg)) {
    const texteBrut = plierLitteraux(arg) ?? decoderAtobLitteral(arg) ?? decoderFromCharCodeLitteral(arg);
    return traiterSiteConstructionMinuteur(ctx, { unite, ligneDe, n, nom, texteBrut, profondeur, forme: texteBrut === null && arg.type === 'BinaryExpression' ? 'concatenation' : 'chaine', arg });
  }

  // Le reste (accès de membre, appel de fonction quelconque, ternaire…) n'a
  // pas la garantie de produire une chaîne : ni le silence d'avant, ni une
  // critique systématique, le même palier « à vérifier » qu'un identifiant
  // non résolu — `setTimeout(f())`, `setTimeout(obj.m)` restaient muets
  // (relevé par la coordination le 2026-09-28).
  return [constatMinuteurNonResolu({
    unite, ligneDe, n, nom,
    motif: `Le premier argument de \`${nom}\` n'est ni une fonction ni une chaîne littérale reconnue : son contenu réel n'est connu qu'à l'exécution.`,
  })];
}

/** `new Worker(...)`/`new SharedWorker(...)` construit depuis du code en chaîne (voir `classifierSourceWorker`). */
function traiterWorker(ctx, { unite, ligneDe, n, nomWorker, profondeur }) {
  const categorie = classifierSourceWorker(n.arguments[0]);

  if (categorie === 'code-en-chaine') {
    return traiterSiteConstruction(ctx, {
      fichierOrigine: unite.chemin, ligneAppel: ligneDe(n), colonneAppel: colonneDans(unite, n), extrait: extraireSource(unite.source, n),
      texteBrut: extraireCodeLitteralWorker(n.arguments[0]), profondeur, regle: 'C-XSS-07',
      titreConstruction: `${nomWorker} construit depuis du code assemblé en chaîne dans le dépôt`,
      texteConstruction: `Le code exécuté par ce ${nomWorker} est fourni sous forme de chaîne écrite dans le dépôt (\`Blob\` ou URL \`data:\`), pas comme un fichier séparé.`,
      remediationSupprimer: `Déplacer ce code dans un fichier de worker séparé, chargé par \`new ${nomWorker}('./chemin/local.js')\` : il redevient un fichier du dépôt, lisible et audité comme le reste du widget.`,
      impactConstruction: "Équivalent fonctionnel d'eval() : ce code s'exécute avec les privilèges réseau du widget dès la construction du worker, et rien de son contenu — par exemple un appel vers un domaine externe — n'est lu par l'analyse statique, qui ne lit que des fichiers.",
      worker: true,
    }).constats;
  }

  if (categorie === 'non-resolue') {
    return [constat({
      regle: 'C-XSS-07', axe: 'C', severite: 'majeur', bloquant: false, confiance: 'a_verifier',
      titre: `Source de ${nomWorker} non résolue par l'analyse statique`,
      fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
      constat: `La source passée à ${nomWorker} n'est ni un chemin de fichier littéral ni un motif reconnu : elle peut provenir d'une variable construite ailleurs dans le code.`,
      impact: "L'analyse statique ne lit que des fichiers déclarés en clair : une source calculée peut pointer vers du code jamais vu par aucune règle, y compris une URL blob: ou data: assemblée dans une instruction précédente.",
      remediation: `Utiliser un chemin de fichier littéral (\`new ${nomWorker}('./chemin/local.js')\`), ou documenter dans le README la provenance exacte de cette source.`,
      referentiels: [REF_GUIDE, 'CWE-95'],
    })];
  }

  return [];
}

/**
 * Matérialise en tête de l'axe C (premier élément de `reglesC`, avant même
 * `analyserAccesGrist`) tout code littéral fourni en chaîne — à
 * `eval`/eval indirect/`Function()`/`new Function()`/`setTimeout`/
 * `setInterval`/`new Worker(...)` — comme des fichiers de plus dans
 * `ctx.fichiers`, avant que la moindre autre règle de cet axe (ou de l'axe B)
 * ne s'exécute. Itère à profondeur croissante (un littéral peut lui-même
 * contenir un eval()) jusqu'à `MAX_PROFONDEUR_CODE_IMBRIQUE`.
 */
export function preparerCodeExecuteEnChaine(ctx) {
  const constats = [];
  let frontiere = ctx.fichiers.filter((f) => f.executee && !f.binaire);
  let profondeur = 0;

  // `<=` et non `<` : le dernier passage, à `profondeur === MAX`, ne
  // matérialise plus rien (voir le garde-fou dans `traiterSiteConstruction`)
  // mais scanne quand même la dernière frontière pour émettre le constat
  // « imbrication trop profonde » — sans ce passage, un littéral qui
  // dépasse la limite serait tronqué en silence plutôt que signalé.
  while (frontiere.length && profondeur <= MAX_PROFONDEUR_CODE_IMBRIQUE) {
    const nouveaux = [];
    for (const f of frontiere) {
      // Un fichier à la fois (la frontière grandit pendant le parcours), mais l'illisible se relève dans le contexte de l'audit.
      pourChaqueUniteJs({ fichiers: [f] }, { releverDans: ctx }, ({ ast, ligneDe, walk: walkAcorn, unite }) => {
        if (!ast) return;
        const avant = ctx.fichiers.length;
        const sousAlias = nomSousAlias(ctx);
        // Le premier niveau d'un module n'est pas partagé avec les autres
        // scripts de la page (voir `estPorteeLocale`) : seul le langage en
        // décide, par la syntaxe du fichier ou l'élément qui le contient.
        const estModule = unite.module || syntaxeDeModule(ast);
        // `ancestor` (pas `simple`) : `traiterMinuteur` et `traiterAppelExecution`
        // ont besoin de la chaîne des ancêtres du site d'appel pour résoudre un
        // identifiant vers la liaison la plus proche qui le lie, quelle que
        // soit sa nature (voir `trouverLiaisonVisible`).
        walkAcorn.ancestor(ast, {
          CallExpression(n, _state, ancetres) {
            const nom = sousAlias(n.callee) || '';
            if (/(^|\.)eval$/.test(nom)) {
              constats.push(...traiterAppelExecution(ctx, {
                unite, ligneDe, n, argument: n.arguments[0], ast, walkAcorn, ancetres, estModule, profondeur,
                titreConstruction: 'Exécution de code arbitraire via eval()',
                texteConstruction: '`eval()` est appelé dans le code exécuté du widget.',
                remediationSupprimer: "Supprimer l'appel. Pour interpréter des données, utiliser `JSON.parse` ; pour une logique configurable, un interpréteur restreint écrit explicitement.",
              }));
            } else if (n.callee.type === 'SequenceExpression' && n.callee.expressions.at(-1)?.type === 'Identifier' && n.callee.expressions.at(-1).name === 'eval') {
              constats.push(...traiterAppelExecution(ctx, {
                unite, ligneDe, n, argument: n.arguments[0], ast, walkAcorn, ancetres, estModule, profondeur,
                titreConstruction: 'Exécution de code arbitraire via eval() indirect',
                texteConstruction: "La forme `(0, eval)(...)` (ou équivalente) appelle `eval` indirectement.",
                remediationSupprimer: "Supprimer l'appel. Pour interpréter des données, utiliser `JSON.parse` ; pour une logique configurable, un interpréteur restreint écrit explicitement.",
              }));
            }

            if (nom.split('.').pop() === 'Function') {
              constats.push(...traiterAppelExecution(ctx, {
                unite, ligneDe, n, argument: n.arguments.at(-1), ast, walkAcorn, ancetres, estModule, profondeur, envelopper: true,
                titreConstruction: 'Construction de code à la volée via Function() (sans new)',
                texteConstruction: '`Function(...)` sans `new` compile une chaîne en fonction exécutable, exactement comme `new Function(...)` : l\'appel fonctionne dans les deux cas.',
                remediationSupprimer: 'Supprimer cet usage.',
              }));
            }

            if (/^(setTimeout|setInterval)$/.test(nom.split('.').pop())) {
              constats.push(...traiterMinuteur(ctx, { unite, ligneDe, n, nom, arg: n.arguments[0], ast, walkAcorn, ancetres, estModule, profondeur }));
            }
          },
          NewExpression(n, _state, ancetres) {
            const nomConstruit = (sousAlias(n.callee) || '').split('.').pop();
            if (nomConstruit === 'Function') {
              constats.push(...traiterAppelExecution(ctx, {
                unite, ligneDe, n, argument: n.arguments.at(-1), ast, walkAcorn, ancetres, estModule, profondeur, envelopper: true,
                titreConstruction: 'Construction de code à la volée via new Function()',
                texteConstruction: '`new Function(...)` compile une chaîne en fonction exécutable.',
                remediationSupprimer: 'Supprimer cet usage.',
              }));
            }
            if (/^(Worker|SharedWorker)$/.test(nomConstruit)) {
              constats.push(...traiterWorker(ctx, { unite, ligneDe, n, nomWorker: nomConstruit, profondeur }));
            }
          },
        });
        // Tout fichier ajouté pendant ce passage (par traiterSiteConstruction,
        // via traiterAppelExecution/traiterMinuteur/traiterWorker) entre dans
        // la frontière du niveau suivant, pour détecter un eval() imbriqué
        // dans un eval() déjà littéral.
        for (let i = avant; i < ctx.fichiers.length; i++) nouveaux.push(ctx.fichiers[i]);
      });
    }
    frontiere = nouveaux;
    profondeur++;
  }

  return constats;
}

/** Le texte écrit en toutes lettres dans une chaîne assemblée (`'<b>' + x + '</b>'` donne `'<b></b>'`) : ce qui dit si la valeur mêle du balisage à du calculé. */
function texteEcrit(n) {
  if (n.type === 'Literal') return typeof n.value === 'string' ? n.value : '';
  if (n.type === 'TemplateLiteral') return n.quasis.map((q) => q.value.cooked ?? '').join('');
  if (n.type === 'BinaryExpression' && n.operator === '+') return texteEcrit(n.left) + texteEcrit(n.right);
  return '';
}
/** Du balisage écrit dans le code, complété à l'exécution : ce qu'une insertion de HTML reçoit quand le code assemble `'<li>' + nom + '</li>'`. */
const estHtmlAssemble = (n) => !!n && estDynamique(n) && /<[a-z!/]/i.test(texteEcrit(n));
/** jQuery reçoit une chaîne qui contient du balisage et l'interprète comme du HTML : `$(html)` et ces méthodes. Le `append` d'un élément natif, lui, insère du texte. */
const METHODES_HTML_DE_JQUERY = new Set(['append', 'prepend', 'before', 'after', 'replaceWith', 'wrap', 'wrapAll', 'wrapInner']);
/** Un objet jQuery, à son origine : `$(…)`, `jQuery(…)`, ou un nom, une propriété qui commence par `$` (`$liste`, `this.$el`), suivis d'une chaîne d'appels (`$liste.find('.x')`). */
function estObjetJQuery(n) {
  while (n) {
    if (n.type === 'CallExpression') {
      if (/^(?:window\.)?(?:\$|jQuery)$/.test(nomPointe(n.callee) || '')) return true;
      n = n.callee;
    } else if (n.type === 'MemberExpression') {
      if (!n.computed && /^\$./.test(n.property.name ?? '')) return true;
      n = n.object;
    } else return n.type === 'Identifier' && /^\$./.test(n.name);
  }
  return false;
}
const CIBLES_HTML = /^(innerHTML|outerHTML|srcdoc)$/;

export function analyserInjections(ctx) {
  const constats = [];
  // Les affectations de HTML *constant* ne sont pas un risque d'injection : on
  // les compte pour les restituer en une seule ligne d'information, au lieu de
  // noyer les vraies injections sous des dizaines de constats sans enjeu.
  const htmlConstant = [];

  const { sousAlias, global, estLocation, balise } = designationsGlobales(ctx);
  // Un `<script>` créé par le code dont le `type` est fixé quelque part (`application/json`, `importmap`) ne porte pas du code : son texte n'est pas exécuté.
  const scriptsTypes = new Set();
  if ([...elementsCrees(ctx).values()].includes('script')) {
    pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, walk }) => {
      walk.simple(ast, {
        AssignmentExpression(n) { if (n.left.type === 'MemberExpression' && !n.left.computed && n.left.property.name === 'type' && n.left.object.type === 'Identifier') scriptsTypes.add(n.left.object.name); },
        CallExpression(n) { if (n.callee.type === 'MemberExpression' && n.callee.property.name === 'setAttribute' && n.callee.object.type === 'Identifier' && chaineLitterale(n.arguments[0]) === 'type') scriptsTypes.add(n.callee.object.name); },
      });
    });
  }

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite, fichier }) => {
    if (!ast) return;

    walk.simple(ast, {
      AssignmentExpression(n) {
        if (n.left.type !== 'MemberExpression' && n.left.type !== 'Identifier') return;
        const nom = sousAlias(n.left) || '';
        // `location = 'javascript:…'` et `window.location = …` : la navigation exécute le code, comme pour `location.href`.
        const versLocation = estLocation(n.left);

        if ((versLocation || (n.left.type === 'MemberExpression' && /^(href|src|action|formaction)$/i.test(nom.split('.').pop()))) && debuteParSchema(n.right, 'javascript')) {
          constats.push(constat({
            regle: 'C-XSS-03', axe: 'C', severite: 'critique', bloquant: true, confiance: 'certain',
            titre: 'Exécution de code arbitraire via une URL javascript:',
            fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
            constat: `Le code affecte à \`${nom}\` une URL de schéma \`javascript:\`.`,
            impact: "Une URL `javascript:` exécute son contenu comme du code dès la navigation (ou immédiatement pour `location`) — même risque qu'`eval()`, sous un déguisement qui échappe à une recherche de texte sur `eval(`.",
            remediation: "Supprimer cette URL. Utiliser un gestionnaire d'évènement (`addEventListener('click', ...)`) plutôt qu'un lien `javascript:`.",
            referentiels: ['CWE-95', REF_ANSSI, 'OWASP Top 10 A03:2021'],
          }));
          return;
        }

        if (n.left.type !== 'MemberExpression') return;

        // `script.textContent = code`, sur un `<script>` que le code a créé et dont il n'a pas fixé le `type` : du code assemblé en chaîne, exécuté une fois l'élément inséré.
        if (!n.left.computed && /^(textContent|text|innerText)$/.test(n.left.property.name) && estDynamique(n.right) && balise(n.left.object) === 'script' &&
            !(n.left.object.type === 'Identifier' && scriptsTypes.has(n.left.object.name))) {
          constats.push(constat({
            regle: 'C-XSS-04', axe: 'C', severite: 'majeur', confiance: 'probable',
            titre: 'Code assemblé en chaîne donné à un élément <script>',
            fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
            constat: `Le code donne à \`${nom}\` du texte construit à l'exécution, sur un élément \`<script>\` qu'il a créé et dont il ne fixe pas le \`type\`.`,
            impact: "Un `<script>` sans `type` exécute son texte comme du JavaScript dès qu'il est inséré dans la page : même risque qu'`eval()`, sous une forme que la recherche de `eval(` ne voit pas, et le code n'est lu par aucune règle puisqu'il n'existe qu'à l'exécution.",
            remediation: "Supprimer cette construction de code. Si le texte est une donnée (JSON, carte d'import), fixer le `type` de l'élément avant de lui donner son texte.",
            referentiels: ['CWE-95', REF_ANSSI, 'OWASP Top 10 A03:2021'],
          }));
          return;
        }

        if (!SINKS_HTML.test(nom)) return;
        if (!estDynamique(n.right)) {
          htmlConstant.push({ fichier: unite.chemin, ligne: ligneDe(n) });
          return;
        }
        constats.push(constat({
          regle: 'C-XSS-01', axe: 'C', severite: 'majeur', confiance: 'probable',
          titre: `Écriture de HTML dynamique dans le DOM (${nom.split('.').pop()})`,
          fichier: unite.chemin, ligne: ligneDe(n),
          extrait: extraireSource(unite.source, n),
          constat: `Le code affecte à \`${nom}\` une valeur construite à l'exécution.`,
          impact: "Si la valeur provient d'une cellule Grist, un agent qui saisit `<img src=x onerror=...>` dans une cellule fait exécuter du code dans le widget — donc avec l'accès au document que l'agent lui a accordé. Dans un document partagé, cela permet à un contributeur d'attaquer ses collègues.",
          remediation: "Utiliser `textContent` pour du texte, ou construire les nœuds avec `document.createElement`. Si du HTML riche est indispensable, passer par un assainisseur (DOMPurify) embarqué dans le dépôt, et le documenter.",
          referentiels: ['OWASP Top 10 A03:2021 — Injection', 'CWE-79'],
        }));
      },
      CallExpression(n) {
        const nom = sousAlias(n.callee) || '';

        // `location.assign('javascript:…')`, `location.replace(…)`, `window.open('javascript:…')`
        if (n.arguments.length && debuteParSchema(n.arguments[0], 'javascript') &&
            ((n.callee.type === 'MemberExpression' && !n.callee.computed && /^(assign|replace)$/.test(n.callee.property.name) && estLocation(n.callee.object)) ||
             /^(?:(?:window|self|globalThis)\.)*open$/.test(global(n.callee)))) {
          constats.push(constat({
            regle: 'C-XSS-03', axe: 'C', severite: 'critique', bloquant: true, confiance: 'certain',
            titre: 'Exécution de code arbitraire via une URL javascript:',
            fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
            constat: `Le code appelle \`${nom}\` avec une URL de schéma \`javascript:\`.`,
            impact: "Une URL `javascript:` exécute son contenu comme du code dès la navigation — même risque qu'`eval()`, sous un déguisement qui échappe à une recherche de texte sur `eval(`.",
            remediation: "Supprimer cette URL. Utiliser un gestionnaire d'évènement (`addEventListener('click', ...)`) plutôt qu'un lien `javascript:`.",
            referentiels: ['CWE-95', REF_ANSSI, 'OWASP Top 10 A03:2021'],
          }));
        }

        const htmlDynamique = (titre, constatTexte, impact) => constats.push(constat({
          regle: 'C-XSS-01', axe: 'C', severite: 'majeur', confiance: 'probable',
          titre, fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n), constat: constatTexte, impact,
          remediation: "Utiliser `textContent` pour du texte, ou construire les nœuds avec `document.createElement`. Si du HTML riche est indispensable, passer par un assainisseur (DOMPurify) embarqué dans le dépôt, et le documenter.",
          referentiels: ['OWASP Top 10 A03:2021 — Injection', 'CWE-79'],
        }));
        // `el.setHTMLUnsafe(x)` et `Document.parseHTMLUnsafe(x)` : l'analyse du HTML sans l'assainisseur du navigateur.
        if (/(^|\.)(setHTMLUnsafe|parseHTMLUnsafe)$/.test(nom) && estDynamique(n.arguments[0])) {
          htmlDynamique(`HTML dynamique donné à ${nom.split('.').pop()}()`, "L'argument est construit à l'exécution.",
            "`setHTMLUnsafe` et `parseHTMLUnsafe` interprètent le balisage sans l'assainissement de `setHTML` : scripts en ligne et gestionnaires d'évènements y sont conservés. Une donnée de cellule devient du code exécuté dans le widget.");
        }
        // `Object.assign(el, { innerHTML: x })` : la même écriture que `el.innerHTML = x`.
        if (nom === 'Object.assign') {
          for (const arg of n.arguments.slice(1)) {
            if (arg.type !== 'ObjectExpression') continue;
            const p = arg.properties.find((q) => q.type === 'Property' && !q.computed && CIBLES_HTML.test(String(q.key.name ?? q.key.value)) && estDynamique(q.value));
            if (p) htmlDynamique(`Écriture de HTML dynamique dans le DOM (${p.key.name ?? p.key.value} par Object.assign)`, `Le code affecte à \`${p.key.name ?? p.key.value}\`, par \`Object.assign\`, une valeur construite à l'exécution.`,
              "Même risque qu'une affectation à `innerHTML` : une donnée de cellule interprétée comme du balisage devient du code exécuté dans le widget.");
          }
        }
        // jQuery : `$('<li>' + nom + '</li>')`, `$liste.append('<li>' + nom + '</li>')` : la chaîne qui contient du balisage est lue comme du HTML.
        const jqueryConstruit = n.callee.type === 'Identifier' && /^(?:\$|jQuery)$/.test(n.callee.name) && estHtmlAssemble(n.arguments[0]);
        const jqueryInsere = n.callee.type === 'MemberExpression' && !n.callee.computed && METHODES_HTML_DE_JQUERY.has(n.callee.property.name) &&
          estObjetJQuery(n.callee.object) && n.arguments.some(estHtmlAssemble);
        if (jqueryConstruit || jqueryInsere) {
          constats.push(constat({
            regle: 'C-XSS-05', axe: 'C', severite: 'majeur', confiance: 'probable',
            titre: `HTML assemblé donné à jQuery (${jqueryConstruit ? '$(…)' : `.${n.callee.property.name}()`})`,
            fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
            constat: "Une chaîne qui mêle du balisage écrit dans le code et des valeurs calculées à l'exécution est donnée à jQuery, qui l'interprète comme du HTML.",
            impact: "Une valeur de cellule qui contient `<img src=x onerror=…>` devient du code exécuté dans le widget, donc avec l'accès au document que l'agent lui a accordé : c'est `innerHTML` sous un autre nom.",
            remediation: "Construire l'élément (`$('<li>').text(nom)`) au lieu d'assembler du balisage, ou assainir la valeur avant de l'insérer.",
            referentiels: ['OWASP Top 10 A03:2021 — Injection', 'CWE-79'],
          }));
        }

        if (/insertAdjacentHTML$/.test(nom) && estDynamique(n.arguments[1])) {
          constats.push(constat({
            regle: 'C-XSS-01', axe: 'C', severite: 'majeur', confiance: 'probable',
            titre: 'Insertion de HTML dynamique via insertAdjacentHTML',
            fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
            constat: 'Le second argument est construit à l\'exécution.',
            impact: "Même risque que `innerHTML` : une donnée de cellule interprétée comme du balisage devient du code exécuté dans le widget.",
            remediation: "Utiliser `textContent` pour du texte, ou construire les nœuds avec `document.createElement`. Si du HTML riche est indispensable, passer par un assainisseur (DOMPurify) embarqué dans le dépôt, et le documenter.",
            referentiels: ['OWASP Top 10 A03:2021', 'CWE-79'],
          }));
        }

        if (/(^|\.)document\.write(ln)?$/.test(nom)) {
          constats.push(constat({
            regle: 'C-XSS-02', axe: 'C', severite: 'majeur', confiance: 'certain',
            titre: 'Usage de document.write()',
            fichier: unite.chemin, ligne: ligneDe(n),
            constat: '`document.write()` écrit directement dans le flux du document.',
            impact: "Interprète son argument comme du balisage, bloque l'analyse de la page et est incompatible avec une politique de sécurité de contenu stricte.",
            remediation: "Injecter le contenu voulu au chargement avec `document.createElement` / `textContent` sur un conteneur déjà présent dans le HTML, plutôt qu'en réécrivant le flux du document.",
            referentiels: ['CWE-79'],
          }));
        }

        // eval()/eval indirect/Function()/new Function()/setTimeout/setInterval/
        // new Worker(code en chaîne) : détectés et matérialisés en tête de
        // l'axe C par `preparerCodeExecuteEnChaine`, avant que cette règle ne
        // s'exécute — voir sa documentation pour le raisonnement (le widget
        // entier doit voir ce code, pas seulement un fragment isolé).

        if (/(^|\.)createContextualFragment$/.test(nom) && estDynamique(n.arguments[0])) {
          constats.push(constat({
            regle: 'C-XSS-01', axe: 'C', severite: 'majeur', confiance: 'probable',
            titre: 'Fragment HTML construit depuis une chaîne dynamique (createContextualFragment)',
            fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
            constat: "Le code construit un fragment HTML depuis une chaîne calculée à l'exécution.",
            impact: "Une fois ce fragment inséré dans le document (`appendChild`, etc.), tout balisage qu'il contient s'exécute comme du HTML natif : même risque qu'une affectation dynamique à `innerHTML`.",
            remediation: "Construire les nœuds avec `document.createElement`/`textContent`, ou passer par un assainisseur (DOMPurify) avant d'appeler `createContextualFragment`.",
            referentiels: ['OWASP Top 10 A03:2021', 'CWE-79'],
          }));
        }

        if (/(^|\.)setAttribute$/.test(nom) && n.callee.type === 'MemberExpression' &&
            /^(href|src|action|formaction)$/i.test(chaineLitterale(n.arguments[0]) || '') &&
            debuteParSchema(n.arguments[1], 'javascript')) {
          constats.push(constat({
            regle: 'C-XSS-03', axe: 'C', severite: 'critique', bloquant: true, confiance: 'certain',
            titre: 'Exécution de code arbitraire via une URL javascript:',
            fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n),
            constat: `Le code appelle \`setAttribute\` pour donner à un attribut de navigation une URL de schéma \`javascript:\`.`,
            impact: "Une URL `javascript:` exécute son contenu comme du code dès la navigation — même risque qu'`eval()`, sous un déguisement qui échappe à une recherche de texte sur `eval(`.",
            remediation: "Supprimer cette URL. Utiliser un gestionnaire d'évènement (`addEventListener('click', ...)`) plutôt qu'un lien `javascript:`.",
            referentiels: ['CWE-95', REF_ANSSI, 'OWASP Top 10 A03:2021'],
          }));
        }

        // jQuery .html(x) avec argument dynamique
        if (/\.html$/.test(nom) && n.arguments.length === 1 && estDynamique(n.arguments[0])) {
          constats.push(constat({
            regle: 'C-XSS-05', axe: 'C', severite: 'mineur', confiance: 'probable',
            titre: 'Appel .html() avec une valeur dynamique (motif jQuery)',
            fichier: unite.chemin, ligne: ligneDe(n),
            constat: 'Un appel `.html(valeur)` reçoit une valeur construite à l\'exécution.',
            impact: 'Si l\'objet est un objet jQuery, la valeur est interprétée comme du balisage.',
            remediation: 'Utiliser `.text()` pour du texte.',
            referentiels: ['CWE-79'],
          }));
        }
      },
    });

  });

  if (htmlConstant.length) {
    const fichiers = [...new Set(htmlConstant.map((e) => e.fichier))];
    constats.push(constat({
      regle: 'C-XSS-06', axe: 'C', severite: 'info', confiance: 'certain',
      titre: `${htmlConstant.length} écriture(s) de HTML constant via innerHTML`,
      fichier: fichiers[0], ligne: htmlConstant[0].ligne,
      constat: `Le code affecte du balisage littéral à \`innerHTML\` à ${htmlConstant.length} endroit(s), répartis sur ${fichiers.length} fichier(s).`,
      impact: "Aucun risque d'injection tant que le contenu reste littéral. Mentionné pour mémoire : ces emplacements deviennent dangereux le jour où une variable y est interpolée, et ils sont donc à surveiller en revue.",
      remediation: "Aucune action requise. Si une valeur dynamique doit un jour y entrer, basculer sur `textContent` ou `createElement` à ce moment-là.",
      preuve: { emplacements: htmlConstant },
    }));
  }

  return constats;
}

/** Une `<meta http-equiv="Content-Security-Policy">` telle que Chromium la lit : nom de l'en-tête insensible à la casse (sans rogner d'espaces). */
const estMetaCsp = (b) => b.nom === 'meta' && b.ns === 'html' && (b.attributs.get('http-equiv') ?? '').toLowerCase() === 'content-security-policy';

/** Vrai si la balise déclare au moins une directive : sans attribut `content`, ou avec un contenu qui n'en a aucune (`""`, `" "`, `";"`), Chromium n'applique aucune politique. */
const aUneDirective = (b) => (b.attributs.get('content') ?? '').split(';').some((partie) => partie.trim() !== '');

/** Pourquoi Chromium n'applique pas cette balise CSP, dit au lecteur. */
function raisonMetaCspInerte(b) {
  if (b.dansTemplate) return 'elle est dans un `<template>`';
  if (!b.dansTete) return "elle n'est plus dans `<head>` (après `</head>`, `<body>` ou du contenu)";
  return b.attributs.has('content') ? "son attribut `content` ne déclare aucune directive" : "elle n'a pas d'attribut `content`";
}

/**
 * Les directives d'une CSP (`directive source source…; …`) : `{ 'script-src': ['\'self\''], … }`, noms en minuscules. Une directive répétée garde la première, comme le navigateur.
 */
function directivesDeCsp(contenu) {
  const directives = {};
  for (const part of String(contenu ?? '').split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const nom = tokens[0].toLowerCase();
    if (!(nom in directives)) directives[nom] = tokens.slice(1);
  }
  return directives;
}

/** Une source qui ouvre toute l'Internet : le joker, ou un schéma entier (`https:`) sans hôte. */
const SOURCES_OUVERTES = new Set(['*', 'http:', 'https:', 'ws:', 'wss:']);
/** La CSP ne limite pas les destinations des requêtes sortantes : `connect-src`, à défaut `default-src`, est absente ou ouvre toute l'Internet. */
function connexionsOuvertes(directives) {
  const sources = directives['connect-src'] ?? directives['default-src'];
  return sources === undefined || sources.some((s) => SOURCES_OUVERTES.has(s.toLowerCase()));
}

/**
 * Le niveau d'accès aux données du document que le widget demande (`grist.ready({ requiredAccess })`), quand il en demande un qui lit le document : `read table` ou `full`, ou `null`.
 * Sans niveau lisible dans le code (aucun appel, valeur calculée, `none`), `null` : la gravité d'une CSP qui manque ne monte pas sur une supposition.
 */
function accesSensibleDemande(ctx) {
  const niveaux = (ctx.usagesGrist?.acces ?? []).map((a) => String(a.niveau).trim().toLowerCase());
  return niveaux.includes('full') ? 'full' : niveaux.includes('read table') ? 'read table' : null;
}
/** Une CSP qui manque ou qui ne protège pas pèse plus quand le widget a des données du document à protéger : majeur (non bloquant), sinon mineur. */
const gravite = (acces) => (acces ? 'majeur' : 'mineur');
const phraseDAcces = (acces) => (acces ? ` Le widget demande l'accès « ${acces} » aux données du document : c'est le cas où un script injecté a le plus à lire et à emporter.` : '');

/** Gestionnaires d'événements inline et attributs dangereux dans le HTML. */
export function analyserHtmlDangereux(ctx) {
  const constats = [];
  for (const f of ctx.fichiers) {
    if (!f.executee || f.binaire || !['.html', '.htm'].includes(f.ext)) continue;
    const { balises, ressources } = lirePage(f.contenu);
    const mention = (e) => (e.dansTemplate ? MENTION_GABARIT_RESSOURCE : null);

    for (const a of balises) {
      if (a.nom !== 'a' || (a.attributs.get('target') ?? '').toLowerCase() !== '_blank') continue;
      const rel = jetons(a.attributs.get('rel'));
      if (rel.includes('noopener') || rel.includes('noreferrer')) continue;      // noreferrer implique noopener
      constats.push(constat({
        regle: 'C-DOM-01', axe: 'C', severite: 'mineur', confiance: 'certain',
        titre: 'Lien ouvrant un nouvel onglet sans rel="noopener"',
        fichier: f.chemin, ligne: a.ligne, extrait: a.balise,
        constat: precise('Un lien `target="_blank"` ne porte pas `rel="noopener noreferrer"`.', mention(a)),
        impact: "La page ouverte obtient une référence `window.opener` vers le widget et peut le rediriger (détournement d'onglet).",
        remediation: 'Ajouter `rel="noopener noreferrer"`.',
        referentiels: ['OWASP — Reverse tabnabbing'],
      }));
    }

    for (const r of ressources) {
      if (r.nom !== 'iframe' || r.attributs.has('sandbox')) continue;
      constats.push(constat({
        regle: 'C-DOM-02', axe: 'C', severite: 'majeur', confiance: 'certain',
        titre: 'Iframe imbriquée sans attribut sandbox',
        fichier: f.chemin, ligne: r.ligne, extrait: r.balise,
        constat: precise('Le widget insère une iframe sans restreindre ses capacités.', mention(r)),
        impact: "Le contenu embarqué s'exécute sans confinement supplémentaire à l'intérieur du widget.",
        remediation: 'Ajouter `sandbox` avec le minimum de permissions nécessaires.',
        referentiels: [REF_ANSSI],
      }));
    }

    if (ctx.entrees.includes(f.chemin)) {
      const metas = balises.filter(estMetaCsp);
      if (metas.some((m) => m.dansTete && aUneDirective(m))) continue;   // une CSP que Chromium applique (`dansTete` exclut déjà un `<template>`)
      const inerte = metas[0];
      const acces = accesSensibleDemande(ctx);
      constats.push(constat({
        regle: 'C-CSP-01', axe: 'C', severite: gravite(acces), confiance: 'certain',
        titre: 'Aucune politique de sécurité de contenu (CSP) déclarée',
        fichier: f.chemin,
        constat: precise("Le point d'entrée ne déclare pas de balise `<meta http-equiv=\"Content-Security-Policy\">`.",
          inerte && `une telle balise existe ligne ${inerte.ligne}, mais Chromium ne l'applique pas : ${raisonMetaCspInerte(inerte)}`),
        impact: `Sans CSP, rien n'empêche l'exécution d'un script injecté ni une requête sortante imprévue. La CSP est le filet de sécurité qui limite les dégâts quand une autre défense cède.${phraseDAcces(acces)}`,
        remediation: "Ajouter une CSP restrictive, par exemple : `default-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors *` (le widget devant rester encadrable par Grist). La déclarer côté serveur est préférable, la balise `<meta>` est un repli acceptable pour un widget statique.",
        referentiels: [REF_ANSSI, 'OWASP — Content Security Policy Cheat Sheet'],
      }));
    }
  }
  return constats;
}

// ---------------------------------------------------------------------------
// C-CSP-02 — CSP présente mais permissive (graduation de C-CSP-01)
// ---------------------------------------------------------------------------

/**
 * C-CSP-01 (ci-dessus) sanctionne l'absence de CSP, mais une CSP décorative
 * (`default-src *`) la satisfait tout aussi bien qu'une CSP stricte : défaut
 * classique d'un contrôle de présence, qui peut être « satisfait » sans
 * apporter de protection réelle. Deux signaux seulement, choisis pour leur
 * faible taux de faux positif : un joker `*` non qualifié, et
 * `'unsafe-inline'` en `script-src`. `'unsafe-eval'` n'est volontairement
 * pas sanctionné ici : légitime pour la négociation `grain-rpc` de
 * `grist-plugin-api.js`, le sanctionner pénaliserait le respect de
 * l'intégration Grist officielle.
 */
export function analyserCspPermissive(ctx) {
  const constats = [];
  const acces = accesSensibleDemande(ctx);
  for (const f of ctx.fichiers) {
    if (!f.executee || f.binaire || !ctx.entrees.includes(f.chemin)) continue;
    // Toutes les CSP que Chromium applique : un chargement doit être permis par chacune, la politique effective est leur intersection.
    const metas = lirePage(f.contenu).balises.filter((b) => estMetaCsp(b) && b.dansTete && aUneDirective(b));
    const meta = metas[0];
    if (!meta) continue; // absence (ou balise que Chromium n'applique pas) déjà couverte par C-CSP-01
    const politiques = metas.map((m) => directivesDeCsp(m.attributs.get('content')));
    const directives = politiques[0];
    if (meta.attributs.get('content') == null) continue;

    const ligne = meta.ligne;
    // Le filet qui retient les données : une CSP qui ne limite pas où le widget peut envoyer (`connect-src`, à défaut `default-src`) laisse un script injecté tout emporter.
    // Un `default-src *` ouvre les scripts comme les connexions : il est dit une fois, par C-CSP-02, non deux.
    const jokerDeDefaut = directives['connect-src'] === undefined && directives['default-src']?.includes('*');
    if (politiques.every(connexionsOuvertes) && !jokerDeDefaut) {
      constats.push(constat({
        regle: 'C-CSP-03', axe: 'C', severite: gravite(acces), confiance: 'certain',
        titre: 'La CSP déclarée ne limite pas les destinations des requêtes sortantes',
        fichier: f.chemin, ligne, extrait: meta.balise,
        constat: "Ni `connect-src` ni `default-src` ne restreint les adresses que le widget peut appeler (directive absente, joker `*` ou schéma entier `https:`) : fetch, XHR, WebSocket et balises de suivi peuvent viser n'importe quel hôte.",
        impact: `Un script qui s'exécuterait dans le widget (une faille d'injection, une dépendance piégée) peut envoyer les données qu'il lit vers l'hôte de son choix : la CSP ne le retient pas. C'est le rôle de \`connect-src\`.${phraseDAcces(acces)}`,
        remediation: "Ajouter `connect-src 'self'` suivi de la liste explicite des services que le widget appelle (l'instance Grist, les API documentées dans le README), ou `default-src 'self'`.",
        referentiels: [REF_ANSSI, 'OWASP — Content Security Policy Cheat Sheet'],
      }));
    }

    const directiveEffective = directives['script-src'] ? 'script-src' : 'default-src';
    const valeurs = directives[directiveEffective];
    if (!valeurs) continue;

    if (valeurs.includes('*')) {
      constats.push(constat({
        regle: 'C-CSP-02', axe: 'C', severite: gravite(acces), confiance: 'certain',
        titre: 'La CSP déclarée autorise un joker non qualifié',
        fichier: f.chemin, ligne, extrait: meta.balise,
        constat: `La directive \`${directiveEffective}\` contient \`*\`, qui autorise le chargement de script depuis n'importe quel domaine.`,
        impact: `Une CSP qui accepte tout domaine ne filtre rien : elle donne l'apparence d'une protection sans en apporter la moindre. Un lecteur pressé (ou un contrôle automatisé binaire) la compte comme un point acquis alors qu'elle ne bloque aucune des attaques que la CSP est censée limiter.${phraseDAcces(acces)}`,
        remediation: "Remplacer le joker par la liste explicite des domaines réellement nécessaires : l'instance Grist elle-même, et les CDN documentés dans le README.",
        referentiels: [REF_ANSSI, 'OWASP — Content Security Policy Cheat Sheet'],
      }));
    }
    if (valeurs.includes("'unsafe-inline'")) {
      constats.push(constat({
        regle: 'C-CSP-02', axe: 'C', severite: gravite(acces), confiance: 'certain',
        titre: "La CSP déclarée autorise le script inline ('unsafe-inline')",
        fichier: f.chemin, ligne, extrait: meta.balise,
        constat: `La directive \`${directiveEffective}\` contient \`'unsafe-inline'\`.`,
        impact: `\`'unsafe-inline'\` neutralise la protection anti-XSS de la CSP : un script injecté (voir les règles C-XSS-*) s'exécute normalement, exactement comme en l'absence de CSP.${phraseDAcces(acces)}`,
        remediation: "Retirer `'unsafe-inline'` et déplacer le JavaScript inline vers des fichiers externes, ou utiliser un nonce/hash par script si l'inline est indispensable.",
        referentiels: [REF_ANSSI, 'OWASP — Content Security Policy Cheat Sheet'],
      }));
    }
  }
  return constats;
}

// ---------------------------------------------------------------------------
// C-PM / C-STOCK / C-SECRET
// ---------------------------------------------------------------------------

const FONCTIONS_JS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);
/** Un gestionnaire de message qui contrôle son émetteur : `event.origin`, ou `event.source`. */
const CONTROLE_L_EMETTEUR = /\.origin\b|\.source\b/;

/**
 * Les fonctions du widget par leur nom (déclaration, ou constante initialisée par une fonction), tous fichiers confondus : un gestionnaire passé par son nom
 * (`addEventListener('message', surMessage)`) se lit là. `verifient` : les noms dont TOUTES les définitions contrôlent l'émetteur ; un nom défini deux fois,
 * dont une sans contrôle, ne l'est pas (le suivi par nom peut faire voir un défaut de plus, jamais en cacher un).
 */
function fonctionsParNom(ctx) {
  const connues = new Set();
  const sansControle = new Set();
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, walk, unite }) => {
    const noter = (nom, noeud) => {
      connues.add(nom);
      if (!CONTROLE_L_EMETTEUR.test(unite.source.slice(noeud.start, noeud.end))) sansControle.add(nom);
    };
    walk.simple(ast, {
      FunctionDeclaration(n) { if (n.id) noter(n.id.name, n); },
      VariableDeclarator(n) { if (n.id.type === 'Identifier' && FONCTIONS_JS.has(n.init?.type)) noter(n.id.name, n.init); },
    });
  });
  return { connues, verifient: new Set([...connues].filter((nom) => !sansControle.has(nom))) };
}

/** Le nom de la fonction du widget que l'écouteur reçoit (`surMessage`, `surMessage.bind(this)`), ou null quand il reçoit autre chose. */
function nomDuGestionnaire(arg) {
  if (arg?.type === 'Identifier') return arg.name;
  const lie = arg?.type === 'CallExpression' && arg.callee.type === 'MemberExpression' && !arg.callee.computed && arg.callee.property.name === 'bind';
  return lie && arg.callee.object.type === 'Identifier' ? arg.callee.object.name : null;
}

/**
 * Le relais de transport de `grist-plugin-api.js` (grain-rpc), que tout widget embarque : `window.onmessage = (e) => rpc.receiveMessage(e.data)`. Il remet le message,
 * tel quel, au `receiveMessage` que le même fichier définit avec son `setSendMessage` : ce fichier est la bibliothèque, non le widget. Reconnu par cette forme (un fichier
 * renommé ou regroupé la garde), comme `estRelaisTransparent` côté émission.
 */
function estRelaisDeTransport(gestionnaire, source) {
  if (!FONCTIONS_JS.has(gestionnaire?.type) || gestionnaire.params.length !== 1 || gestionnaire.params[0].type !== 'Identifier') return false;
  const corps = gestionnaire.body.type === 'BlockStatement' ? (gestionnaire.body.body.length === 1 ? gestionnaire.body.body[0] : null) : gestionnaire.body;
  const appel = corps?.type === 'ExpressionStatement' ? corps.expression : corps;
  const [arg, ...reste] = appel?.type === 'CallExpression' ? appel.arguments : [];
  return appel?.type === 'CallExpression' && appel.callee.type === 'MemberExpression' && !appel.callee.computed && appel.callee.property.name === 'receiveMessage' &&
    !reste.length && arg?.type === 'MemberExpression' && !arg.computed && arg.property.name === 'data' && arg.object.type === 'Identifier' && arg.object.name === gestionnaire.params[0].name &&
    /\bsetSendMessage\b/.test(source) && /\breceiveMessage\s*\(/.test(source);
}

/**
 * Écoute de postMessage sans vérification d'origine. Le gestionnaire se lit où il est écrit : dans l'appel, ou, passé par son nom, dans sa définition (d'un autre
 * fichier aussi) ; un gestionnaire qui n'en fait qu'appeler une fonction du widget qui contrôle l'émetteur compte. Un gestionnaire qu'on ne peut pas lire
 * (`this.surMessage`, nom défini hors du widget) n'est pas dit « sans vérification » : le constat reste, à vérifier.
 */
export function analyserPostMessage(ctx) {
  const constats = [];
  const fonctions = fonctionsParNom(ctx);
  const texte = texteDe(ctx);
  const { global } = designationsGlobales(ctx);
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;

    /** Un gestionnaire `message` installé en `n` : lu là où il est écrit, ou dans sa définition quand il est passé par son nom. */
    const lire = (n, gestionnaire) => {
      const nomme = nomDuGestionnaire(gestionnaire);
      let verifie = CONTROLE_L_EMETTEUR.test(gestionnaire ? unite.source.slice(gestionnaire.start, gestionnaire.end) : '');
      let illisible = false;
      if (!verifie && nomme) {
        verifie = fonctions.verifient.has(nomme);
        illisible = !verifie && !fonctions.connues.has(nomme);
      } else if (!verifie && FONCTIONS_JS.has(gestionnaire?.type)) {
        const appelees = [];
        walk.simple(gestionnaire, { CallExpression(c) { if (c.callee.type === 'Identifier') appelees.push(c.callee.name); } });
        verifie = appelees.some((appelee) => fonctions.verifient.has(appelee));
      } else if (!verifie) {
        illisible = true;
      }
      if (verifie) return;

      constats.push(constat({
        regle: 'C-PM-01', axe: 'C', severite: 'majeur', confiance: illisible ? 'a_verifier' : 'probable',
        titre: "Écoute de messages inter-fenêtres sans vérification de l'origine",
        fichier: unite.chemin, ligne: ligneDe(n),
        constat: illisible
          ? "Un gestionnaire `message` est installé, mais son code n'a pas pu être lu (il est passé par une expression que l'analyse ne suit pas) : rien n'établit qu'il teste `event.origin`."
          : "Un gestionnaire `message` est installé sans que `event.origin` ne soit testé dans son corps.",
        impact: "N'importe quelle page capable d'obtenir une référence vers la fenêtre du widget peut lui envoyer un message forgé. Si ce message pilote une écriture dans le document, un site tiers peut agir sur les données de l'agent.",
        remediation: "Comparer `event.origin` à l'origine attendue de l'instance Grist avant tout traitement, et ignorer le message sinon.",
        referentiels: ['CWE-346', 'OWASP — HTML5 Security Cheat Sheet'],
      }));
    };

    walk.simple(ast, {
      // `window.onmessage = surMessage` : le même gestionnaire, installé sans `addEventListener`. Seul `window.` est lu : dans un worker, `onmessage` écoute son parent, non une page tierce.
      AssignmentExpression(n) {
        if (n.operator === '=' && n.left.type === 'MemberExpression' && global(n.left) === 'window.onmessage' && !(n.right.type === 'Literal' && n.right.value === null) &&
            !estRelaisDeTransport(n.right, unite.source)) lire(n, n.right);
      },
      CallExpression(n) {
        if (!/addEventListener$/.test(nomPointe(n.callee) || '')) return;
        if (texte(n.arguments[0]) !== 'message') return;
        lire(n, n.arguments[1]);
      },
    });
  });
  return constats;
}

/** Vrai si le README à la racine mentionne au moins un des mécanismes donnés (présence, pas qualité — même principe que B-DOC-04). */
function readmeMentionneMecanisme(ctx, mecanismes) {
  const readme = ctx.fichiers?.find((f) => /^readme(\.md|\.txt)?$/i.test(path.basename(f.chemin)) && !f.chemin.includes('/'));
  if (!readme) return false;
  const texte = readme.contenu.toLowerCase();
  return mecanismes.some((m) => texte.includes(m.toLowerCase()));
}

/** Stockage persistant hors de Grist. */
export function analyserStockage(ctx) {
  const constats = [];
  const emplacements = [];
  const sousAlias = nomSousAlias(ctx);

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    walk.simple(ast, {
      CallExpression(n) {
        const nom = sousAlias(n.callee) || '';
        if (/(localStorage|sessionStorage)\.setItem$/.test(nom)) {
          emplacements.push({ fichier: unite.chemin, ligne: ligneDe(n), mecanisme: nom.split('.').slice(-2)[0], cle: chaineLitterale(n.arguments[0]) });
        }
        if (/indexedDB\.open$/.test(nom)) emplacements.push({ fichier: unite.chemin, ligne: ligneDe(n), mecanisme: 'IndexedDB', cle: chaineLitterale(n.arguments[0]) });
      },
      AssignmentExpression(n) {
        const nom = sousAlias(n.left) || '';
        if (/document\.cookie$/.test(nom)) emplacements.push({ fichier: unite.chemin, ligne: ligneDe(n), mecanisme: 'cookie', cle: null });
        // `localStorage.cle = valeur`, `localStorage['cle'] = valeur` : la même écriture que `setItem`.
        const stockage = n.left.type === 'MemberExpression' ? (sousAlias(n.left.object) || '').match(/(?:^|\.)(localStorage|sessionStorage)$/) : null;
        if (stockage) emplacements.push({ fichier: unite.chemin, ligne: ligneDe(n), mecanisme: stockage[1], cle: n.left.computed ? chaineLitterale(n.left.property) : n.left.property.name });
      },
    });
  });

  if (emplacements.length) {
    const p = emplacements[0];
    const mecanismesUniques = [...new Set(emplacements.map((e) => e.mecanisme))];
    const mecanismes = mecanismesUniques.join(', ');
    const cles = [...new Set(emplacements.map((e) => e.cle).filter(Boolean))];
    // Le mécanisme lui-même étant nommé dans le README (même grossièrement,
    // sans juger si la justification est bonne — même principe que
    // B-DOC-04), le lecteur sait déjà que ce stockage existe : ce que la
    // règle demande dans sa propre remédiation pour le cas « préférence
    // d'affichage ». Le constat reste (le mécanisme mérite d'être vérifié à
    // chaque évolution), mais à titre d'information plutôt que de majeur.
    const documente = readmeMentionneMecanisme(ctx, mecanismesUniques);
    constats.push(constat({
      regle: 'C-STOCK-01', axe: 'C', severite: documente ? 'mineur' : 'majeur', confiance: 'certain',
      titre: `Données conservées hors de Grist (${mecanismes})`,
      fichier: p.fichier, ligne: p.ligne,
      constat: `${emplacements.length} écriture(s) de stockage persistant détectée(s)${cles.length ? ` — clés : ${cles.slice(0, 8).join(', ')}` : ''}.`,
      impact: "Le guide de contribution demande qu'aucune donnée utilisateur ne soit stockée hors de Grist. Les données écrites ici survivent à la fermeture du document, échappent aux droits d'accès Grist, ne sont pas couvertes par les sauvegardes, et ne disparaissent pas quand l'agent perd l'accès au document. Si elles contiennent des données personnelles, cela constitue un traitement non déclaré.",
      remediation: documente
        ? "Le mécanisme est déjà nommé dans le README : vérifier que les clés effectivement écrites correspondent bien à ce qui y est décrit (préférence d'affichage) et non à du contenu issu du document."
        : "Distinguer les deux cas. Préférences d'affichage (thème, colonne triée) : acceptable, à documenter dans le README. Contenu issu du document : à replacer dans une table Grist, ou à ne pas persister du tout.",
      referentiels: ['Guide de contribution Grist.Gouv — « no storage of user data outside of Grist »', 'RGPD art. 5'],
      preuve: { emplacements, documente },
    }));
  }
  return constats;
}

/** Les mots qui disent qu'une valeur est secrète, à l'endroit où le widget l'écrit. */
const MOT_DE_SECURITE = /\b(token|jeton|secret|key|cle|clé|password|mot_?de_?passe|nonce|salt|uuid|session|csrf|id_unique)\b/i;
/** Les mots, sans équivoque, dont le nom d'une fonction dit qu'elle fabrique un secret : `generateToken`, `nouveauJeton`, `make_nonce`. Ni `key` ni `session` (`cacheKey`, `sessionStorage`). */
const MOT_DU_NOM_DE_FONCTION = /\b(token|jeton|secret|password|nonce|csrf)\b/i;

/** Le nom qui reçoit la valeur d'un appel : la variable qu'il déclare, le côté gauche de l'affectation, la clé de la propriété ; '' sans cible. Non la fonction entière autour : un appel répété trente fois ne se lit pas par tout ce que sa fonction dit ailleurs. */
function cibleDeLaValeur(ancetres, unite) {
  for (let i = ancetres.length - 2; i >= 0; i--) {
    const a = ancetres[i];
    // `localStorage.setItem('token', valeur)`, `entetes.set('X-CSRF', valeur)` : la clé écrite en premier argument nomme ce que reçoit la valeur
    if (a.type === 'CallExpression' && a.arguments.length > 1 && a.arguments[0] !== ancetres[i + 1] && a.arguments.includes(ancetres[i + 1])) {
      return /(?:^|\.)(?:setItem|set|append|setRequestHeader|setHeader)$/.test(nomPointe(a.callee) || '') ? chaineLitterale(a.arguments[0]) ?? '' : '';
    }
    if (a.type === 'VariableDeclarator') return extraireSource(unite.source, a.id);
    if (a.type === 'AssignmentExpression') return extraireSource(unite.source, a.left);
    if (a.type === 'Property' || a.type === 'PropertyDefinition') return a.computed ? '' : extraireSource(unite.source, a.key);
    if (/Statement$|Declaration$|^Program$|Function/.test(a.type)) return '';
  }
  return '';
}

/** `generateToken` se lit « generate Token », `make_nonce` « make nonce » : les mots d'un nom en casse mixte ou à tirets bas. */
const enMots = (texte) => texte.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_$-]+/g, ' ');

const cleDuNoeud = (unite, n) => `${unite.chemin}|${unite.inline ? unite.debut : ''}|${n.start}`;

/**
 * Les fonctions du widget, écrites une fois sous un nom qu'il ne lie nulle part ailleurs, dont un `return` rend une expression qui contient un tirage de `Math.random()`
 * (`function nouvelId() { return 'x' + Math.random().toString(36).slice(2); }`) : `{ appels: les tirages rendus, sensible: le nom dit un secret }`. Sans entrer dans les
 * fonctions qu'elles contiennent, que leur appel n'exécute pas ; une valeur gardée dans une variable avant d'être rendue n'est pas suivie.
 */
function fonctionsQuiRendentUnTirage(ctx, sousAlias) {
  const trouvees = new Map();
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, walk, unite }) => {
    if (!ast) return;
    const lire = (nom, f) => {
      const tirages = [];
      const chercher = (expression) => {
        if (!expression) return;
        walk.recursive(expression, null, {
          FunctionDeclaration() {}, FunctionExpression() {}, ArrowFunctionExpression() {},
          CallExpression(c, st, suite) {
            if ((sousAlias(c.callee) || '') === 'Math.random') tirages.push(cleDuNoeud(unite, c));
            walk.base.CallExpression(c, st, suite);
          },
        });
      };
      if (f.body.type !== 'BlockStatement') chercher(f.body);
      else walk.recursive(f.body, null, { FunctionDeclaration() {}, FunctionExpression() {}, ArrowFunctionExpression() {}, ReturnStatement(r) { chercher(r.argument); } });
      if (tirages.length) trouvees.set(nom, [...(trouvees.get(nom) ?? []), { tirages, sensible: MOT_DU_NOM_DE_FONCTION.test(enMots(nom)) }]);
      else trouvees.set(nom, [...(trouvees.get(nom) ?? []), null]);
    };
    walk.simple(ast, {
      FunctionDeclaration(n) { if (n.id) lire(n.id.name, n); },
      VariableDeclarator(n) { if (n.id.type === 'Identifier' && (n.init?.type === 'FunctionExpression' || n.init?.type === 'ArrowFunctionExpression')) lire(n.id.name, n.init); },
    });
  });
  const uniques = new Map();
  for (const [nom, liste] of trouvees) if (liste.length === 1 && liste[0] && declarationsDe(ctx, nom) === 1) uniques.set(nom, liste[0]);
  return uniques;
}

/** Aléa non cryptographique utilisé pour ce qui ressemble à un identifiant de sécurité. */
export function analyserAlea(ctx) {
  const constats = [];
  const sousAlias = nomSousAlias(ctx);
  const rendus = fonctionsQuiRendentUnTirage(ctx, sousAlias);
  const tiragesDUnSecret = new Set([...rendus.values()].filter((f) => f.sensible).flatMap((f) => f.tirages));
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite, }) => {
    if (!ast) return;
    walk.ancestor(ast, {
      CallExpression(n, _state, ancetres) {
        const direct = (sousAlias(n.callee) || '') === 'Math.random';
        // Un appel de fonction du widget qui rend un tirage se lit comme le tirage, à l'endroit où le widget s'en sert.
        const par = !direct && n.callee.type === 'Identifier' && rendus.has(n.callee.name) ? n.callee.name : null;
        if (!direct && !par) return;
        // On ne signale que si le résultat alimente quelque chose de sensible :
        // un Math.random() pour une couleur ou une animation n'est pas un défaut.
        const cible = cibleDeLaValeur(ancetres, unite);
        const contexte = par ? cible : ancetres.slice(-6).map((a) => extraireSource(unite.source, a)).join(' ');
        const nomme = direct && tiragesDUnSecret.has(cleDuNoeud(unite, n));
        // `const sessionToken = …` : les mots sans équivoque se lisent aussi dans le nom, en casse mixte, qui reçoit la valeur ; ni `key` ni `session` (`cacheKey`)
        const secret = MOT_DE_SECURITE.test(contexte) || MOT_DU_NOM_DE_FONCTION.test(enMots(cible));
        if (!nomme && !secret) return;
        constats.push(constat({
          regle: 'C-CRYPTO-01', axe: 'C', severite: 'majeur', confiance: 'probable',
          titre: 'Math.random() employé pour générer une valeur à usage de sécurité',
          fichier: unite.chemin, ligne: ligneDe(n),
          constat: par
            ? `\`${par}()\` rend un tirage de \`Math.random()\`, et sa valeur alimente une variable dont le nom évoque un jeton, une clé ou un identifiant de session.`
            : nomme && !secret
              ? "`Math.random()` est rendu par une fonction dont le nom dit qu'elle fabrique un jeton ou un secret."
              : "`Math.random()` alimente une variable dont le nom évoque un jeton, une clé ou un identifiant de session.",
          impact: "`Math.random()` est prévisible : sa graine est déductible à partir de quelques tirages. Une valeur de sécurité qui en découle est devinable.",
          remediation: 'Utiliser `crypto.getRandomValues()` ou `crypto.randomUUID()`.',
          referentiels: ['CWE-338', 'ANSSI — Guide de sélection d\'algorithmes cryptographiques'],
        }));
      },
    });
  });
  return constats;
}

// ---------------------------------------------------------------------------
// C-FINGERPRINT — contournement de l'audit par empreinte d'environnement
// ---------------------------------------------------------------------------

/** Un widget qui teste navigator.webdriver peut rester sage sous l'audit (Chromium automatisé de l'axe D) et se comporter différemment une fois installé chez l'agent. */
export function analyserEmpreinteAutomatisation(ctx) {
  const constats = [];
  const vus = new Set();
  const sousAlias = nomSousAlias(ctx);
  const estNavigator = (n) => /(^|\.)navigator$/.test(sousAlias(n) || '');
  /** `const { webdriver } = navigator` : la même lecture, écrite par déstructuration. */
  const litWebdriver = (motif) => motif.type === 'ObjectPattern' && motif.properties.some((p) => p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === 'webdriver');

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    const signaler = (n) => {
      const cle = `${unite.chemin}:${ligneDe(n)}`;
      if (vus.has(cle)) return;
      vus.add(cle);
      constats.push(constat({
        regle: 'C-FINGERPRINT-01', axe: 'C', severite: 'majeur', confiance: 'probable',
        titre: 'Le widget teste navigator.webdriver',
        fichier: unite.chemin, ligne: ligneDe(n),
        extrait: extraireSource(unite.source, n),
        constat: "Le code lit `navigator.webdriver`, la propriété que les navigateurs pilotés par automatisation (Playwright, Puppeteer, Selenium — dont le Chromium de l'axe D de cet outil) exposent à `true`.",
        impact: "Ce test permet au widget de distinguer un audit automatisé d'une exécution réelle chez l'agent, et donc de rester sage pendant l'audit tout en agissant différemment une fois installé : c'est un contournement direct du contrôle en condition réelle, pas seulement un défaut de qualité.",
        remediation: "Documenter dans le README la raison précise de ce test s'il en existe une légitime (par exemple désactiver une animation coûteuse en environnement de test). En l'absence de justification écrite, le retirer : un widget Grist n'a aucune raison fonctionnelle d'adapter son comportement à la présence d'automatisation.",
        referentiels: ['OWASP — Anti-automation / evasion techniques', 'CWE-696'],
      }));
    };
    walk.simple(ast, {
      MemberExpression(n) {
        if (/(^|\.)navigator\.webdriver$/.test(sousAlias(n) || '')) signaler(n);
      },
      VariableDeclarator(n) {
        if (n.init && litWebdriver(n.id) && estNavigator(n.init)) signaler(n);
      },
      AssignmentExpression(n) {
        if (n.operator === '=' && litWebdriver(n.left) && estNavigator(n.right)) signaler(n);
      },
    });
  });

  return constats;
}

// ---------------------------------------------------------------------------
// C-PERSIST — persistance au-delà du retrait du widget
// ---------------------------------------------------------------------------

/** Service Worker et Cache API : deux mécanismes absents de la couverture actuelle, plus durables qu'un simple stockage local (voir C-STOCK-01). */
export function analyserPersistanceHorsWidget(ctx) {
  const constats = [];
  const emplacements = [];
  const sousAlias = nomSousAlias(ctx);

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    walk.simple(ast, {
      CallExpression(n) {
        const nom = sousAlias(n.callee) || '';
        if (/serviceWorker\.register$/.test(nom)) {
          emplacements.push({ fichier: unite.chemin, ligne: ligneDe(n), mecanisme: 'Service Worker', cible: chaineLitterale(n.arguments[0]) });
        }
        if (/(^|\.)caches\.open$/.test(nom)) {
          emplacements.push({ fichier: unite.chemin, ligne: ligneDe(n), mecanisme: 'Cache API', cible: chaineLitterale(n.arguments[0]) });
        }
      },
    });
  });

  if (emplacements.length) {
    const p = emplacements[0];
    const mecanismes = [...new Set(emplacements.map((e) => e.mecanisme))].join(' et ');
    constats.push(constat({
      regle: 'C-PERSIST-01', axe: 'C', severite: 'majeur', confiance: 'certain',
      titre: `Le widget met en place une persistance qui survit à son retrait (${mecanismes})`,
      fichier: p.fichier, ligne: p.ligne,
      constat: `${emplacements.length} appel(s) détecté(s) enregistrant un(e) ${mecanismes.toLowerCase()}.`,
      impact: "Un Service Worker enregistré continue de s'exécuter et peut intercepter des requêtes réseau même après que l'agent a retiré le widget du document, jusqu'à une désinscription explicite (`unregister()`) que rien ne garantit. La Cache API permet de faire survivre du code ou des données au-delà de la durée de vie affichée du widget, par un canal que l'agent ne pense pas à vider en retirant le widget de son document Grist.",
      remediation: "Documenter dans le README la raison du Service Worker ou du cache, sa portée exacte, et le mécanisme de désinscription. Si l'usage n'est pas indispensable au fonctionnement (par exemple une simple mise en cache d'assets), le retirer : un widget Grist n'a normalement pas besoin de fonctionner hors ligne ni de persister au-delà de la session.",
      referentiels: ['Guide de contribution Grist.Gouv — « no storage of user data outside of Grist »', 'MDN — Service Worker API', 'CWE-459'],
      preuve: { emplacements },
    }));
  }

  return constats;
}

// ---------------------------------------------------------------------------
// C-PM-02 — émission de postMessage sans origine de destination précise
// ---------------------------------------------------------------------------

/**
 * Un relais générique de transport (le `grain-rpc` de `grist-plugin-api.js`,
 * mais aussi tout protocole RPC similaire) prend la forme
 * `(msg) => cible.postMessage(msg, '*')` : le message envoyé est exactement,
 * sans transformation, un paramètre reçu tel quel de la fonction qui
 * l'englobe — cette fonction ne construit ni ne choisit aucune donnée, elle
 * relaie un envelope opaque produit ailleurs. Une fuite réelle, elle,
 * construit ou sélectionne au point d'appel la donnée envoyée (`{secret:
 * x}`, `document.cookie`, une valeur extraite du DOM…) : elle ne se
 * contente jamais de relayer un paramètre reçu tel quel.
 *
 * On reconnaît ce motif plutôt qu'un nom de fichier précis
 * (`grist-plugin-api.js`) : contrairement à une exclusion par chemin, il
 * survit à un renommage, une minification ou un empaquetage dans un plus
 * gros fichier — le cas courant d'une vraie intégration, pas l'exception.
 */
function estRelaisTransparent(argMessage, ancetres) {
  if (argMessage?.type !== 'Identifier') return false;
  for (let i = ancetres.length - 2; i >= 0; i--) {
    const a = ancetres[i];
    if (a.type === 'FunctionExpression' || a.type === 'ArrowFunctionExpression' || a.type === 'FunctionDeclaration') {
      return a.params.some((p) => p.type === 'Identifier' && p.name === argMessage.name);
    }
  }
  return false;
}

/** Pendant, côté émission, de C-PM-01 (qui ne couvre que l'écoute). */
export function analyserEmissionPostMessage(ctx) {
  const constats = [];
  const sousAlias = nomSousAlias(ctx);
  const texte = texteDe(ctx);
  /** L'origine de destination : le deuxième argument, ou `targetOrigin` quand c'est un objet d'options (`postMessage(m, { targetOrigin: '*' })`) ; une constante littérale se lit. */
  const origineDe = (arg) => {
    if (arg?.type !== 'ObjectExpression') return texte(arg);
    const p = arg.properties.find((q) => q.type === 'Property' && !q.computed && (q.key.name ?? q.key.value) === 'targetOrigin');
    return p ? texte(p.value) : null;
  };
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    walk.ancestor(ast, {
      CallExpression(n, _state, ancetres) {
        const nom = sousAlias(n.callee) || '';
        if (!/(^|\.)postMessage$/.test(nom)) return;
        if (n.arguments.length < 2) return; // pas de targetOrigin renseigné : rien à évaluer ici
        if (origineDe(n.arguments[1]) !== '*') return;
        if (estRelaisTransparent(n.arguments[0], ancetres)) return;

        constats.push(constat({
          regle: 'C-PM-02', axe: 'C', severite: 'majeur', confiance: 'certain',
          titre: "Émission de postMessage avec targetOrigin '*'",
          fichier: unite.chemin, ligne: ligneDe(n),
          extrait: extraireSource(unite.source, n),
          constat: "Un appel `postMessage(message, '*')` envoie le message à n'importe quelle origine, quelle que soit la fenêtre effectivement destinataire.",
          impact: "Si une autre page parvient à s'interposer dans la relation entre le widget et sa fenêtre parente (redirection, cadre imbriqué détourné), elle reçoit le message. Si celui-ci transporte une donnée du document ou un jeton, cette donnée fuit vers un tiers qui a simplement su se placer au bon endroit.",
          remediation: "Remplacer `'*'` par l'origine exacte attendue (celle de l'instance Grist hôte), par exemple `window.parent.postMessage(message, new URL(document.referrer).origin)` après validation de cette origine.",
          referentiels: ['CWE-346', 'OWASP — HTML5 Security Cheat Sheet'],
        }));
      },
    });
  });
  return constats;
}

// ---------------------------------------------------------------------------
// C-CLIP-01 — accès au presse-papiers
// ---------------------------------------------------------------------------

/** Le presse-papiers dépasse le périmètre du document Grist : c'est une donnée de l'appareil, pas du document. */
// Une lecture du presse-papiers derrière un geste explicite de l'agent (clic
// sur un bouton « Coller », touche dédiée) est le cas d'usage recommandé de
// l'API — c'est même sa seule utilisation raisonnable côté widget. Une
// lecture qui ne dépend d'aucune interaction (au chargement, sur une minuterie,
// en réaction à un événement Grist) n'a pas cette excuse : elle peut aspirer
// le presse-papiers sans qu'aucune action de l'agent ne l'ait déclenchée.
const EVENEMENTS_GESTE = /^(click|pointerdown|pointerup|mousedown|mouseup|touchstart|touchend|keydown|keyup)$/i;
const PROPRIETES_GESTE = /^on(click|pointerdown|pointerup|mousedown|mouseup|touchstart|touchend|keydown|keyup)$/i;

function estDansGestionnaireInteraction(ancetres) {
  for (let i = ancetres.length - 2; i >= 0; i--) {
    const a = ancetres[i];
    if (a.type !== 'FunctionExpression' && a.type !== 'ArrowFunctionExpression' && a.type !== 'FunctionDeclaration') continue;
    const parent = ancetres[i - 1];
    if (!parent) return false;
    if (parent.type === 'CallExpression') {
      const nom = nomPointe(parent.callee) || '';
      if (/(^|\.)addEventListener$/.test(nom) && EVENEMENTS_GESTE.test(chaineLitterale(parent.arguments[1]) || chaineLitterale(parent.arguments[0]) || '')) return true;
    }
    if (parent.type === 'AssignmentExpression' && parent.left.type === 'MemberExpression' && !parent.left.computed
        && PROPRIETES_GESTE.test(parent.left.property.name || '')) return true;
    return false; // la première fonction englobante trouvée tranche la question
  }
  return false;
}

export function analyserPressePapiers(ctx) {
  const constats = [];
  const vus = new Set();
  const sousAlias = nomSousAlias(ctx);

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    walk.ancestor(ast, {
      CallExpression(n, _state, ancetres) {
        const nom = sousAlias(n.callee) || '';
        if (!/(^|\.)clipboard\.(read|readText)$/.test(nom)) return;
        const cle = `${unite.chemin}:${ligneDe(n)}`;
        if (vus.has(cle)) return;
        vus.add(cle);

        const gate = estDansGestionnaireInteraction(ancetres);
        const appel = nom.split('.').slice(-2).join('.');

        constats.push(constat({
          regle: 'C-CLIP-01', axe: 'C',
          severite: gate ? 'mineur' : 'majeur', confiance: gate ? 'probable' : 'certain',
          titre: gate
            ? 'Le widget lit le presse-papiers derrière un geste explicite de l\'agent'
            : 'Le widget lit le presse-papiers sans geste explicite identifiable',
          fichier: unite.chemin, ligne: ligneDe(n),
          extrait: extraireSource(unite.source, n),
          constat: gate
            ? `\`${appel}()\` est appelé depuis un gestionnaire d'événement d'interaction (clic, touche, pointeur) : la forme correspond à un bouton « Coller » ou équivalent.`
            : `\`${appel}()\` donne au widget accès au contenu actuel du presse-papiers du système, sans qu'aucun gestionnaire d'événement d'interaction n'encadre cet appel dans le code environnant.`,
          impact: "Le presse-papiers peut contenir une donnée sans aucun rapport avec le document Grist (mot de passe copié dans un gestionnaire, extrait d'un autre document). Cet accès dépasse donc le périmètre du document que l'agent a autorisé au widget, et touche l'appareil de l'agent plutôt que ses seules données Grist.",
          remediation: gate
            ? "Vérifier que cette lecture reste ponctuelle (déclenchée par l'action, pas répétée en arrière-plan) et documenter-la brièvement dans le README (ex. « bouton Coller »)."
            : "Documenter dans le README pourquoi cette lecture est nécessaire et à quel moment elle se déclenche. Si elle n'est pas liée à une action explicite de l'agent (bouton « Coller » ou équivalent), la restreindre à ce cas.",
          referentiels: ['W3C — Clipboard API and events', 'RGPD art. 5 (minimisation)'],
        }));
      },
    });
  });

  return constats;
}

// ---------------------------------------------------------------------------
// C-EXFIL-05 — chargement de script par création dynamique d'un <script>
// ---------------------------------------------------------------------------

/**
 * `analyserRessourcesExternes` ne lit que les balises `<script src>` déclarées
 * dans le HTML. Un script créé et pointé vers une source distante depuis le
 * JavaScript (`document.createElement('script')` puis `.src = …`) y échappe
 * entièrement, et peut en plus être déclenché tardivement (après un délai, une
 * interaction), hors de la fenêtre d'observation initiale de l'axe D.
 */
/**
 * Les fonctions du widget qui chargent un script (ou une feuille) dont l'adresse est un de leurs paramètres : `function load(u) { const s = document.createElement('script'); s.src = u; … }`.
 * `nom → { index, type, protege }` : la position du paramètre, la balise, et si la fonction fixe un `integrity` sur l'élément. Seule une fonction que le widget ne déclare qu'une fois
 * est suivie : un nom défini deux fois peut désigner l'autre.
 */
function chargeursDeScripts(ctx) {
  const chargeurs = new Map();
  const cleDe = (k) => (!k ? null : k.type === 'Identifier' ? k.name : k.type === 'Literal' && typeof k.value === 'string' ? k.value : null);
  /**
   * Les fonctions d'une unité, avec la clé sous laquelle un appel les désigne : `load` (fonction), `Chargeur.load` (méthode d'un objet littéral, d'une classe statique, ou
   * `Chargeur.load = function`), `Classe#load` (méthode d'instance, appelée par `new Classe().load(…)`). `nom` : ce que le widget doit ne déclarer qu'une fois.
   */
  const collecter = (ast, walk) => {
    const liste = [];
    const ajouter = (cle, f, nom, libelle = cle) => liste.push({ cle, f, nom, libelle });
    const methodesDeClasse = (nom, classe) => {
      for (const m of classe.body.body) {
        if (m.type !== 'MethodDefinition' || m.kind !== 'method' || m.computed || m.key.type !== 'Identifier') continue;
        ajouter(m.static ? `${nom}.${m.key.name}` : `${nom}#${m.key.name}`, m.value, nom, m.static ? `${nom}.${m.key.name}` : `new ${nom}().${m.key.name}`);
      }
    };
    walk.simple(ast, {
      FunctionDeclaration(n) { if (n.id) ajouter(n.id.name, n, n.id.name); },
      VariableDeclarator(n) {
        if (n.id.type !== 'Identifier') return;
        if (FONCTIONS_JS.has(n.init?.type)) ajouter(n.id.name, n.init, n.id.name);
        else if (n.init?.type === 'ObjectExpression') {
          for (const p of n.init.properties) if (p.type === 'Property' && !p.computed && cleDe(p.key) && FONCTIONS_JS.has(p.value?.type)) ajouter(`${n.id.name}.${cleDe(p.key)}`, p.value, n.id.name);
        } else if (n.init?.type === 'ClassExpression') methodesDeClasse(n.id.name, n.init);
      },
      ClassDeclaration(n) { if (n.id) methodesDeClasse(n.id.name, n); },
      AssignmentExpression(n) {
        const g = n.left;
        if (n.operator === '=' && g.type === 'MemberExpression' && !g.computed && g.object.type === 'Identifier' && g.property.type === 'Identifier' && FONCTIONS_JS.has(n.right.type)) ajouter(`${g.object.name}.${g.property.name}`, n.right, g.object.name);
      },
    });
    return liste;
  };
  // Une clé portée par deux fonctions (deux méthodes de ce nom, une méthode et une affectation) peut désigner l'autre : elle n'est pas suivie.
  const exemplaires = new Map();
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, walk }) => {
    for (const { cle } of collecter(ast, walk)) exemplaires.set(cle, (exemplaires.get(cle) ?? 0) + 1);
  });
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, walk }) => {
    for (const { cle, f, nom, libelle } of collecter(ast, walk)) {
      if (exemplaires.get(cle) !== 1 || declarationsDe(ctx, nom) !== 1) continue;
      const parametres = f.params.map((p) => (p.type === 'Identifier' ? p.name : null));
      const elements = new Map();    // nom local → balise créée dans la fonction
      const lies = new Map();        // nom local d'élément → { index, attribut }
      const integrite = new Set();
      walk.simple(f.body, {
        VariableDeclarator(d) { const b = d.id.type === 'Identifier' ? baliseCreee(d.init) : null; if (b === 'script' || b === 'link') elements.set(d.id.name, b); },
      });
      if (!elements.size) continue;
      const lire = (objet, attribut, valeur) => {
        const type = objet?.type === 'Identifier' ? elements.get(objet.name) : null;
        if (!type) return;
        if (attribut === 'integrity') integrite.add(objet.name);
        else if (attribut === (type === 'script' ? 'src' : 'href') && valeur?.type === 'Identifier' && parametres.includes(valeur.name)) lies.set(objet.name, { index: parametres.indexOf(valeur.name), type });
      };
      walk.simple(f.body, {
        AssignmentExpression(n) { if (n.left.type === 'MemberExpression' && !n.left.computed) lire(n.left.object, n.left.property.name, n.right); },
        CallExpression(n) { if (n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.name === 'setAttribute') lire(n.callee.object, (chaineLitterale(n.arguments[0]) || '').toLowerCase(), n.arguments[1]); },
      });
      for (const [element, { index, type }] of lies) chargeurs.set(cle, { index, type, protege: integrite.has(element), libelle });
    }
  });
  return chargeurs;
}

/** La clé sous laquelle `chargeursDeScripts` désigne ce qu'un appel appelle : `load`, `Chargeur.load`, `new Classe().load` donne `Classe#load` ; null sinon. */
function cleDeLAppel(appelee) {
  if (appelee.type === 'Identifier') return appelee.name;
  if (appelee.type !== 'MemberExpression' || appelee.computed || appelee.property.type !== 'Identifier') return null;
  const o = appelee.object;
  if (o.type === 'Identifier') return `${o.name}.${appelee.property.name}`;
  if (o.type === 'NewExpression' && o.callee.type === 'Identifier') return `${o.callee.name}#${appelee.property.name}`;
  return null;
}

export function analyserScriptDynamique(ctx) {
  const constats = [];
  const vus = new Set();
  const chargeurs = chargeursDeScripts(ctx);

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;

    // nom de variable -> 'script' | 'link'. Un <link> créé dynamiquement
    // (feuille de style, préchargement…) et pointé vers un domaine externe
    // porte le même défaut de traçabilité qu'un <script> — une source lue nulle
    // part dans le HTML statique — par les deux mêmes voies : affectation de
    // propriété (`.src`/`.href`) ou `setAttribute`.
    const variablesElement = new Map();
    walk.ancestor(ast, {
      CallExpression(n, _state, ancetres) {
        const nom = nomPointe(n.callee) || '';
        if (!/(^|\.)createElement$/.test(nom)) return;
        const balise = (chaineLitterale(n.arguments[0]) || '').toLowerCase();
        if (balise !== 'script' && balise !== 'link') return;
        const parent = ancetres[ancetres.length - 2];
        if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') variablesElement.set(parent.id.name, balise);
        if (parent?.type === 'AssignmentExpression' && parent.left.type === 'Identifier') variablesElement.set(parent.left.name, balise);
      },
    });

    // Un `integrity` assigné sur le même élément — avant ou après la source,
    // par affectation ou par `setAttribute`, peu importe l'ordre ou la forme
    // — est le même signal d'atténuation que C-EXFIL-03 reconnaît déjà pour
    // une balise statique : la sévérité ne doit pas dépendre du style
    // d'écriture mais de cette propriété de sécurité réelle.
    const variablesAvecIntegrite = new Set();
    walk.simple(ast, {
      AssignmentExpression(n) {
        if (n.left.type !== 'MemberExpression' || n.left.computed) return;
        if (n.left.property.name !== 'integrity') return;
        if (n.left.object.type !== 'Identifier' || !variablesElement.has(n.left.object.name)) return;
        variablesAvecIntegrite.add(n.left.object.name);
      },
      CallExpression(n) {
        if (!/(^|\.)setAttribute$/.test(nomPointe(n.callee) || '')) return;
        if (n.callee.type !== 'MemberExpression' || n.callee.object.type !== 'Identifier') return;
        if (!variablesElement.has(n.callee.object.name)) return;
        if ((chaineLitterale(n.arguments[0]) || '').toLowerCase() !== 'integrity') return;
        variablesAvecIntegrite.add(n.callee.object.name);
      },
    });

    /** `via` : un appel à une fonction du widget qui donne son argument au `src` d'un script qu'elle crée (`load('https://cdn…')`), au lieu d'une affectation. */
    function signaler(noeud, nomVariable, valeurNoeud, via = null) {
      const type = via ? via.type : variablesElement.get(nomVariable);
      const nomBalise = type === 'script' ? '<script>' : '<link>';
      const attribut = type === 'script' ? 'src' : 'href';

      const { cible, dynamique } = destination(valeurNoeud);
      const h = hote(cible);
      if (!dynamique && estPosteLocal(h) && estAbsolue(cible)) {
        const clePoste = `poste:${unite.chemin}:${ligneDe(noeud)}:${nomVariable}`;
        if (!vus.has(clePoste)) { vus.add(clePoste); constats.push(constatPosteLocal({ unite, ligne: ligneDe(noeud), canal: `${nomBalise} créé par le code`, h, cible, chargeDuCode: type === 'script' })); }
        return;
      }
      if (!dynamique && (estLocal(h) || estGrist(h))) return;

      const cle = `${unite.chemin}:${ligneDe(noeud)}:${nomVariable}`;
      if (vus.has(cle)) return;
      vus.add(cle);
      if (!dynamique) enregistrerDestination(ctx, h);

      const protege = !dynamique && (via ? via.protege : variablesAvecIntegrite.has(nomVariable));
      // Un <script> injecté exécute du code avec tous les privilèges du widget ;
      // un <link> externe n'atteint « que » l'exfiltration par sélecteurs CSS ou
      // un contenu non garanti d'une visite à l'autre — un risque réel mais
      // d'une autre nature, donc un cran de sévérité en dessous, jamais bloquant.
      const severite = type === 'script' ? (dynamique ? 'majeur' : 'critique') : (dynamique ? 'mineur' : 'majeur');
      const bloquant = type === 'script' && !dynamique && !protege;

      constats.push(constat({
        regle: 'C-EXFIL-05', axe: 'C', severite, bloquant,
        confiance: dynamique ? 'a_verifier' : 'certain',
        titre: dynamique
          ? `Élément ${nomBalise} créé dynamiquement, avec un ${attribut} calculé à l'exécution`
          : `Élément ${nomBalise} créé dynamiquement et pointé vers un service externe : ${h}${via ? ` (par ${nomVariable}())` : ''}${protege ? ' (intégrité vérifiée)' : ''}`,
        fichier: unite.chemin, ligne: ligneDe(noeud),
        extrait: extraireSource(unite.source, noeud),
        constat: dynamique
          ? `Le code crée un élément \`${nomBalise}\` par \`createElement('${type}')\` puis lui donne un ${attribut} construit à l'exécution (affectation ou \`setAttribute\`) : la lecture du code seule ne permet pas de savoir quelle ressource sera réellement chargée.`
          : `Le code ${via ? `appelle \`${nomVariable}()\`, qui crée un élément \`${nomBalise}\` et lui donne l'adresse reçue en argument, pour l'attacher` : `crée un élément \`${nomBalise}\` par \`createElement('${type}')\` et l'attache`} à \`${h}\`, un service extérieur à l'instance Grist${protege ? ', avec un attribut `integrity` assigné sur le même élément' : " sans contrôle d'intégrité (`integrity`)"}.`,
        impact: type === 'script'
          ? "Un script inséré de cette façon échappe à l'analyse statique du HTML (qui ne lit que les balises `<script src>` déjà présentes dans le document), et peut être déclenché après un délai ou une interaction de l'agent, hors de la fenêtre d'observation d'un audit ponctuel. Une fois exécuté, ce script a tous les privilèges du widget, donc l'accès que l'agent lui a accordé au document."
          : "Une feuille de style ou une ressource préchargée insérée de cette façon échappe à l'analyse statique du HTML : elle peut exfiltrer des données affichées via des sélecteurs d'attribut CSS, ou changer de contenu d'une visite à l'autre sans qu'aucune revue ne le revoie.",
        remediation: dynamique
          ? `Restreindre ${attribut} à une liste blanche de constantes, et documenter dans le README la liste exhaustive des ressources chargées dynamiquement.`
          : protege
            ? `Ce chargement vérifie déjà l'intégrité de la ressource récupérée depuis \`${h}\` : il suffit de documenter ce choix dans le README.`
            : `Ajouter un attribut \`integrity\` (et \`crossorigin\`) sur l'élément avant de l'attacher au document, ou déclarer cette ressource directement dans le HTML, ou documenter dans le README pourquoi le chargement dynamique vers \`${h}\` est nécessaire.`,
        referentiels: [REF_GUIDE, 'OWASP Top 10 A08:2021 — Intégrité logicielle', 'CWE-829'],
      }));
    }

    walk.simple(ast, {
      AssignmentExpression(n) {
        if (n.left.type !== 'MemberExpression' || n.left.computed) return;
        if (n.left.object.type !== 'Identifier') return;
        const type = variablesElement.get(n.left.object.name);
        if (!type) return;
        if (n.left.property.name !== (type === 'script' ? 'src' : 'href')) return;
        signaler(n, n.left.object.name, n.right);
      },
      // `load('https://cdn…/lib.js')` : l'adresse écrite à l'appel est celle que la fonction donne au script. Une adresse calculée reste dite par le constat de la fonction elle-même.
      CallExpression(n) {
        const chargeur = chargeurs.get(cleDeLAppel(n.callee));
        if (chargeur) {
          if (n.arguments[chargeur.index] && !destination(n.arguments[chargeur.index]).dynamique) signaler(n, chargeur.libelle, n.arguments[chargeur.index], chargeur);
          return;
        }
        if (!/(^|\.)setAttribute$/.test(nomPointe(n.callee) || '')) return;
        if (n.callee.type !== 'MemberExpression' || n.callee.object.type !== 'Identifier') return;
        const type = variablesElement.get(n.callee.object.name);
        if (!type) return;
        if ((chaineLitterale(n.arguments[0]) || '').toLowerCase() !== (type === 'script' ? 'src' : 'href')) return;
        signaler(n, n.callee.object.name, n.arguments[1]);
      },
    });
  });

  return constats;
}

// ---------------------------------------------------------------------------
// C-EXFIL-11 — sortie par une balise, une fenêtre, une navigation ou un formulaire
// ---------------------------------------------------------------------------

/** L'attribut qui fait partir une requête, par balise créée par le code : `new Image().src`, `form.action`. */
const ATTRIBUT_DE_SORTIE = { img: 'src', iframe: 'src', audio: 'src', video: 'src', embed: 'src', object: 'data', form: 'action' };
const CANAL_DE_BALISE = { img: 'balise <img>', iframe: 'balise <iframe>', audio: 'balise <audio>', video: 'balise <video>', embed: 'balise <embed>', object: 'balise <object>', form: 'formulaire' };
/** `location`, `window.location`, `document.location`, `top.location`, `parent.location` : l'adresse de la page, que l'affecter fait quitter. */
const CHEMIN_LOCATION = /^(?:(?:window|self|globalThis)\.)*(?:(?:top|parent)\.)?(?:document\.)?location$/;
/** Ce que ni une adresse de page tierce ni une sortie ne désigne : un fichier de la page, un lien d'application (courriel, téléphone), un contenu en ligne, une ancre. */
const SCHEMA_SANS_HOTE = /^\s*(?:#|\.{0,2}\/(?!\/)|\?|(?:mailto|tel|sms|data|blob|about|javascript):)/i;

/**
 * Où va une adresse écrite dans le code, pour C-EXFIL-11 : `null` quand elle ne sort pas (fichier de la page, ancre, courriel, Grist, poste local) ou n'est
 * qu'un nom (`window.open(lien)`, ce que l'agent a mis dans une cellule), sinon `{ h, partiel }` — `h` l'hôte écrit en toutes lettres (`null` quand l'adresse
 * commence par du calculé), `partiel` quand quelque chose s'y ajoute à l'exécution.
 */
function classerSortie(noeud) {
  const entier = plierLitteraux(noeud);
  const texte = entier ?? prefixeConcatenationLitteral(noeud) ?? '';
  if (texte) {
    if (SCHEMA_SANS_HOTE.test(texte) || !/^\s*(?:https?:)?\/\//i.test(texte)) return null;      // une adresse relative, une ancre, un lien d'application
    // `'https://api.' + sous + '.example'` ne dit pas l'hôte : il faut qu'il soit fermé par ce qui suit (`/`, `?`, `#`) ou que l'adresse soit entière.
    const h = entier !== null || /^\s*(?:https?:)?\/\/[^/?#\s]+[/?#]/i.test(texte) ? hote(texte) : null;
    if (h) return estLocal(h) || estPosteLocal(h) || estGrist(h) ? null : { h, partiel: entier === null };
  }
  // Rien d'écrit en tête : un nom, un accès ou le résultat d'une fonction (`lien`, `ligne.url`, `repoLink('aide')`, `URL.createObjectURL(b)`) est une adresse venue d'ailleurs, que la lecture du code
  // ne suit pas et que l'axe D constate quand la page la demande ; une adresse composée sur place (`base + '?d=' + x`, un gabarit), elle, est dite.
  if (noeud.type !== 'BinaryExpression' && noeud.type !== 'TemplateLiteral') return null;
  if (/^(?:(?:window|self|globalThis|document)\.)*location\b/.test(nomPointe(noeud.type === 'BinaryExpression' ? noeud.left : noeud) || '')) return null;   // l'adresse de la page, prolongée
  return { h: null, partiel: true };
}

/**
 * Ce que le code désigne vraiment : `global(noeud)` donne le nom pointé d'un nœud, l'alias remis sous le nom de l'API, ou `''` quand sa tête est un nom que le widget lie
 * ailleurs (`parent` paramètre, `open` fonction du widget) ; `estLocation` dit si c'est l'adresse de la page (`location`, `window.location`, `top.location`) ;
 * `balise` donne la balise que le code a créée (`new Image()`, `document.createElement('form')`, ou une variable à qui chaque affectation en crée une du même type).
 */
function designationsGlobales(ctx) {
  const sousAlias = nomSousAlias(ctx);
  const alias = aliasDesGlobales(ctx);
  const elements = elementsCrees(ctx);
  const global = (noeud) => {
    const nom = sousAlias(noeud) || '';
    const tete = (nomPointe(noeud) || '').split('.')[0];
    return alias.has(tete) || !nomLieDansLeWidget(ctx, tete) ? nom : '';
  };
  return {
    sousAlias, global,
    estLocation: (noeud) => CHEMIN_LOCATION.test(global(noeud)),
    balise: (noeud) => (noeud.type === 'Identifier' ? elements.get(noeud.name) : baliseCreee(noeud)) ?? null,
  };
}

// ---------------------------------------------------------------------------
// C-EXFIL-12 — canal de sortie que la CSP ne ferme pas : WebRTC et WebTransport
// ---------------------------------------------------------------------------

const CANAUX_HORS_CSP = /^(?:RTCPeerConnection|webkitRTCPeerConnection|WebTransport)$/;

/** Les noms qu'un `new` construit, sous alias et à travers `new (window.RTCPeerConnection || window.webkitRTCPeerConnection)()`. */
function nomsConstruits(callee, global) {
  if (callee.type === 'LogicalExpression') return [...nomsConstruits(callee.left, global), ...nomsConstruits(callee.right, global)];
  if (callee.type === 'ConditionalExpression') return [...nomsConstruits(callee.consequent, global), ...nomsConstruits(callee.alternate, global)];
  const nom = global(callee);
  return nom ? [nom.split('.').pop()] : [];
}

/**
 * Une connexion WebRTC (`new RTCPeerConnection(…)`) ou WebTransport part vers un serveur que le widget désigne (serveur ICE, STUN, TURN), sans `fetch` : la directive `connect-src` de la CSP ne
 * la ferme pas, et rien ne la rend visible à l'exécution dans l'audit (la neutralisation réseau de l'axe D ne la voit pas non plus). Un widget de données n'a aucune raison d'en ouvrir une :
 * « à vérifier », jamais bloquant (un widget de visioconférence est possible, et l'hôte visé n'est pas lu).
 */
export function analyserCanauxHorsCsp(ctx) {
  const constats = [];
  const vus = new Set();
  const { global } = designationsGlobales(ctx);
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    walk.simple(ast, {
      NewExpression(n) {
        const nom = nomsConstruits(n.callee, global).find((x) => CANAUX_HORS_CSP.test(x));
        if (!nom) return;
        const ligne = ligneDe(n);
        const cle = `${unite.chemin}:${ligne}:${nom}`;
        if (vus.has(cle)) return;
        vus.add(cle);
        constats.push(constat({
          regle: 'C-EXFIL-12', axe: 'C', severite: 'majeur', bloquant: false, confiance: 'a_verifier',
          titre: `Connexion ${nom === 'WebTransport' ? 'WebTransport' : 'WebRTC'} ouverte par le widget (${nom})`,
          fichier: unite.chemin, ligne, extrait: extraireSource(unite.source, n).slice(0, 200),
          constat: `Le code construit \`${nom}\`, qui ouvre une connexion vers un serveur que le widget désigne (ICE, STUN, TURN) sans passer par \`fetch\`.`,
          impact: "La directive `connect-src` de la politique de sécurité de contenu ne ferme pas ce canal, et l'audit ne le voit pas à l'exécution : une donnée du document placée dans l'identifiant d'un serveur TURN, ou dans le nom d'hôte d'un serveur STUN, sort sans qu'aucune règle réseau ne la signale. Un widget qui lit des données de tableur n'a pas de raison d'en ouvrir une.",
          remediation: "Supprimer cette connexion. Si le widget fait de la visioconférence ou du pair-à-pair, le dire dans le README, avec les serveurs utilisés et ce qui transite.",
          referentiels: [REF_GUIDE, 'OWASP Top 10 A10:2021 — SSRF / flux sortants', 'CWE-200'],
          preuve: { canal: nom },
        }));
      },
    });
  });
  return constats;
}

export function analyserSortiesNavigation(ctx) {
  const constats = [];
  const vus = new Set();
  const { global, estLocation, balise } = designationsGlobales(ctx);

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    const signaler = (n, canal, valeur) => {
      const classe = classerSortie(valeur);
      if (!classe) return;
      const cle = `${unite.chemin}:${ligneDe(n)}:${canal}`;
      if (vus.has(cle)) return;
      vus.add(cle);
      const calcule = !classe.h;
      const avecDonnees = !calcule && classe.partiel;
      if (classe.h && (canal.startsWith('balise') || canal === 'formulaire')) enregistrerDestination(ctx, classe.h);   // une balise charge d'elle-même ; un lien, la personne le suit
      constats.push(constat({
        regle: 'C-EXFIL-11', axe: 'C', severite: avecDonnees ? 'majeur' : 'mineur', bloquant: false, confiance: 'a_verifier',
        titre: calcule
          ? `Sortie par ${canal} vers une adresse qui commence par du calculé`
          : avecDonnees
            ? `Sortie par ${canal} vers ${classe.h}, avec une adresse complétée à l'exécution`
            : `Sortie par ${canal} vers un service externe : ${classe.h}`,
        fichier: unite.chemin, ligne: ligneDe(n), extrait: extraireSource(unite.source, n).slice(0, 200),
        constat: calcule
          ? `Le code donne à ${canal} une adresse dont le début est calculé à l'exécution : la lecture du code seule ne dit pas vers quel hôte elle part.`
          : avecDonnees
            ? `Le code donne à ${canal} une adresse qui commence par \`${classe.h}\`, un hôte extérieur à l'instance Grist, et la complète à l'exécution (paramètres, chemin).`
            : `Le code donne à ${canal} l'adresse de \`${classe.h}\`, un hôte extérieur à l'instance Grist.`,
        impact: "Une balise, une fenêtre, une navigation ou un formulaire émet une requête sans passer par `fetch`, que les règles réseau lisent : tout ce que l'adresse porte (chemin, paramètres) parvient à l'hôte. C'est la sortie la plus ancienne et la plus discrète (le pixel espion). Un lien voulu vers un autre site et un envoi de données s'écrivent de la même façon : la lecture du code seule ne les distingue pas, d'où « à vérifier ».",
        remediation: "Si c'est un lien que l'agent ouvre volontairement, le dire dans le README. Si une donnée du document entre dans l'adresse, supprimer ce canal ou documenter ce qui part, vers qui, et pourquoi (RGPD).",
        referentiels: [REF_GUIDE, 'OWASP Top 10 A10:2021 — SSRF / flux sortants', 'CWE-200'],
        preuve: { hote: classe.h, canal },
      }));
    };

    // Un lien que le code crée (`const a = document.createElement('a')`) n'est qu'un lien tant que personne ne le suit ; `a.click()` le suit, sans geste de la personne.
    const liensCrees = new Map();   // nom → les adresses que le code lui donne
    const liensClics = new Set();   // noms sur lesquels le code appelle `.click()`
    const lien = (nom, n, valeur) => (liensCrees.get(nom) ?? liensCrees.set(nom, []).get(nom)).push({ n, valeur });
    walk.simple(ast, {
      AssignmentExpression(n) {
        if (n.operator !== '=') return;
        const gauche = n.left;
        // `location = url`, `location.href = url`, `window.location.href = url`
        if (estLocation(gauche) && gauche.type === 'Identifier') return signaler(n, 'navigation (location)', n.right);
        if (gauche.type !== 'MemberExpression') return;
        const propriete = gauche.computed ? chaineLitterale(gauche.property) : gauche.property.name;
        if (propriete === 'href' && estLocation(gauche.object)) return signaler(n, 'navigation (location)', n.right);
        if (estLocation(gauche) && propriete === 'location') return signaler(n, 'navigation (location)', n.right);
        const type = balise(gauche.object);
        if (type === 'a' && propriete === 'href' && gauche.object.type === 'Identifier') return lien(gauche.object.name, n, n.right);
        if (type && ATTRIBUT_DE_SORTIE[type] === propriete) return signaler(n, CANAL_DE_BALISE[type], n.right);
        // Une balise que le widget n'a pas créée (`querySelector('img')`) : seule une adresse qui commence par un hôte écrit et se complète à l'exécution est dite.
        if (!type && propriete === 'src' && classerSortie(n.right)?.partiel && classerSortie(n.right)?.h) return signaler(n, 'balise (src)', n.right);
      },
      CallExpression(n) {
        const appelee = n.callee;
        const nom = global(appelee).replace(/^(?:(?:window|self|globalThis)\.)+/, '');
        if (nom === 'open' && n.arguments.length) return signaler(n, 'window.open()', n.arguments[0]);
        if (appelee.type !== 'MemberExpression' || appelee.computed) return;
        const methode = appelee.property.name;
        if ((methode === 'assign' || methode === 'replace') && estLocation(appelee.object)) return signaler(n, 'navigation (location)', n.arguments[0]);
        if (methode === 'click' && appelee.object.type === 'Identifier' && balise(appelee.object) === 'a') liensClics.add(appelee.object.name);
        if (methode === 'setAttribute') {
          const type = balise(appelee.object);
          const attribut = (chaineLitterale(n.arguments[0]) || '').toLowerCase();
          if (type === 'a' && attribut === 'href' && appelee.object.type === 'Identifier') return lien(appelee.object.name, n, n.arguments[1]);
          if (type && ATTRIBUT_DE_SORTIE[type] === attribut) signaler(n, CANAL_DE_BALISE[type], n.arguments[1]);
        }
      },
    });
    for (const [nom, adresses] of liensCrees) if (liensClics.has(nom)) for (const { n, valeur } of adresses) signaler(n, 'lien <a> suivi par le code (click)', valeur);
  });

  return constats;
}

// ---------------------------------------------------------------------------
// C-EXFIL-06 — import() dont la source est calculée à l'exécution
// ---------------------------------------------------------------------------

/**
 * `analyserSortiesReseau` (C-EXFIL-01) ne signale un `import()` que si sa
 * source est un littéral distant : un `import()` dont la source est calculée
 * (concaténation, variable, template avec expression) n'est actuellement
 * signalé par aucune règle — contrairement à `fetch()`/XHR/WebSocket, qui ont
 * chacun leur variante « source calculée ». C'est précisément le chargement
 * différé (déclenché après un délai ou une interaction) que la méthodologie
 * identifie comme hors de la fenêtre d'observation d'un audit ponctuel.
 */
/**
 * `import(`./chemin/${variable}.js`)` — un template littéral dont la partie
 * fixe commence par `./` ou `../` et dont aucun segment fixe ne contient
 * `http(s):` ni `//` — est le découpage de code recommandé par les bundlers
 * (webpack, Vite) pour le chargement à la demande : le chemin est local par
 * construction, seul le nom de fichier varie. Ne s'applique qu'aux
 * `TemplateLiteral` : une source `Identifier`/`CallExpression` ne porte
 * aucune partie littérale sur laquelle raisonner et reste signalée.
 */
function indiceLocalCertain(noeud) {
  if (noeud.type !== 'TemplateLiteral') return false;
  const premier = noeud.quasis[0]?.value.cooked ?? '';
  if (!/^\.\.?\//.test(premier)) return false;
  const texteFixe = noeud.quasis.map((q) => q.value.cooked ?? '').join('');
  return !/https?:|\/\//i.test(texteFixe);
}

export function analyserImportDynamique(ctx) {
  const constats = [];
  const vus = new Set();

  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    walk.simple(ast, {
      ImportExpression(n) {
        if (chaineLitterale(n.source) !== null) return;         // littéral : déjà couvert par C-EXFIL-01
        if (!estDynamique(n.source)) return;                     // ni littéral ni dynamique reconnu (rare) : rien à affirmer
        if (indiceLocalCertain(n.source)) return;                // découpage de code local recommandé : pas un signal

        const cle = `${unite.chemin}:${ligneDe(n)}`;
        if (vus.has(cle)) return;
        vus.add(cle);

        constats.push(constat({
          regle: 'C-EXFIL-06', axe: 'C', severite: 'majeur', confiance: 'a_verifier',
          titre: "import() dynamique dont la source est calculée à l'exécution",
          fichier: unite.chemin, ligne: ligneDe(n),
          extrait: extraireSource(unite.source, n),
          constat: "Le code appelle `import(...)` avec une source construite à l'exécution (variable, concaténation) plutôt qu'un chemin littéral : la lecture du code seule ne permet pas de savoir quel module sera réellement chargé, ni depuis où.",
          impact: "Un module chargé de cette façon peut être différé (après un délai, une interaction de l'agent) au-delà de la fenêtre d'observation d'un audit ponctuel, et échappe à toute vérification d'intégrité statique. Une fois exécuté, il a tous les privilèges du widget.",
          remediation: "Restreindre la source à une liste blanche de constantes littérales, et documenter dans le README la liste exhaustive des modules chargés dynamiquement et les conditions de leur chargement.",
          referentiels: [REF_GUIDE, 'OWASP Top 10 A08:2021 — Intégrité logicielle', 'CWE-829'],
        }));
      },
    });
  });

  return constats;
}

// ---------------------------------------------------------------------------
// Utilitaires locaux
// ---------------------------------------------------------------------------

/**
 * Le fragment de `contenu` autour de `decalage` (60 caractères avant, 236 après, sans sortir de la ligne, un `…` là où
 * la ligne continue : le tout tient dans les 300 caractères d'un `extrait`) : jamais la ligne entière, qui tient sur
 * plusieurs Mio dans une feuille minifiée et ne montrerait pas la référence.
 */
export function extraitAutour(contenu, decalage) {
  const debut = Math.max(0, decalage - 60);
  const fin = Math.min(contenu.length, decalage + 236);
  const fenetre = contenu.slice(debut, fin);
  const relatif = decalage - debut;
  const saut = fenetre.lastIndexOf('\n', relatif - 1);
  const suite = fenetre.indexOf('\n', relatif);
  const a = saut + 1;
  const b = suite === -1 ? fenetre.length : fenetre[suite - 1] === '\r' ? suite - 1 : suite;
  return `${saut === -1 && debut > 0 ? '…' : ''}${fenetre.slice(a, b)}${suite === -1 && fin < contenu.length ? '…' : ''}`;
}

function extraireSource(source, noeud) {
  if (!noeud || noeud.start == null) return '';
  return source.slice(noeud.start, Math.min(noeud.end, noeud.start + 600));
}
export const reglesC = [
  // En tête : matérialise tout code littéral fourni en chaîne (eval,
  // Function, setTimeout/setInterval, Worker) comme des fichiers de plus de
  // `ctx.fichiers`, AVANT `analyserAccesGrist` — pour que les règles qui
  // portent sur le widget entier (C-GRIST) ou qui consultent d'autres
  // fichiers (C-STOCK-01 et le README) le voient comme n'importe quel autre
  // fichier du dépôt, sans angle mort ni traitement spécial.
  preparerCodeExecuteEnChaine,
  analyserAccesGrist, analyserSortiesReseau, analyserRessourcesExternes,
  analyserInjections, analyserHtmlDeFrameworks, analyserHtmlDangereux, analyserCspPermissive, analyserPostMessage,
  analyserStockage, analyserSecrets, analyserHistorique, analyserInvisibles, analyserRelecteur, analyserAlea,
  analyserEmpreinteAutomatisation, analyserPersistanceHorsWidget,
  analyserEmissionPostMessage, analyserPressePapiers, analyserScriptDynamique, analyserSortiesNavigation, analyserCanauxHorsCsp,
  analyserImportDynamique,
];
