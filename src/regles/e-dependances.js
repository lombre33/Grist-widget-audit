/**
 * Axe E — Chaîne d'approvisionnement et dépendances.
 *
 * Pour un widget, la question n'est pas seulement « une dépendance a-t-elle
 * une faille connue ». C'est d'abord : QUAND ce code tiers est-il récupéré, et
 * par qui ? Une dépendance npm de développement ne s'exécute jamais chez
 * l'agent. Une balise `<script src="https://cdn…">` s'exécute chez chaque
 * agent, à chaque affichage, avec l'accès au document — et son contenu peut
 * changer sans que le dépôt bouge d'une ligne.
 *
 * On classe donc les dépendances en trois anneaux :
 *   1. distantes à l'exécution  — risque maximal, non maîtrisé
 *   2. embarquées dans le dépôt — risque maîtrisé, à jour manuellement
 *   3. de développement         — risque limité au poste du contributeur
 */
import { analyserInstallation } from './e-installation.js';
import path from 'node:path';
import fs from 'node:fs';
import { constat } from '../moteur/modele.js';
import { extraireImportMaps } from '../moteur/analyse-js.js';
import { versionEnTete, licenceEnTete } from '../moteur/minifie.js';
import { minifieSansOrigine } from './b-minifie.js';
import { importsDistants, raisonCarteTardiveBalise, raisonLienDePrechargement, raisonsEntreeNonProtegee } from '../contexte/imports-distants.js';
import { lirePage, integriteProtege, urlDe, urlDeCarte, mentionDe } from '../moteur/page-html.js';
import { creerNpmIsole, REGISTRE_NPM } from './npm-isole.js';
import { preuveDeChargement } from '../moteur/bibliotheque.js';
import { estGrist, documentGristVise } from '../contexte/hotes-grist.js';
import { VERROU_DE_DEPENDANCES } from '../moteur/verrous.js';

const estLocalHote = (h) => !h || h === 'widget.local' || h === 'localhost' || h === '127.0.0.1';
/**
 * Le code que sert un hôte Grist (`docs.getgrist.com`, une équipe `*.getgrist.com`, l'instance de l'État) est celui de Grist, pas une dépendance
 * tierce : pas de constat. Sauf une adresse qui vise un document précis (`/api/docs/<id>/…`) : ce que ce document contient (une pièce jointe) est
 * le code de son auteur, servi sous le nom de l'hôte de Grist, et reste signalé.
 */
const codeDeGrist = (url) => estGrist(url.hostname) && !documentGristVise(url.href);

/** Comment le code charge un module, pour le dire dans le constat (les canaux de `visiteursDImports`). */
const CANAL_DE_CODE = { 'import statique': 'un `import` statique', 'export … from': 'un `export … from`', 'import() distant': 'un `import()`' };

const RAISON_SANS_INTEGRITE = "aucun contrôle d'intégrité (`integrity`)";

/**
 * Ce qui protège un script distant d'une page : son attribut `integrity` bien formé ; ou, pour un `<script type="module" src>` sans aucun attribut `integrity`, la clé `integrity` d'une import map qui précède la balise (mesuré dans Chromium 141 : le module falsifié est refusé, page seule et iframe). Un attribut présent l'emporte même vide ou mal formé, et la carte n'est plus consultée ; un script classique n'est jamais couvert par la carte ; une carte lue après la balise ne protège pas, la balise résout son adresse avant de la voir ; un `<link rel="modulepreload">` de la même adresse, lu avant la carte ou muni d'un attribut vide ou mal formé, a déjà chargé le module sans elle, et la balise le trouve tel quel.
 * `seulementStandard` : Chromium n'exécute pas ce script (un `type` que seul le standard lit), il ne peut donc rien garantir de plus que l'attribut.
 */
function protectionDeLaBalise({ page, lue, s, c, url, carteQuiProtege, lienQuiBrise }) {
  if (integriteProtege(s.attributs.get('integrity'))) return { sri: true, raisons: [] };
  const sansEmpreinte = { sri: false, raisons: [RAISON_SANS_INTEGRITE] };
  if (s.genre !== 'module' || c.seulementStandard || s.attributs.has('integrity')) return sansEmpreinte;
  const carte = carteQuiProtege(page, url.href);
  if (carte === undefined) return sansEmpreinte;
  const lien = lienQuiBrise(page, url.href, carte);
  const causes = [
    ...(carte <= s.debut ? [] : [raisonCarteTardiveBalise(lue.positionDe(carte).ligne, s.ligne)]),
    ...(lien ? [raisonLienDePrechargement(lue.positionDe(carte).ligne, lien)] : []),
  ];
  if (!causes.length) return { sri: true, raisons: [], parLaCarte: true };
  return { sri: false, raisons: [`${RAISON_SANS_INTEGRITE} sur la balise, et ${causes.join(', et ')}`] };
}

