/**
 * Les noms que le widget donne aux API du navigateur (`const f = fetch`, `const st = localStorage`, `const { random } = Math`,
 * `const send = window.fetch.bind(window)`), pour que les règles lisent `f(url)` comme `fetch(url)` et `st.setItem(k, v)` comme
 * `localStorage.setItem(k, v)`. Sans cela, renommer l'API suffisait à ne plus être vu.
 *
 * Le suivi se fait par nom, tous fichiers de la surface confondus. Un nom n'est un alias que si **chaque** endroit qui le lie ou
 * l'affecte (déclaration, paramètre, import renommé, affectation) le fait vers la même API : un `f` qui est ailleurs un paramètre ou
 * une fonction du widget n'est pas lu comme `fetch`. Une règle voit ainsi au plus ce qu'elle verrait si le code était écrit sans alias,
 * jamais un appel de plus que le code ne fait.
 */
import { pourChaqueUniteJs, nomPointe, chaineLitterale } from './analyse-js.js';

/** Les objets et fonctions globaux dont un alias est suivi : ceux que les règles de l'axe C regardent. */
const TETES = new Set([
  'window', 'self', 'globalThis',
  'fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport',
  'navigator', 'document', 'Math', 'localStorage', 'sessionStorage', 'caches', 'indexedDB',
  'eval', 'Function', 'setTimeout', 'setInterval', 'Worker', 'SharedWorker',
  'location', 'open', 'parent', 'top', 'opener',
]);
/** Les balises dont le code garde un nom (`const img = new Image()`, `const f = document.createElement('form')`) : celles qui chargent ou envoient, et celles que C-EXFIL-05 lit déjà. */
const BALISES_SUIVIES = new Set(['img', 'iframe', 'audio', 'video', 'embed', 'object', 'form', 'script', 'link', 'a']);
const GLOBALES_DE_TETE = /^(?:window|self|globalThis)\./;

/**
 * Le chemin d'API que désigne une expression, sans appel ni accès calculé : `fetch`, `window.fetch` (donne `fetch`),
 * `window.fetch.bind(window)` (donne `fetch`), `navigator.clipboard`, `window` ; null sinon.
 */
function cheminDesigne(n) {
  return cheminNormalise(cheminBrut(n), null);
}

/** Le nom pointé d'une expression telle qu'elle est écrite (`w.fetch`, `window.fetch.bind(window)` donne `window.fetch`), sans appel ni accès calculé ; null sinon. */
function cheminBrut(n) {
  if (n?.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.name === 'bind') return cheminBrut(n.callee.object);
  if (n?.type !== 'Identifier' && n?.type !== 'MemberExpression') return null;
  const nom = nomPointe(n);
  if (!nom || nom.includes('()') || nom.includes('[]') || nom.startsWith('this')) return null;
  return nom;
}

/** Le chemin d'API d'un nom pointé : `window.fetch` donne `fetch`, `w.fetch` donne `fetch` quand `w` est un alias connu de `window` ; null si la tête n'est pas une API suivie. */
function cheminNormalise(nom, alias) {
  if (!nom) return null;
  const i = nom.indexOf('.');
  const tete = i < 0 ? nom : nom.slice(0, i);
  const resolu = !TETES.has(tete) && alias?.has(tete) ? alias.get(tete) + (i < 0 ? '' : nom.slice(i)) : nom;
  const chemin = resolu.replace(GLOBALES_DE_TETE, '');
  return TETES.has(chemin.split('.')[0]) ? chemin : null;
}

/** Les noms locaux d'un motif de déstructuration `{ a, b: c, d: { e } }` lu dans `base`, avec le chemin d'API de chacun. */
function liaisonsDeMotif(motif, base, lier) {
  if (motif.type !== 'ObjectPattern') return;
  const global = base === 'window' || base === 'self' || base === 'globalThis';
  for (const p of motif.properties) {
    if (p.type !== 'Property' || p.computed) continue;
    const cle = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' ? String(p.key.value) : null;
    if (!cle) continue;
    const chemin = global ? cle : `${base}.${cle}`;
    if (!TETES.has(chemin.split('.')[0])) continue;
    const valeur = p.value?.type === 'AssignmentPattern' ? p.value.left : p.value;
    if (valeur?.type === 'Identifier') lier(valeur.name, chemin);
    else if (valeur) liaisonsDeMotif(valeur, chemin, lier);
  }
}

