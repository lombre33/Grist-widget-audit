/**
 * C-XSS-08 — du HTML rendu tel quel par un framework.
 *
 * `innerHTML` et ses cousins sont vus par C-XSS-01. Les frameworks ont leur propre porte, nommée pour avertir : `v-html` (Vue), `x-html` (Alpine), `dangerouslySetInnerHTML` (React),
 * `unsafeHTML` (lit), `m.trust` (Mithril), `Handlebars.SafeString`, et les deux « contournements » d'Angular (`bypassSecurityTrustHtml`, `$sce.trustAsHtml`). Une valeur de cellule qui passe par
 * l'une d'elles est lue comme du balisage : `<img src=x onerror=…>` dans un champ de formulaire public s'exécute dans le widget, avec les droits de la personne qui regarde la table.
 *
 * Ne sont PAS relevés `[innerHTML]` d'Angular et `ng-bind-html` d'AngularJS : ils assainissent la valeur d'eux-mêmes, et seul le contournement explicite est une faille.
 * Seule une valeur construite à l'exécution compte ; un texte littéral n'est pas une injection. Un gabarit écrit dans une chaîne (`template: '<p v-html="x">'`) est lu comme une page.
 */
import { constat } from '../moteur/modele.js';
import { pourChaqueUniteJs, estDynamique, parser, chaineLitterale } from '../moteur/analyse-js.js';
import { parcourirPage } from '../moteur/page-html.js';
import { numeroLigne } from '../moteur/lignes.js';

const REFERENTIELS = ['OWASP Top 10 A03:2021 — Injection', 'CWE-79'];
const REMEDIATION = "Afficher la valeur comme du texte (`{{ valeur }}` pour Vue, Alpine et Handlebars, un nœud texte pour React ou lit). Si du HTML riche est indispensable, l'assainir avant (DOMPurify embarqué dans le dépôt, documenté).";
const IMPACT = "Une valeur de cellule qui contient `<img src=x onerror=…>` devient du code exécuté dans le widget : un contributeur, ou n'importe qui par un formulaire public, attaque alors la personne qui ouvre la table, avec l'accès au document que le widget a obtenu.";

/** Les attributs de gabarit qui posent du HTML sans l'assainir, avec le framework qui les lit. */
const ATTRIBUTS = new Map([['v-html', 'Vue'], ['x-html', 'Alpine']]);
/** Les appels qui donnent du HTML pour sûr au framework : le nom de la fonction (dernier segment) et le framework. */
const APPELS = new Map([['unsafeHTML', 'lit'], ['bypassSecurityTrustHtml', 'Angular'], ['trustAsHtml', 'AngularJS']]);
const CLES_HTML = new Set(['innerHTML', 'outerHTML']);

/** Vrai si l'expression de l'attribut (du JavaScript : `items[0].texte`, `'<b>x</b>'`) est construite à l'exécution. Une expression qu'acorn ne lit pas est tenue pour dynamique. */
function expressionDynamique(texte) {
  if (!/\S/.test(texte)) return false;
  const ast = parser(`(${texte}\n)`);
  const instruction = ast?.body?.[0];
  return instruction?.type === 'ExpressionStatement' ? estDynamique(instruction.expression) : true;
}

/** Les attributs `v-html` / `x-html` d'un texte de page dont l'expression est dynamique : `{ nom, framework, ligne, balise }`, la ligne comptée dans ce texte. */
function attributsDeGabarit(texte) {
  const trouves = [];
  parcourirPage(texte, {
    ouverture(balise) {
      for (const a of balise.attrs) {
        const framework = ATTRIBUTS.get(a.name);
        if (framework && expressionDynamique(a.value)) trouves.push({ nom: a.name, framework, ligne: numeroLigne(texte, balise.location.startOffset), balise: texte.slice(balise.location.startOffset, balise.location.endOffset) });
      }
    },
  });
  return trouves;
}

const nomDeCle = (p) => (p.computed ? chaineLitterale(p.key) : p.key.type === 'Identifier' ? p.key.name : chaineLitterale(p.key));
const nomAppele = (callee) => (callee.type === 'Identifier' ? callee.name : callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : null);

/** Le texte d'une chaîne ou d'un gabarit de chaînes (les morceaux écrits, bout à bout), ou null si le nœud n'en est pas un. */
function texteEcrit(n) {
  if (n?.type === 'TemplateLiteral') return n.quasis.map((q) => q.value.cooked ?? '').join('');
  return chaineLitterale(n);
}