const CDN_CONNUS = /(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|code\.jquery\.com|ajax\.googleapis\.com|esm\.sh|skypack\.dev|jspm\.io|cdn\.skypack\.dev)/i;

/** Anneau 1 : code tiers chargé depuis un domaine distant au moment de l'exécution. */
export function analyserDependancesDistantes(ctx) {
  const constats = [];
  const distantes = [];
  const { carteQuiProtege, lienQuiBrise } = importsDistants(ctx);

  for (const f of ctx.fichiers) {
    if (!f.executee || f.binaire || !['.html', '.htm'].includes(f.ext)) continue;
    // Scripts à `src` lus par la passe unique du découpeur (voir `lirePage`) :
    // une URL absolue http(s) ou relative au protocole (`//cdn…`) pointant
    // vers un hôte tiers. Un `src` relatif au document reste local ; un
    // `data:`/`blob:` porte son code en clair, ce n'est pas une dépendance
    // distante (traité par l'axe C). `integrity` ne protège que s'il est bien
    // formé — une valeur vide ou bidon laisse charger n'importe quoi.
    // Seul un script que le navigateur exécute est une dépendance (`execute`) ;
    // l'URL se résout depuis la base effective de la page : sous une `<base>`
    // externe, un `src` relatif est chargé chez un tiers.
    const lue = lirePage(f.contenu);
    for (const s of lue.scripts) {
      for (const c of s.chargements) {
        if (!c.execute) continue;
        const abs = urlDe(c.valeur, s.baseBrute, f.chemin);
        if (!abs || !/^https?:$/.test(abs.protocol) || estLocalHote(abs.hostname) || codeDeGrist(abs)) continue;
        if (/grist-plugin-api\.js/.test(c.valeur)) continue;     // traité par l'axe C
        const protection = protectionDeLaBalise({ page: f, lue, s, c, url: abs, carteQuiProtege, lienQuiBrise });
        distantes.push({
          fichier: f.chemin,
          ligne: s.ligne,
          url: c.valeur,
          adresse: abs.href,
          hote: abs.hostname,
          sri: protection.sri,
          raisons: protection.raisons,
          parLaCarte: protection.parLaCarte,
          versionFigee: /@\d+\.\d+\.\d+/.test(c.valeur) || /\/\d+\.\d+\.\d+\//.test(c.valeur),
          cdn: CDN_CONNUS.test(c.valeur),
          balise: s.balise,
          mention: mentionDe({ dansTemplate: s.dansTemplate, seulementStandard: c.seulementStandard }),
        });
      }
    }
    // Import map (<script type="importmap">) : une bibliothèque résolue par
    // un import nu après une entrée d'import map est chargée à l'exécution
    // au même titre qu'un <script src>, mais la boucle ci-dessus ne la voit
    // jamais — ni `src`, ni contenu JS (c'est du JSON, voir `unitesJs`).
    // L'intégrité s'y vérifie via la clé `integrity` de premier niveau de
    // l'import map, pas un attribut de balise.
    for (const e of extraireImportMaps(f.contenu, f.chemin)) {
      const abs = urlDeCarte(e.url, e.baseBrute, f.chemin);
      if (!abs || !/^https?:$/.test(abs.protocol) || estLocalHote(abs.hostname) || codeDeGrist(abs) || /grist-plugin-api\.js/.test(e.url)) continue;
      // Une empreinte portée par une carte lue après l'entrée, ou brisée par un lien `modulepreload` de l'adresse, ne protège pas : le constat le dit.
      distantes.push({
        fichier: f.chemin,
        ligne: lue.positionDe(e.index).ligne,                    // et non `contenu.slice(0, index).split('\n')` : recopié à chaque entrée, il rendait la règle quadratique (`scripts/chronometrer-pieges.mjs`, entrée « entrées d'import map distantes, une par ligne »)
        url: e.url,
        adresse: abs.href,
        hote: abs.hostname,
        sri: e.sri,
        raisons: e.sri ? [] : e.carte === undefined ? [RAISON_SANS_INTEGRITE] : raisonsEntreeNonProtegee(e, lue),
        versionFigee: /@\d+\.\d+\.\d+/.test(e.url) || /\/\d+\.\d+\.\d+\//.test(e.url),
        cdn: CDN_CONNUS.test(e.url),
        balise: `"${e.spec}": "${e.url}"`,
        mention: e.mention,
      });
    }
  }

  // Le code JavaScript qui charge un module par son adresse (`import 'https://…'`, `export … from`, `import()` à littéral) le charge comme une entrée
  // d'import map : même code tiers, même protection possible, la clé `integrity` d'une import map de la page qui le charge. C'est la seule qui s'applique à
  // lui (Chromium ne lit pas d'attribut sur un `import`). Une adresse d'import nommée ici et dans une import map donne deux constats, à deux endroits.
  // Ce qui protège chaque chargement (et pourquoi certains ne le sont jamais : un worker, l'ordre de la carte et du script) se décide dans
  // `contexte/imports-distants.js`, que C-EXFIL-01 lit aussi.
  for (const { noeud, canal, valeur, url, unite, fichier, ligne, protection } of importsDistants(ctx).imports) {
    if (codeDeGrist(url)) continue;                           // le code de Grist n'est pas une dépendance tierce
    if (estLocalHote(url.hostname) || /grist-plugin-api\.js/.test(valeur)) continue;     // traité par l'axe C
    const { sri, raisons, obstacle } = protection();
    distantes.push({
      fichier: fichier.chemin,
      ligne,
      url: url.href,
      adresse: url.href,
      hote: url.hostname,
      sri,
      raisons,
      obstacle,
      versionFigee: /@\d+\.\d+\.\d+/.test(url.href) || /\/\d+\.\d+\.\d+\//.test(url.href),
      cdn: CDN_CONNUS.test(url.href),
      balise: unite.source.slice(noeud.start, noeud.end).replace(/\s+/g, ' ').slice(0, 200),
      mention: unite.mention,
      canal,
    });
  }

  for (const d of distantes) {
    const problemes = [];
    if (!d.sri) problemes.push(...d.raisons);
    if (!d.versionFigee) problemes.push('version non figée dans l\'URL');
    constats.push(constat({
      regle: 'E-DEP-01', axe: 'E',
      severite: !d.sri ? 'critique' : 'majeur', bloquant: !d.sri,
      confiance: 'certain',
      titre: `Bibliothèque tierce chargée à l'exécution depuis ${d.hote ?? hote(d.url)}`,
      fichier: d.fichier, ligne: d.ligne, extrait: d.balise,
      constat: `Le widget charge \`${d.url}\`${d.canal ? ` par ${CANAL_DE_CODE[d.canal]}` : ''}${problemes.length ? ` — ${problemes.join(', ')}` : ''}.${d.parLaCarte ? " Son empreinte est portée par la clé `integrity` d'une import map de la page, lue avant cette balise." : ''}${d.mention ? ` Précision : ${d.mention}.` : ''}`,
      impact: "Ce code s'exécute chez chaque agent avec l'accès au document que le widget a obtenu. Le dépôt audité ne dit rien de ce qui sera réellement servi : le contenu peut changer à tout moment. Sans `integrity`, le navigateur accepte n'importe quel remplacement — c'est le scénario de compromission de CDN, et il ne laisse aucune trace dans l'historique Git.",
      remediation: !d.canal
        ? "Embarquer la bibliothèque dans le dépôt (`vendor/`), la servir en relatif, et noter sa version et son origine dans le README. Si le chargement distant doit être conservé, figer la version dans l'URL et ajouter `integrity` et `crossorigin=\"anonymous\"`."
        : d.obstacle === 'worker'
          ? "Embarquer le module dans le dépôt (`vendor/`), l'importer en relatif, et noter sa version et son origine dans le README : c'est le seul moyen de le protéger dans un worker, où l'empreinte d'une import map ne s'applique pas."
          : `Embarquer le module dans le dépôt (\`vendor/\`), l'importer en relatif, et noter sa version et son origine dans le README. Si l'import distant doit être conservé, figer la version dans l'URL et déclarer son adresse dans la clé \`integrity\` d'une import map de la page (\`{ "integrity": { "https://…": "sha384-…" } }\`)${d.obstacle === 'worker-non-resolu' ? " ; écrire aussi l'adresse du worker en littéral (`new Worker('./w.js')`), pour que l'audit établisse quel fichier il exécute" : ''}.`,
      referentiels: ['OWASP Top 10 A08:2021 — Software and Data Integrity Failures', 'ANSSI — Recommandations pour la sécurisation des sites web', 'Guide de contribution Grist.Gouv — « no unnecessary dependencies »'],
      preuve: preuveDeChargement(d.adresse),
    }));
  }
  return constats;
}

