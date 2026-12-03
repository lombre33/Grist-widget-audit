/**
 * Les noms que le widget lit sur ce qu'il reçoit : `r.Message`, `r['Date de naissance']`, `const { Titre } = r`. L'axe D les donne à son document de test, chacun rempli de la charge
 * de l'audit : un widget qui affiche `r.Message` ne montre rien d'une colonne qui s'appelle `Nom`, et la charge qu'une personne glisse dans un champ de formulaire public ne l'atteint
 * pas. Un nom lu qui n'est pas une colonne (une propriété d'élément, d'événement) ne fait qu'ajouter une colonne que personne ne lit.
 *
 * Sont laissés de côté ce qu'un enregistrement ne porte jamais : un nom qu'on appelle (`el.appendChild(…)`), qu'on écrit (`el.className = …`), un objet global du navigateur
 * (`document.body`, `Math.max`), les noms de `Object.prototype` (`__proto__`, `constructor` : un nom de ce genre dans le document de test en changerait la forme) et `id`, qui existe déjà.
 * La liste est bornée, les noms les plus lus d'abord.
 *
 * Le texte vient du widget : ces noms ne sont ni cités dans un constat ni mis dans une page ; ils ne servent que de clés au document de test.
 */
import { pourChaqueUniteJs } from './analyse-js.js';

const BORNE_NOMS = 80;
const BORNE_LONGUEUR = 60;
const RESERVES = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype', 'id']);
/** Les objets que le navigateur ou la langue fournissent : `document.title`, `console.log`, `Math.PI`, `grist.docApi` ne sont pas des colonnes. */
const GLOBAUX = new Set(['document', 'window', 'self', 'globalThis', 'console', 'Math', 'JSON', 'Object', 'Array', 'Number', 'String', 'Date', 'Promise', 'Intl', 'Reflect', 'Symbol', 'location', 'navigator', 'localStorage', 'sessionStorage', 'history', 'screen', 'grist', 'parent', 'top', 'event']);

/** L'identifiant tout au bout de la chaîne d'accès (`document.body.style` donne `document`), ou null. */
function tete(n) {
  while (n?.type === 'MemberExpression') n = n.object;
  return n?.type === 'Identifier' ? n.name : null;
}

const nomValide = (nom) => typeof nom === 'string' && nom.length > 0 && nom.length <= BORNE_LONGUEUR && !RESERVES.has(nom) && !/[\u0000-\u001f]/.test(nom);

/** @returns {string[]} au plus `BORNE_NOMS` noms, les plus lus d'abord */
export function colonnesLuesParLeWidget(ctx) {
  const lus = new Map();
  const compter = (nom) => { if (nomValide(nom)) lus.set(nom, (lus.get(nom) ?? 0) + 1); };
  pourChaqueUniteJs(ctx, { surfaceSeulement: true, ignorerVendorise: true }, ({ ast, walk }) => {
    walk.ancestor(ast, {
      MemberExpression(n, _etat, ancetres) {
        const parent = ancetres[ancetres.length - 2];
        if (parent?.type === 'CallExpression' && parent.callee === n) return;
        if (parent?.type === 'AssignmentExpression' && parent.left === n) return;
        if (GLOBAUX.has(tete(n))) return;
        if (!n.computed) compter(n.property.name);
        else if (n.property.type === 'Literal' && typeof n.property.value === 'string') compter(n.property.value);
      },
      // `const { Titre, 'Date de naissance': date } = r` : les clés du motif sont lues sur la valeur.
      ObjectPattern(n) {
        for (const p of n.properties) {
          if (p.type !== 'Property' || p.computed) continue;
          compter(p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' && typeof p.key.value === 'string' ? p.key.value : null);
        }
      },
    });
  });
  return [...lus].sort((a, b) => b[1] - a[1]).slice(0, BORNE_NOMS).map(([nom]) => nom);
}