/** La balise qu'une expression crée (`new Image()` est `img`, `document.createElement('form')` est `form`), si c'en est une qui se suit ; null sinon. */
export function baliseCreee(n) {
  if (n?.type === 'NewExpression') return nomPointe(n.callee)?.replace(GLOBALES_DE_TETE, '') === 'Image' ? 'img' : null;
  if (n?.type !== 'CallExpression' || !/(^|\.)createElement$/.test(nomPointe(n.callee) || '')) return null;
  const balise = (chaineLitterale(n.arguments[0]) || '').toLowerCase();
  return BALISES_SUIVIES.has(balise) ? balise : null;
}

const memos = new WeakMap();

/**
 * Ce que la surface exécutée de `ctx` dit des noms : `alias` (le nom local vers le chemin d'API : `'f' → 'fetch'`, `'cb' → 'navigator.clipboard'`, `'w' → 'window'`),
 * `elements` (le nom vers la balise que le code lui a créée : `'img' → 'img'`) et `liaisons` (combien d'endroits lient ou affectent chaque nom).
 * Recalculé quand des fichiers s'ajoutent au contexte (le code qu'un `eval` littéral matérialise).
 */
function nomsDeLaSurface(ctx) {
  const memo = memos.get(ctx);
  if (memo && memo.nombre === ctx.fichiers.length) return memo;

  const liaisons = new Map();     // nom → nombre d'endroits où il est lié ou affecté
  const affectations = new Map(); // nom → nombre de `nom = valeur` (une affectation ne lie rien : `location = url` écrit le global)
  const sites = new Map();        // nom → chemins d'API que ces endroits lui donnent
  const compter = (table, nom, valeur = 1) => table.set(nom, (table.get(nom) ?? 0) + valeur);
  const lier = (nom, chemin) => {
    if (!sites.has(nom)) sites.set(nom, new Map());
    compter(sites.get(nom), chemin);
  };

  let enChaine = [];              // `const f = w.fetch` : la tête (`w`) n'est pas une API, mais peut être un alias qu'un autre endroit établit
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, walk }) => {
    const sansValeur = [];        // `let f;` : une déclaration qui ne donne rien au nom
    const enBoucle = new Set();   // `for (const x of …)` : la boucle lui donne une valeur
    const lierValeur = (motif, valeur) => {
      if (!valeur) return;
      const balise = motif.type === 'Identifier' ? baliseCreee(valeur) : null;
      if (balise) return lier(motif.name, `#${balise}`);
      const texte = motif.type === 'Identifier' ? chaineLitterale(valeur) : null;
      if (texte !== null) return lier(motif.name, `=${texte}`);
      const chemin = cheminDesigne(valeur);
      if (!chemin) {
        const brut = cheminBrut(valeur);
        if (brut) enChaine.push({ motif, brut });
        return;
      }
      if (motif.type === 'Identifier') lier(motif.name, chemin);
      else liaisonsDeMotif(motif, chemin, lier);
    };
    walk.simple(ast, {
      VariablePattern(n) { compter(liaisons, n.name); },
      VariableDeclarator(n) {
        if (n.init) lierValeur(n.id, n.init);
        else if (n.id.type === 'Identifier') sansValeur.push(n);
      },
      AssignmentExpression(n) {
        if (n.left.type === 'Identifier') compter(affectations, n.left.name);
        if (n.operator === '=') lierValeur(n.left, n.right);
      },
      ForInStatement(n) { if (n.left.type === 'VariableDeclaration') n.left.declarations.forEach((d) => enBoucle.add(d)); },
      ForOfStatement(n) { if (n.left.type === 'VariableDeclaration') n.left.declarations.forEach((d) => enBoucle.add(d)); },
      // `import { run as exec } from './x.js'` : un nom de plus, d'une autre origine. `import { run }` désigne le `run` exporté, le même nom.
      ImportSpecifier(n) { if (n.local.name !== n.imported.name) compter(liaisons, n.local.name); },
      ImportDefaultSpecifier(n) { compter(liaisons, n.local.name); },
      ImportNamespaceSpecifier(n) { compter(liaisons, n.local.name); },
    });
    for (const d of sansValeur) if (!enBoucle.has(d)) compter(liaisons, d.id.name, -1);
  });

  // Un nom est de son espèce si chaque endroit qui le lie le lie à la même chose : à partir de là seulement, il sert de tête à un autre nom (`const w = window; const f = w.fetch`).
  const resumer = () => {
    const alias = new Map();
    const elements = new Map();
    const textes = new Map();
    for (const [nom, chemins] of sites) {
      const total = [...chemins.values()].reduce((a, b) => a + b, 0);
      if (chemins.size !== 1 || total !== liaisons.get(nom)) continue;
      const [chemin] = chemins.keys();
      if (chemin.startsWith('#')) elements.set(nom, chemin.slice(1));
      else if (chemin.startsWith('=')) textes.set(nom, chemin.slice(1));
      else alias.set(nom, chemin);
    }
    return { alias, elements, textes };
  };
  // Les chaînes se résolvent de tête en queue, au plus une fois chacune ; sans tête établie, un nom reste un nom du widget, que les règles ne lisent pas comme une API.
  // Seules comptent celles dont la tête est un nom que le code lie à une API (ou une autre chaîne) : `const x = objet.propriete` n'entre pas dans la boucle.
  const tetesPossibles = new Set([...sites.keys(), ...enChaine.filter((l) => l.motif.type === 'Identifier').map((l) => l.motif.name)]);
  enChaine = enChaine.filter((l) => tetesPossibles.has(l.brut.split('.')[0]));
  for (let tour = 0; tour < 8 && enChaine.length; tour++) {
    const { alias } = resumer();
    const restantes = [];
    for (const lien of enChaine) {
      const chemin = cheminNormalise(lien.brut, alias);
      if (!chemin) restantes.push(lien);
      else if (lien.motif.type === 'Identifier') lier(lien.motif.name, chemin);
      else liaisonsDeMotif(lien.motif, chemin, lier);
    }
    if (restantes.length === enChaine.length) break;
    enChaine = restantes;
  }
  const { alias, elements, textes } = resumer();
  const resultat = { nombre: ctx.fichiers.length, alias, elements, textes, liaisons, affectations };
  memos.set(ctx, resultat);
  return resultat;
}