/**
 * Anneau 2 : code tiers recopié dans le dépôt, sans traçabilité.
 *
 * La détection (`f.vendorise`) est calculée une seule fois par fichier dans
 * `construireContexte` — c'est aussi elle que les axes A et B consultent
 * pour ne pas juger la qualité et la lisibilité d'un code que le
 * contributeur n'a pas écrit (voir `estVendorise` dans
 * `src/contexte/inventaire.js`). Un seul mécanisme de détection, deux usages.
 */
export function analyserDependancesEmbarquees(ctx) {
  const constats = [];
  // `litteralImbrique` (axe C, voir preparerCodeExecuteEnChaine) est aussi
  // marqué `vendorise` pour hériter de l'exemption A/B, mais ce n'est pas une
  // bibliothèque tierce à documenter : à exclure ici spécifiquement.
  // Un fichier minifié sans origine identifiée est dit par B-MIN-01 : la même minification ne se pénalise pas deux fois.
  const suspects = ctx.fichiers.filter((f) => f.vendorise && !f.litteralImbrique && !minifieSansOrigine(f));

  for (const f of suspects) {
    const version = versionEnTete(f.contenu);
    const licence = licenceEnTete(f.contenu);
    constats.push(constat({
      regle: 'E-DEP-02', axe: 'E',
      severite: version && licence ? 'info' : 'mineur', confiance: 'probable',
      titre: `Bibliothèque tierce embarquée : ${f.chemin}${version ? ` (version ${version})` : ' (version non identifiée)'}`,
      fichier: f.chemin,
      constat: `Fichier de ${Math.round(f.taille / 1024)} Ko qui présente les caractéristiques d'un code tiers recopié${version ? '' : ', sans numéro de version repérable dans l\'en-tête'}${licence ? '' : ', sans en-tête de licence'}.`,
      impact: "Embarquer une bibliothèque est la bonne pratique pour un widget — mais sans version ni origine notées, personne ne peut savoir si elle est affectée par une vulnérabilité publiée, ni la mettre à jour en connaissance de cause. Ce fichier est par ailleurs exclu des axes A (qualité) et B (lisibilité) : ils jugent la façon dont le contributeur écrit son propre code, pas le contenu d'une bibliothèque tierce qu'il n'a pas écrite. Il reste pleinement évalué en sécurité (axe C), en condition réelle (axe D) et pour le risque de dépendance (ici, axe E).",
      remediation: "Conserver l'en-tête d'origine du fichier (nom, version, licence, URL de provenance), ou tenir un fichier `vendor/SOURCES.md` listant chaque bibliothèque, sa version et la date de récupération.",
      referentiels: ['ANSSI — Maîtrise du code tiers', 'Décret n° 2021-1559 (code source et transparence)'],
    }));
  }
  return constats;
}

