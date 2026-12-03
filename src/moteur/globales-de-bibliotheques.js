/**
 * « X is not defined » : l'erreur de la page quand une bibliothèque que l'audit a coupée (la requête vers son CDN est neutralisée, voir dynamique.js) n'a pas posé sa globale. Elle ne dit rien du widget :
 * avec le réseau, la bibliothèque serait là. Elle n'est rangée de ce côté que si la globale manquante est celle d'une bibliothèque CONNUE chargée par une adresse que l'audit a coupée ; toute autre
 * globale introuvable (une faute de frappe, un objet jamais défini) reste une erreur du widget.
 *
 * Deux façons de la reconnaître : une globale courante et les noms que porte l'adresse de sa bibliothèque (`$` : `jquery`), ou, à défaut, un nom d'au moins quatre caractères que l'adresse porte elle-même
 * (`marked` dans `…/npm/marked@12/…`). L'adresse vient du widget : elle n'est lue que pour y chercher ces noms, jamais citée.
 */
const GLOBALES = new Map([
  ['$', ['jquery', 'zepto']], ['jQuery', ['jquery']], ['L', ['leaflet']], ['_', ['lodash', 'underscore']], ['m', ['mithril']], ['d3', ['d3']], ['tui', ['toastui', 'tui']], ['hljs', ['highlight']],
  ['Vue', ['vue']], ['React', ['react']], ['ReactDOM', ['react-dom']], ['Chart', ['chart']], ['Papa', ['papaparse']], ['XLSX', ['xlsx']], ['Swal', ['sweetalert']], ['ClipboardJS', ['clipboard']],
  ['Alpine', ['alpine']], ['Prism', ['prism']], ['ace', ['ace']], ['dayjs', ['dayjs']], ['DOMPurify', ['dompurify']], ['marked', ['marked']], ['JSZip', ['jszip']], ['Handlebars', ['handlebars']],
]);

const NOM_DE_GLOBALE = /^(?:Uncaught\s+)?(?:ReferenceError:\s*)?([A-Za-z_$][\w$]*) is not defined\b/;

/** La globale que ce message d'erreur dit introuvable, ou null si ce n'est pas un « X is not defined ». */
export function globaleIntrouvable(message) {
  return NOM_DE_GLOBALE.exec(String(message ?? '').trim())?.[1] ?? null;
}

/** Vrai si `nom` est la globale d'une bibliothèque que l'une de ces adresses (coupées par l'audit) charge. */
export function globaleDUneBibliothequeCoupee(nom, adresses) {
  if (!nom || !adresses?.length) return false;
  const textes = adresses.map((a) => String(a).toLowerCase());
  const fragments = GLOBALES.get(nom) ?? (nom.length >= 4 ? [nom.toLowerCase()] : []);
  return fragments.some((f) => textes.some((t) => t.includes(f)));
}