/** `Map` du nom local vers le chemin d'API (`'f' → 'fetch'`). */
export const aliasDesGlobales = (ctx) => nomsDeLaSurface(ctx).alias;

/** `Map` du nom local vers la balise que le code lui a créée, quand chaque endroit qui lie ce nom lui en crée une du même type (`const img = new Image()` : `'img' → 'img'`). */
export const elementsCrees = (ctx) => nomsDeLaSurface(ctx).elements;

/**
 * Une fonction `noeud → texte` : la chaîne qu'un littéral écrit, ou que porte un nom dont chaque endroit qui le lie lui donne la même chaîne littérale
 * (`const ORIGINE = '*'` : `ORIGINE` vaut `'*'`) ; null sinon.
 */
export function texteDe(ctx) {
  const { textes } = nomsDeLaSurface(ctx);
  return (noeud) => chaineLitterale(noeud) ?? (noeud?.type === 'Identifier' ? textes.get(noeud.name) ?? null : null);
}

/**
 * Vrai si le widget déclare ce nom quelque part (variable, paramètre, fonction, classe, `catch`, import) sans que ce soit un alias d'API suivi : le nom n'est
 * alors plus le global que son orthographe évoque (`open(url)` dans un widget qui définit `function open`). Une simple affectation (`location = url`) ne le déclare pas.
 */
export function nomLieDansLeWidget(ctx, nom) {
  const { alias, elements } = nomsDeLaSurface(ctx);
  return declarationsDe(ctx, nom) > 0 && !alias.has(nom) && !elements.has(nom);
}

/** Combien de fois le widget déclare ce nom (variable, paramètre, fonction, classe, `catch`, import) : une fonction qui n'existe qu'une fois se lit là où elle est écrite. */
export function declarationsDe(ctx, nom) {
  const { liaisons, affectations } = nomsDeLaSurface(ctx);
  return (liaisons.get(nom) ?? 0) - (affectations.get(nom) ?? 0);
}

/**
 * Une fonction `noeud → nom pointé` qui remet l'alias sous le nom de l'API : `f(url)` après `const f = fetch` se lit `fetch`, `st.setItem` après
 * `const st = localStorage` se lit `localStorage.setItem`. Sans alias, le nom pointé tel que `nomPointe` le donne.
 */
export function nomSousAlias(ctx) {
  const alias = aliasDesGlobales(ctx);
  return (noeud) => {
    const nom = nomPointe(noeud);
    if (!nom || !alias.size) return nom;
    const i = nom.indexOf('.');
    const tete = i < 0 ? nom : nom.slice(0, i);
    return alias.has(tete) ? alias.get(tete) + (i < 0 ? '' : nom.slice(i)) : nom;
  };
}