/** Anneau 3 : dépendances npm déclarées, verrouillage, et vulnérabilités connues. */
export async function analyserPaquetNpm(ctx, options = {}) {
  const constats = [];
  const paquet = ctx.paquet;
  if (!paquet) {
    constats.push(constat({
      regle: 'E-DEP-03', axe: 'E', severite: 'info', confiance: 'certain',
      titre: 'Aucun package.json : widget sans chaîne de construction npm',
      constat: "Le dépôt ne déclare pas de dépendances npm.",
      impact: "C'est plutôt favorable pour un widget : moins de code tiers, pas d'étape de construction à reproduire. À confirmer que les bibliothèques utilisées ne sont pas simplement chargées depuis un CDN (voir E-DEP-01).",
      remediation: 'Rien à corriger.',
    }));
    return constats;
  }

  const prod = Object.entries(paquet.dependencies ?? {});
  const dev = Object.entries(paquet.devDependencies ?? {});
  const lock = ctx.fichiers.some((f) => VERROU_DE_DEPENDANCES.test(f.chemin));

  if ((prod.length || dev.length) && !lock) {
    constats.push(constat({
      regle: 'E-DEP-04', axe: 'E', severite: 'majeur', confiance: 'certain',
      titre: 'Dépendances déclarées sans fichier de verrouillage',
      fichier: 'package.json',
      constat: `${prod.length} dépendance(s) de production et ${dev.length} de développement, sans \`package-lock.json\` versionné.`,
      impact: "Deux installations à deux dates différentes n'installent pas le même code. L'audit qui a été fait ne vaut alors que pour l'instant où il a été fait, et une version compromise publiée sous une plage `^` est installée automatiquement.",
      remediation: 'Versionner le fichier de verrouillage produit par `npm install`.',
      referentiels: ['ANSSI — Sécurisation de la chaîne de production logicielle'],
    }));
  }

  const flottantes = prod.filter(([, v]) => /^[\^~]|^\*$|^latest$|^>/.test(String(v)));
  if (flottantes.length) {
    const emplacements = flottantes.map(([n, v]) => ({ nom: n, version: v, ligne: ligneDansPackageJson(ctx, n) })).filter((e) => e.ligne);
    constats.push(constat({
      regle: 'E-DEP-05', axe: 'E', severite: 'mineur', confiance: 'certain',
      titre: `${flottantes.length} dépendance(s) de production à version non figée`,
      fichier: 'package.json', ligne: emplacements[0]?.ligne,
      constat: `Plages ouvertes : ${flottantes.slice(0, 8).map(([n, v]) => `${n}@${v}`).join(', ')}.`,
      impact: "Une plage `^` accepte toute version mineure future, publiée par un mainteneur dont le compte peut être compromis. C'est le vecteur des attaques par dépendance les plus répandues.",
      remediation: 'Figer les versions exactes en production et laisser le fichier de verrouillage faire foi ; mettre à jour de façon délibérée.',
      preuve: emplacements.length ? { emplacements } : null,
    }));
  }

  if (prod.length > 12) {
    constats.push(constat({
      regle: 'E-DEP-06', axe: 'E', severite: 'mineur', confiance: 'certain',
      titre: `${prod.length} dépendances de production pour un widget`,
      fichier: 'package.json',
      constat: `Dépendances directes : ${prod.map(([n]) => n).slice(0, 12).join(', ')}…`,
      impact: "Le guide demande « pas de dépendances inutiles ». Chaque dépendance directe en amène d'autres : la surface réellement auditée devient sans commune mesure avec le code écrit par le contributeur.",
      remediation: "Lister ce que chaque dépendance apporte. Pour un widget, beaucoup de besoins (requêtes, dates, sélecteurs) sont couverts par les API du navigateur.",
      referentiels: ['Guide de contribution Grist.Gouv — « Minimal: no unnecessary dependencies »'],
    }));
  }

  // Vulnérabilités connues : on délègue à `npm audit`, qui interroge la base
  // d'avis GitHub. Sans réseau, on le dit plutôt que de laisser croire que
  // l'absence de constat vaut absence de vulnérabilité.
  if (lock && options.reseau !== false) {
    const r = await npmAudit(ctx.racine);
    if (r.erreur) {
      constats.push(constat({
        regle: 'E-VULN-00', axe: 'E', severite: 'info', confiance: 'certain',
        titre: "Recherche de vulnérabilités connues non aboutie",
        constat: `\`npm audit\` n'a pas pu s'exécuter : ${r.erreur}`,
        impact: "Aucune conclusion ne peut être tirée sur les vulnérabilités publiées des dépendances. L'absence de constat dans cet axe ne vaut pas absence de vulnérabilité.",
        remediation: r.autreVerrou
          ? `Lancer l'audit de l'outil qui a écrit ${r.autreVerrou} (\`yarn npm audit\`, \`pnpm audit\`, \`bun audit\`), ou verser un \`package-lock.json\` (\`npm install --package-lock-only\`) que \`npm audit\` lit.`
          : 'Relancer `npm audit` depuis un poste disposant d\'un accès au registre npm.',
        // Un dépôt avec des dépendances verrouillées (`lock` vrai, sinon on
        // n'entre même pas dans ce bloc) dont on ne peut pas dire s'il a des
        // vulnérabilités connues est un axe E incomplet, pas un axe E propre :
        // sans ce signal, un `npm audit` en échec silencieux se présentait
        // comme un résultat vérifié (E=100), exactement le défaut qu'on a
        // déjà corrigé pour l'axe D. Un dépôt sans dépendance du tout
        // (E-DEP-03) n'entre jamais ici : `lock` y est faux.
        mesurePartielle: true,
      }));
    } else {
      for (const [nom, av] of Object.entries(r.avis ?? {})) {
        const sev = { critical: 'critique', high: 'critique', moderate: 'majeur', low: 'mineur', info: 'info' }[av.severity] ?? 'mineur';
        const prodTouchee = prod.some(([p]) => p === nom) || !av.isDirect;
        constats.push(constat({
          regle: 'E-VULN-01', axe: 'E',
          severite: prodTouchee ? sev : (sev === 'critique' ? 'majeur' : 'mineur'),
          bloquant: prodTouchee && sev === 'critique',
          confiance: 'certain',
          titre: `Vulnérabilité ${av.severity} connue : ${nom}`,
          fichier: 'package.json',
          constat: `${nom} (${av.range}) — ${(av.via ?? []).map((v) => (typeof v === 'string' ? v : v.title)).slice(0, 3).join(' ; ')}`,
          impact: prodTouchee
            ? "La dépendance est livrée au navigateur de l'agent : la vulnérabilité s'applique au widget en fonctionnement."
            : "Dépendance de développement : le risque porte sur le poste du contributeur et la chaîne de construction, pas sur l'agent.",
          remediation: av.fixAvailable ? `Mettre à jour (\`npm audit fix\`${av.fixAvailable?.isSemVerMajor ? ', changement de version majeure requis' : ''}).` : 'Aucun correctif publié : évaluer le remplacement de la dépendance.',
          referentiels: ['GitHub Advisory Database', 'OWASP Top 10 A06:2021 — Composants vulnérables'],
          preuve: { nom, avis: { severity: av.severity, range: av.range } },
        }));
      }
      if (!Object.keys(r.avis ?? {}).length) {
        constats.push(constat({
          regle: 'E-VULN-02', axe: 'E', severite: 'info', confiance: 'certain',
          titre: 'Aucune vulnérabilité connue dans les dépendances npm',
          constat: '`npm audit` ne remonte aucun avis sur les versions verrouillées.',
          impact: "Résultat valable à la date de l'audit et pour les dépendances npm seulement : il ne couvre pas les bibliothèques embarquées à la main ni celles chargées depuis un CDN.",
          remediation: 'Rien à corriger.',
        }));
      }
    }
  }
  return constats;
}