export function analyserHtmlDeFrameworks(ctx) {
  const constats = [];
  const poser = ({ fichier, ligne, extrait, framework, sink, fait }) => constats.push(constat({
    regle: 'C-XSS-08', axe: 'C', severite: 'majeur', confiance: 'probable',
    titre: `HTML rendu sans assainissement (${framework}, ${sink})`,
    fichier, ligne, extrait,
    constat: `${fait} : ${framework} donne ce texte au navigateur comme du balisage, sans l'assainir.`,
    impact: IMPACT, remediation: REMEDIATION, referentiels: REFERENTIELS,
  }));

  for (const f of ctx.fichiers) {
    if (!f.executee || f.binaire || !['.html', '.htm'].includes(f.ext)) continue;
    for (const a of attributsDeGabarit(f.contenu)) {
      poser({ fichier: f.chemin, ligne: a.ligne, extrait: a.balise, framework: a.framework, sink: a.nom, fait: `La page lie l'attribut \`${a.nom}\` à une valeur calculée à l'exécution` });
    }
  }

  pourChaqueUniteJs(ctx, { surfaceSeulement: true, ignorerVendorise: true }, ({ ast, ligneDe, walk, unite }) => {
    if (!ast) return;
    const extrait = (n) => unite.source.slice(n.start, Math.min(n.end, n.start + 300));
    const ici = (n) => ({ fichier: unite.chemin, ligne: ligneDe(n), extrait: extrait(n) });
    walk.ancestor(ast, {
      Property(n, _etat, ancetres) {
        if (ancetres[ancetres.length - 2]?.type !== 'ObjectExpression') return;
        const cle = nomDeCle(n);
        if (cle === 'dangerouslySetInnerHTML') {
          const html = n.value.type === 'ObjectExpression' ? n.value.properties.find((p) => p.type === 'Property' && nomDeCle(p) === '__html')?.value : n.value;
          if (html && estDynamique(html)) poser({ ...ici(n), framework: 'React', sink: 'dangerouslySetInnerHTML', fait: 'Le code donne à `dangerouslySetInnerHTML` une valeur construite à l\'exécution' });
        } else if (CLES_HTML.has(cle) && estDynamique(n.value)) {
          // `Object.assign(el, { innerHTML: x })` est déjà dit par C-XSS-01 : ici ne restent que les objets d'options d'un framework (`h('div', { innerHTML: x })`, `domProps`).
          const appel = ancetres[ancetres.length - 3];
          if (appel?.type === 'CallExpression' && nomAppele(appel.callee) === 'assign') return;
          poser({ ...ici(n), framework: 'Vue', sink: cle, fait: `Le code range dans les options d'un élément \`${cle}\` avec une valeur construite à l'exécution` });
        } else if (cle === 'template') {
          const texte = texteEcrit(n.value);
          if (texte) for (const a of attributsDeGabarit(texte)) poser({ ...ici(n), framework: a.framework, sink: a.nom, fait: `Le gabarit écrit dans le code lie l'attribut \`${a.nom}\` à une valeur calculée à l'exécution` });
        }
      },
      CallExpression(n) {
        const nom = nomAppele(n.callee);
        const framework = APPELS.get(nom);
        if (framework && estDynamique(n.arguments[0])) poser({ ...ici(n), framework, sink: `${nom}()`, fait: `Le code appelle \`${nom}\` avec une valeur construite à l'exécution` });
        if (nom === 'trust' && n.callee.type === 'MemberExpression' && n.callee.object.type === 'Identifier' && n.callee.object.name === 'm' && estDynamique(n.arguments[0])) {
          poser({ ...ici(n), framework: 'Mithril', sink: 'm.trust()', fait: 'Le code appelle `m.trust` avec une valeur construite à l\'exécution' });
        }
      },
      NewExpression(n) {
        const c = n.callee;
        if (c.type === 'MemberExpression' && !c.computed && c.property.name === 'SafeString' && c.object.type === 'Identifier' && c.object.name === 'Handlebars' && estDynamique(n.arguments[0])) {
          poser({ ...ici(n), framework: 'Handlebars', sink: 'SafeString', fait: 'Le code crée un `Handlebars.SafeString` avec une valeur construite à l\'exécution' });
        }
      },
    });
  });
  return constats;
}