/**
 * Ce que dit la sortie JSON de `npm audit`. Un registre injoignable (hors ligne, certificat refusé) n'est pas une sortie vide : `npm` rend alors un
 * objet `{ message, error }` sans liste `vulnerabilities`. Le lire comme « aucune vulnérabilité » ferait passer un audit raté pour un audit propre.
 * @returns {{avis: object} | {erreur: string}}
 */
export function interpreterAudit(stdout) {
  if (!stdout.trim()) return { erreur: 'sortie vide' };
  const j = JSON.parse(stdout);
  if (j.error || !j.vulnerabilities || typeof j.vulnerabilities !== 'object') return { erreur: String(j.message ?? 'réponse sans liste de vulnérabilités').slice(0, 200) };
  return { avis: j.vulnerabilities };
}

/**
 * Lance `npm audit` dans un dossier neutre, isolé du dépôt audité (voir `npm-isole.js`) — pas dans `racine` directement. On ne copie que ce qu'il
 * faut à l'audit — `package.json` et le verrou (`npm-shrinkwrap.json` ou `package-lock.json`) — jamais le `.npmrc` du dépôt.
 */
async function npmAudit(racine) {
  // npm lit `npm-shrinkwrap.json` avant `package-lock.json` : le même format, le même audit.
  const nomVerrou = ['npm-shrinkwrap.json', 'package-lock.json'].find((nom) => fs.existsSync(path.join(racine, nom)));
  if (!nomVerrou) {
    // Yarn, pnpm et Bun ont leur propre verrou, que `npm audit` ne lit pas : les avis ordinaires de ses paquets ne sont pas mesurés (les paquets malveillants le sont par OSV.dev, `e-bilan.js`).
    const autre = ['yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'].find((nom) => fs.existsSync(path.join(racine, nom)));
    return autre ? { erreur: `il ne lit que package-lock.json et npm-shrinkwrap.json, pas ${autre}`, autreVerrou: autre } : { erreur: 'aucun package-lock.json' };
  }
  const verrou = path.join(racine, nomVerrou);

  const npm = creerNpmIsole();
  try {
    fs.copyFileSync(verrou, path.join(npm.dossier, nomVerrou));
    const paquetSrc = path.join(racine, 'package.json');
    if (fs.existsSync(paquetSrc)) {
      fs.copyFileSync(paquetSrc, path.join(npm.dossier, 'package.json'));
    } else {
      fs.writeFileSync(path.join(npm.dossier, 'package.json'), JSON.stringify({ name: 'gwaudit-audit-isole', version: '0.0.0', private: true }));
    }
    const { stdout } = await npm.lancer(['audit', '--json', '--audit-level=info', '--registry', REGISTRE_NPM])
      .catch((e) => {
        if (e?.code === 'NPM_INTROUVABLE') throw e;   // npm n'a pas pu être lancé : un audit raté, qui dit pourquoi, non une sortie vide
        return { stdout: e.stdout || '' };            // npm audit sort en code ≠ 0 dès qu'il trouve quelque chose
      });
    return interpreterAudit(stdout);
  } catch (e) {
    return { erreur: String(e.message ?? e).slice(0, 200) };
  } finally {
    npm.nettoyer();
  }
}

/**
 * Le nom d'un fichier de licence à la racine : `LICENSE`, `LICENCE`, `COPYING` ou `UNLICENSE`, une extension facultative ; la licence d'un dépôt à double licence, que le nom d'une
 * licence ou un numéro de version suit après un tiret ou un souligné (`LICENSE-MIT`, `LICENSE_APACHE.txt`, `LICENSE-2.0.txt`) ; un fichier du dossier `LICENSES/`, où la
 * norme REUSE range un texte par licence. Aucun autre séparateur de dossier : `docs/LICENSE` n'est pas la licence du dépôt.
 */
const NOM_DE_LICENCE = /^(?:(?:LICEN[SC]E|COPYING|UNLICENSE)(?:\.[a-z]+)?|(?:LICEN[SC]E|COPYING)[-_](?:MIT|APACHE|BSD|GPL|LGPL|AGPL|MPL|EUPL|ISC|CC0|ZLIB|UNLICENSE|\d[\d.]*)(?:\.[a-z]+)?|LICENSES\/[^/]+)$/i;

/** Un fichier dont l'inventaire a lu le texte : un fichier trop gros, un format binaire (`LICENSE.pdf`), le plafond cumulé atteint ou une lecture refusée n'en ont pas. */
const estLu = (f) => typeof f.contenu === 'string';

/** Le nom de la LGPL et celui de la GPL : le texte de chacune nomme l'autre (le préambule de la GPL 2 renvoie à la Lesser, la LGPL 3 reprend les termes de la GPL 3). */
const NOM_LGPL = /GNU (LESSER|LIBRARY) GENERAL PUBLIC/i;
const NOM_GPL = /GNU (AFFERO )?GENERAL PUBLIC/i;
/** La place d'un nom dans le texte, l'infini s'il n'y est pas. */
const placeDe = (nom, texte) => { const i = texte.search(nom); return i === -1 ? Infinity : i; };

/** Les fichiers dont le texte est lu d'abord, puis l'ordre des noms. */
const rangDeLicence = (f) => (estLu(f) ? 0 : 1);

const LICENCE_LUE_MAX = 1024 * 1024;
const LICENCE_EN_TEXTE = /^(?:[^.]*|.*\.(?:md|markdown|txt|rst))$/i;
const parNom = (a, b) => (a.chemin < b.chemin ? -1 : a.chemin > b.chemin ? 1 : 0);

/**
 * L'audit porte sur un dossier d'un dépôt cloné (lien …/tree/<branche>/<dossier>, `ctx.dossiersParents`) qui n'a pas de licence à lui : la licence d'un
 * recueil de widgets est à la racine du dépôt, et vaut pour chaque dossier. Le plus proche des dossiers qui contiennent le dossier audité l'emporte ; son texte
 * est lu comme celui de l'inventaire (texte seulement, borné). Un dossier de dépôt est une donnée hostile : seuls des fichiers ordinaires sont lus.
 */
function licenceDesDossiersParents(ctx) {
  for (const dossier of ctx.dossiersParents ?? []) {
    let noms;
    try { noms = fs.readdirSync(dossier); } catch { continue; }
    const trouves = [];
    for (const nom of noms.filter((n) => NOM_DE_LICENCE.test(n))) {
      const abs = path.join(dossier, nom);
      try {
        const st = fs.lstatSync(abs);
        if (!st.isFile()) continue;
        const chemin = path.relative(ctx.racine, abs).split(path.sep).join('/');
        const lisible = LICENCE_EN_TEXTE.test(nom) && st.size <= LICENCE_LUE_MAX;
        trouves.push({ chemin, taille: st.size, contenu: lisible ? fs.readFileSync(abs, 'utf8') : undefined, duDepot: true });
      } catch { /* illisible : comme absent */ }
    }
    if (trouves.length) return trouves.sort((a, b) => rangDeLicence(a) - rangDeLicence(b) || parNom(a, b))[0];
  }
  return undefined;
}

/** Licence du dépôt : condition d'un fork par l'équipe Grist.Gouv. */
export function analyserLicence(ctx) {
  const constats = [];
  // Plusieurs fichiers de licence à la racine : celui dont l'outil a lu le texte d'abord (un `COPYING.png` qu'il ne lit pas ne doit pas passer devant un
  // `LICENSE` qu'il lit), puis l'ordre des noms (le rang du fichier dans l'inventaire ne décide de rien).
  const licence = ctx.fichiers
    .filter((f) => NOM_DE_LICENCE.test(f.chemin))
    .sort((a, b) => rangDeLicence(a) - rangDeLicence(b) || parNom(a, b))[0]
    ?? licenceDesDossiersParents(ctx);
  if (!licence) {
    constats.push(constat({
      regle: 'E-LIC-01', axe: 'E', severite: 'majeur', bloquant: true, confiance: 'certain',
      titre: 'Aucun fichier de licence à la racine',
      constat: `Le dépôt ne contient pas de fichier LICENSE${ctx.dossiersParents?.length ? ' : ni dans le dossier audité, ni dans les dossiers du dépôt qui le contiennent' : ''}.`,
      impact: "Sans licence explicite, le code reste sous droit d'auteur par défaut : l'équipe Grist.Gouv n'a juridiquement pas le droit de forker le dépôt, ce qui est pourtant le mode d'intégration décrit par le guide (« nous forkons les dépôts que nous jugeons pertinents »). La contribution est inexploitable en l'état.",
      remediation: "Ajouter une licence libre compatible avec l'écosystème Grist (MIT, Apache 2.0) ou avec la doctrine de l'État (EUPL 1.2, recommandée pour le secteur public).",
      referentiels: ['Loi pour une République numérique, art. 9', 'Politique de contribution open source de l\'État', 'EUPL 1.2'],
    }));
  } else {
    const lue = estLu(licence);
    const t = lue ? licence.contenu.slice(0, 3000) : '';
    const type = /MIT License/i.test(t) ? 'MIT'
      : /Apache License/i.test(t) ? 'Apache 2.0'
      : /EUROPEAN UNION PUBLIC LICENCE|EUPL/i.test(t) ? 'EUPL'
      : placeDe(NOM_LGPL, t) < placeDe(NOM_GPL, t) ? 'LGPL'                // celle des deux dont le nom vient d'abord, le titre, est la licence : l'autre n'est que citée
      : NOM_GPL.test(t) ? 'GPL/AGPL'
      : /BSD/i.test(t) ? 'BSD' : 'non identifiée';
    constats.push(constat({
      regle: 'E-LIC-02', axe: 'E', severite: type === 'non identifiée' ? 'mineur' : 'info', confiance: 'certain',
      titre: `Licence du dépôt : ${type}`,
      fichier: licence.chemin,
      constat: lue
        ? `Fichier de licence présent (${Math.round(licence.taille / 1024)} Ko), type détecté : ${type}.${licence.duDepot ? ' Il est dans un dossier du dépôt qui contient le dossier audité : il vaut pour lui.' : ''}`
        : "Fichier de licence présent, dont l'outil n'a pas lu le texte (fichier trop gros, format binaire ou lecture refusée) : son type n'a pas pu être détecté.",
      impact: type === 'GPL/AGPL'
        ? "Licence à effet contaminant : à vérifier avec l'équipe Grist.Gouv avant intégration, elle contraint la redistribution du reste de l'instance."
        : type === 'LGPL'
        ? "Licence à copyleft faible : le code qui l'utilise garde sa licence, mais les modifications du widget lui-même se redistribuent sous la même ; à vérifier avec l'équipe Grist.Gouv avant intégration."
        : type === 'non identifiée'
        ? "Le type de licence n'a pas pu être déterminé automatiquement : à vérifier manuellement."
        : 'Licence compatible avec un fork par l\'équipe Grist.Gouv.',
      remediation: !lue ? "Fournir le texte de la licence dans un fichier texte (`LICENSE` ou `LICENSE.md`) : l'outil, comme l'équipe qui fork le dépôt, le lit sans autre programme."
        : type === 'non identifiée' ? "Utiliser le texte standard non modifié d'une licence reconnue." : 'Rien à corriger.',
      referentiels: ['Politique de contribution open source de l\'État'],
    }));
  }
  return constats;
}

function hote(url) { try { return new URL(url).hostname; } catch { return url; } }

/** Ligne (1-based) où une dépendance est déclarée dans le package.json brut. */
function ligneDansPackageJson(ctx, nomPaquet) {
  const f = ctx.fichiers.find((x) => x.chemin === 'package.json');
  if (!f?.lignes) return null;
  const motif = new RegExp(`"${nomPaquet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:`);
  const i = f.lignes.findIndex((l) => motif.test(l));
  return i === -1 ? null : i + 1;
}

export const reglesE = [
  analyserDependancesDistantes, analyserDependancesEmbarquees,
  analyserPaquetNpm, analyserInstallation, analyserLicence,
];
