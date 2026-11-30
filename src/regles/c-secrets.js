/**
 * C-SECRET-01 : un secret en dur dans le dépôt.
 *
 * Un secret versionné dans un dépôt public est compromis dès sa publication, et un widget, exécuté chez le client, ne
 * peut pas en détenir un. La règle ne dit « secret » que sur une preuve, et dit « à vérifier » quand elle n'en a pas :
 *
 *  1. Un FORMAT DE FOURNISSEUR (clé d'accès AWS, jeton GitHub, clé privée…) dans le texte de n'importe quel fichier, carte
 *     de sources et README compris : le format est la preuve (critique, bloquant). Une clé que son fournisseur publie pour
 *     être embarquée dans une page (Google, Stripe, Mapbox, un JWT dont la charge utile dit `"role":"anon"`) est une
 *     information, non un secret : un widget s'exécute chez le client. La clé d'exemple de la documentation d'AWS n'est rien.
 *  2. « NOM = VALEUR » : un nom qui évoque un secret (`apiKey`, `password`…) qui reçoit un littéral. Lu dans l'arbre d'un
 *     fichier JS (déclaration, propriété, affectation : le texte d'un message qui cite `token: 'ma-cle'` n'est pas une
 *     affectation), et ligne à ligne dans les fichiers de configuration (`.env`, `.json`, `.yml`, `.ini`…). Jamais dans
 *     une carte de sources ni un README, qui citent du code sans en être. La valeur est jugée, dans cet ordre :
 *       a. un leurre manifeste (un seul caractère répété, une suite, des mots joints dont l'un est un mot de remplacement, derrière le
 *          préfixe d'une clé : `ghp_xxxx…`, `xoxb-your-bot-token`, l'UUID nul) : rien, avant le format comme avant l'allure générée. Ce qui
 *          n'est pas tiré au hasard n'est pas un secret, et un vrai secret n'a pas cette forme : la forme de mots seule ne fait pas un leurre
 *          (des mots joints sans mot de remplacement, que le hasard forme parfois en lettres seules, n'en sont pas). Limite : une clé tirée au
 *          hasard dont l'un des morceaux est, par hasard, un mot de remplacement entier, et dont les autres ont la forme de mots, passe pour
 *          un leurre, donc n'est ni signalée ni masquée ; `scripts/mesurer-leurres-au-hasard.mjs` compte ces tirages, par forme de fournisseur ;
 *       b. allure d'une valeur générée : critique, bloquant ;
 *       c. valeur de remplacement, phrase ou libellé (`Passwort`, `Contraseña` : un mot de langue écrit avec une capitale, sans
 *          chiffre ni symbole) : rien ;
 *       d. autre chose (un mot de passe choisi à la main, une clé d'essai) : majeur « à vérifier », non bloquant, sauf dans un fichier
 *          de configuration d'exemple (`.env.example`, `.sample`, `.template` ; jamais un script), où seuls un format à corps aléatoire et l'allure
 *          générée comptent.
 *
 * Aucun constat, aucun extrait, aucune preuve ne redit la valeur en entier : l'extrait est masqué, la preuve garde le
 * nom, la longueur et les mesures qui ont fait juger la valeur. Le masque vaut pour tout constat de toute règle, qui le
 * traverse à sa création (`constat()` appelle `masquerLesSecrets`) : une règle qui recopie un jeton dans son extrait ne
 * le porte jamais dans un rapport.
 */
import { constat } from '../moteur/modele.js';
import { pourChaqueUniteJs, chaineLitterale } from '../moteur/analyse-js.js';
import { numeroLigne } from '../moteur/lignes.js';
import { citer, citerSiBesoin } from '../moteur/texte-du-widget.js';
import { VERROU_A_TOUT_NIVEAU } from '../moteur/verrous.js';

/**
 * Le début d'une suite de caractères de base64 URL. Les formats dont la queue est une suite longue ne se cherchent qu'à son
 * début : un départ à chaque `eyJ` d'une suite `eyJ-eyJ-eyJ-…` relirait la suite entière à chaque fois, quadratique sur un
 * dépôt qui n'a qu'à répéter le motif (un quadratique sur un dépôt hostile est un déni de service).
 */
const DEBUT_DE_SUITE = '(?<![A-Za-z0-9_-])';

/**
 * Chaque suite gloutonne de ces motifs a une borne haute. L'analyseur d'expressions régulières de V8 garde un état par caractère d'une
 * suite gloutonne, et sa pile déborde (`RangeError: Maximum call stack size exceeded`) à quelques millions de caractères : 16 Mio de
 * base64 URL, plus grand que tout jeton, feraient échouer toute la règle, et avec elle les secrets du reste du dépôt. Un jeton opaque
 * tient en moins de 512 caractères ; un segment de JWT tient dans un en-tête HTTP (16 384 caractères, la taille que Node accepte).
 * Au-delà, la suite n'est pas un jeton : c'est une donnée.
 *
 * Les formats que les fournisseurs émettent. `publique` : une clé que le fournisseur publie pour être embarquée dans une
 * page, protégée par une restriction côté fournisseur et non par son secret. `exemple` : une valeur du format que la
 * documentation du fournisseur publie, qui n'ouvre rien. `valide` : ce que le motif ne dit pas et que le format garantit
 * (une clé tirée au hasard n'est pas un mot). `extrait` : ce qu'on montre de la valeur, quand la masquer ne dit rien.
 * `lire` : ce que la valeur dit d'elle-même et que son motif ne dit pas (`null` : rien, le format vaut ce qu'il vaut) ; c'est
 * par là qu'un JWT de rôle anonyme devient une clé publique par conception. `indice` : un texte que toute valeur du format contient, pour
 * n'appliquer le motif qu'aux textes qui le portent (le masque des secrets passe par chaque constat). `aleatoire` : ce que le fournisseur
 * tire au hasard derrière son préfixe est la preuve : une valeur dont cette partie se voit fausse (`ghp_xxxx…`, `xoxb-your-bot-token`)
 * n'est pas une clé, même au bon format.
 */
export const FORMATS = [
  { id: 'aws', libelle: "clé d'accès AWS", indice: 'AKIA', aleatoire: true, re: /\bAKIA[0-9A-Z]{16}\b/g, exemple: (t) => /EXAMPLE$/.test(t) },
  { id: 'github', libelle: 'jeton personnel GitHub', indice: 'ghp_', aleatoire: true, re: /\bghp_[A-Za-z0-9]{36}\b/g },
  { id: 'github-pat', libelle: 'jeton personnel GitHub (format récent)', indice: 'github_pat_', aleatoire: true, re: /\bgithub_pat_[A-Za-z0-9_]{50,512}\b/g },
  // `sk-` suivi d'une suite alphanumérique (les clés d'origine) ou d'un type (`sk-proj-`, `sk-svcacct-`, `sk-admin-`) puis d'une suite à tirets et soulignés (les clés actuelles).
  // Une clé tirée au hasard a des minuscules, des majuscules et des chiffres : `sk-` suivi d'un long mot en casse mixte n'en est pas une.
  { id: 'openai', libelle: "clé d'API de type OpenAI", indice: 'sk-', aleatoire: true, re: /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,512}|[A-Za-z0-9]{32,512})\b/g, valide: (t) => classesDe(t.replace(/^sk-(?:(?:proj|svcacct|admin)-)?/, '')) >= 3 },
  { id: 'slack', libelle: 'jeton Slack', indice: 'xox', aleatoire: true, re: /\bxox[baprs]-[A-Za-z0-9-]{10,512}\b/g },
  // L'en-tête seul n'est pas une clé : une bibliothèque qui lit des clés PEM le cite. Le corps (une suite de base64 que l'en-tête annonce, d'au plus 120 caractères de séparation : retours à la ligne, échappés ou non, guillemets, concaténation) est la preuve.
  { id: 'pem', libelle: 'clé privée', indice: '-----BEGIN', extrait: (t) => `${t} (corps non reproduit)`, re: /-----BEGIN (?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP) )?PRIVATE KEY(?: BLOCK)?-----(?=[\s\S]{0,120}?[A-Za-z0-9+/]{40})/g },
  { id: 'jwt', libelle: 'jeton JWT', indice: 'eyJ', re: new RegExp(`${DEBUT_DE_SUITE}eyJ[A-Za-z0-9_-]{10,16384}\\.[A-Za-z0-9_-]{10,16384}\\.[A-Za-z0-9_-]{10,16384}\\b`, 'g'), lire: lireJwt },
  { id: 'google', libelle: "clé d'API Google", indice: 'AIza', aleatoire: true, re: /\bAIza[0-9A-Za-z_-]{35}\b/g, publique: true },
  { id: 'stripe', libelle: 'clé publique Stripe', indice: 'pk_', aleatoire: true, re: /\bpk_(?:live|test)_[A-Za-z0-9]{16,512}\b/g, publique: true },
  { id: 'mapbox', libelle: 'jeton public Mapbox', indice: 'pk.eyJ', re: /\bpk\.eyJ[A-Za-z0-9_-]{10,16384}\.[A-Za-z0-9_-]{10,16384}\b/g, publique: true },
  // Les clés des fournisseurs d'IA : ce qu'un balayage de dépôts publics cherche en premier (une clé volée se revend, ou se dépense). Chacune est un secret : un widget ne peut pas la détenir.
  // `sk-ant-` : le type (`api03`, `admin01`, `oat01`) puis une longue suite à tirets et soulignés. Le dernier signe n'est jamais `\b` : la suite peut finir par `-` ou `_`.
  { id: 'anthropic', libelle: "clé d'API Anthropic", indice: 'sk-ant-', aleatoire: true, re: /\bsk-ant-[a-z]{3,8}\d{2}-[A-Za-z0-9_-]{60,512}(?![A-Za-z0-9_-])/g },
  // Les préfixes courts (`hf_`, `gsk_`, `r8_`) ouvrent aussi des identifiants de code : une suite de mots en casse mixte derrière eux (`hf_calculateTheTotalPrice…`) n'est pas une clé tirée au hasard.
  { id: 'huggingface', libelle: 'jeton Hugging Face', indice: 'hf_', aleatoire: true, re: /\bhf_[A-Za-z0-9]{34}\b/g, valide: (t) => ressembleAuHasard(t.slice(3)) },
  { id: 'groq', libelle: "clé d'API Groq", indice: 'gsk_', aleatoire: true, re: /\bgsk_[A-Za-z0-9]{52}\b/g, valide: (t) => ressembleAuHasard(t.slice(4)) },
  { id: 'openrouter', libelle: "clé d'API OpenRouter", indice: 'sk-or-v1-', aleatoire: true, re: /\bsk-or-v1-[a-f0-9]{64}\b/g },
  { id: 'xai', libelle: "clé d'API xAI", indice: 'xai-', aleatoire: true, re: /\bxai-[A-Za-z0-9]{80}\b/g },
  { id: 'perplexity', libelle: "clé d'API Perplexity", indice: 'pplx-', aleatoire: true, re: /\bpplx-[A-Za-z0-9]{48}\b/g },
  { id: 'replicate', libelle: "jeton Replicate", indice: 'r8_', aleatoire: true, re: /\br8_[A-Za-z0-9]{37}\b/g, valide: (t) => ressembleAuHasard(t.slice(3)) },
];

/** Une suite tirée au hasard a au moins deux classes de caractères et n'est pas faite de mots (un identifiant en casse mixte, `calculateTheTotalPriceForTheCustomer`, l'est). */
const ressembleAuHasard = (corps) => classesDe(corps) >= 2 && motsDeLaValeur(corps) === null;

/**
 * Le début fixe d'une clé, celui qui dit son fournisseur, par opposition à ce que le fournisseur tire au hasard derrière lui : les
 * préfixes des formats ci-dessus, et ceux de clés que l'outil ne reconnaît pas encore comme un format (Stripe `sk_live_` et `sk_test_`,
 * Anthropic `sk-ant-`, Slack `xapp-`, les autres jetons GitHub). Ce qui les suit est jugé de la même façon, que la clé soit un format ou non.
 */
const PREFIXE_DE_CLE = /^(?:AKIA|AIza|gh[pousr]_|github_pat_|xox[baprs]-|xapp-(?:\d+-)?|sk-(?:(?:proj|svcacct|admin)-|ant-(?:[a-z]+\d+-)?|or-v1-)?|[sr]k_(?:live|test)_|pk_(?:live|test)_|hf_|gsk_|xai-|pplx-|r8_)/;

/**
 * Les valeurs d'un texte qui ont le format d'un fournisseur : `{ format, valeur, index, lu }`, dans l'ordre du texte. `lu` : ce que la valeur
 * dit d'elle-même quand son format sait la lire (`null` sinon). Une valeur dont la partie tirée au hasard se voit fausse (`estCorpsDeLeurre`)
 * n'est pas une clé : elle n'est pas rendue.
 */
export function formatsDans(texte, formats = FORMATS) {
  const trouves = [];
  for (const format of formats) {
    if (!texte.includes(format.indice)) continue;
    for (const m of texte.matchAll(format.re)) {
      if (format.exemple?.(m[0]) || format.valide?.(m[0]) === false) continue;
      if (format.aleatoire && estCorpsDeLeurre(m[0].replace(PREFIXE_DE_CLE, ''))) continue;
      trouves.push({ format, valeur: m[0], index: m.index, lu: format.lire?.(m[0]) ?? null });
    }
  }
  return trouves.sort((a, b) => a.index - b.index);
}

/**
 * La charge utile d'un JWT (son deuxième segment, décodé comme du JSON), quand elle dit `role` égal à `anon`. La clé que des fournisseurs
 * (Supabase) publient pour être embarquée dans une page est un JWT de rôle anonyme : elle ne donne que les droits que tout visiteur a déjà.
 * Tout autre jeton (un autre rôle, `service_role` compris, un rôle qui n'est pas au premier niveau, une charge sans rôle, qui n'est pas du JSON
 * ou qui n'est pas un objet) ne dit rien de lui-même : il reste un secret. Un fichier peut porter des centaines de milliers de jetons : le
 * décodage ne lève jamais (Buffer ignore ce qui n'est pas de la base64 URL), et seul un texte qui a la forme d'un objet sans en être un
 * coûte une exception de `JSON.parse`, une par jeton au plus, donc linéaire dans la taille du fichier.
 */
function chargeDeRoleAnonyme(jeton) {
  // Les trois segments n'ont pas de point : le deuxième est entre les deux points du jeton.
  const texte = Buffer.from(jeton.slice(jeton.indexOf('.') + 1, jeton.lastIndexOf('.')), 'base64url').toString('utf8');
  // Un objet JSON commence par `{` et finit par `}` : ce qui n'a pas cette forme ne dit aucun rôle, sans payer l'exception de `JSON.parse` (mesurée : presque trois secondes pour seize Mio de charges qui n'en sont pas). Ce n'est que la condition nécessaire : c'est `texte`, non sa version rognée, que `JSON.parse` lit.
  const nu = texte.trim();
  if (nu[0] !== '{' || nu[nu.length - 1] !== '}') return null;
  let charge;
  // Ce qui n'est pas du JSON est un jeton qui n'a rien dit : un secret. Toute autre erreur est celle de l'outil, et se dit.
  try { charge = JSON.parse(texte); } catch (e) { if (e instanceof SyntaxError) return null; throw e; }
  return charge?.role === 'anon' ? charge : null;
}

/**
 * L'émetteur (`iss`) d'un jeton de rôle anonyme : un nom de projet ou une adresse, qui ne porte aucun secret et se dit en clair, dans la preuve (une
 * donnée : le JSON le porte) comme dans le texte du constat, que la page HTML et le Markdown rendent. C'est un texte que le widget choisit : il est
 * borné (cent caractères, puis `…`), comme le nom d'une affectation, et rendu en Unicode bien formé (une paire de substitution coupée en deux, ou
 * écrite seule par un échappement `\ud83d`, devient U+FFFD). Le texte du constat le cite par `citer` (voir `src/moteur/texte-du-widget.js`) : aucune
 * sortie ne le lit comme du balisage, du Markdown ou une suite d'échappement du terminal.
 */
const LONGUEUR_D_EMETTEUR = 100;
const emetteurDit = (iss) => (iss.length > LONGUEUR_D_EMETTEUR ? `${iss.slice(0, LONGUEUR_D_EMETTEUR)}…` : iss).toWellFormed();

function lireJwt(jeton) {
  const charge = chargeDeRoleAnonyme(jeton);
  if (!charge) return null;
  const emetteur = typeof charge.iss === 'string' && charge.iss !== '' ? emetteurDit(charge.iss) : null;
  return {
    publique: true,
    libelle: 'jeton JWT de rôle anonyme',
    constat: `Un jeton JWT dont la charge utile dit « role: anon » est présent. C'est la clé que des fournisseurs (Supabase) publient pour être embarquée dans une page : ce n'est pas un secret, et elle donne les droits du rôle anonyme de son projet.${emetteur === null ? '' : ` Son émetteur (champ iss) : ${citer(emetteur)}.`}`,
    impact: "Quiconque ouvre le widget lit la clé et peut l'employer depuis un autre site, avec les droits du rôle anonyme : sa seule protection est ce que le fournisseur accorde à ce rôle (politiques d'accès par ligne, API exposées, quotas), jamais son secret.",
    remediation: "Vérifier chez le fournisseur que le rôle anonyme ne peut lire ou écrire que ce que tout visiteur du widget peut lire ou écrire (par exemple, les politiques d'accès par ligne activées sur chaque table), et que son quota est plafonné.",
    // Le rôle est ce qui décide, l'émetteur dit de quel projet vient la clé : tous deux en clair, le jeton seul reste masqué.
    preuve: { role: 'anon', ...(emetteur === null ? {} : { emetteur }) },
  };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Le nom : évoque-t-il un secret ?                                                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Un nom se juge sur ses quatre-vingts derniers caractères (son dernier mot décide), une valeur lue dans un fichier de configuration sur ses 4 096 premiers : le travail et la mémoire d'une trouvaille sont bornés, quelle que soit sa taille. */
const LONGUEUR_DE_NOM = 80;
const LONGUEUR_DE_VALEUR = 4096;

const estMajuscule = (c) => c >= 65 && c <= 90;
const estMinuscule = (c) => c >= 97 && c <= 122;
const estChiffre = (c) => c >= 48 && c <= 57;

/**
 * Les morceaux d'un texte, coupés à tout caractère qui n'est ni une lettre ASCII ni un chiffre et à chaque changement de casse :
 * `clientSecret`, `CLIENT_SECRET`, `client-secret` donnent `client`, `secret` (à la casse près), `XMLHttpRequest` donne `XML`,
 * `Http`, `Request`. `chiffres` coupe aussi entre une minuscule et un chiffre (`token2`). Un seul parcours : des expressions
 * régulières qui coupent aux majuscules relisent chaque suite de majuscules à chaque départ, quadratiques sur une suite de
 * 4 096 lettres ou sur un identifiant de 16 Mio (un quadratique sur un dépôt hostile est un déni de service).
 */
function morceauxDe(texte, chiffres) {
  const morceaux = [];
  let debut = -1;
  for (let i = 0; i <= texte.length; i++) {
    const c = texte.charCodeAt(i); // NaN après le dernier caractère : ni lettre ni chiffre, le dernier morceau se ferme
    const lettreOuChiffre = estMajuscule(c) || estMinuscule(c) || estChiffre(c);
    if (!lettreOuChiffre) {
      if (debut !== -1) morceaux.push(texte.slice(debut, i));
      debut = -1;
      continue;
    }
    if (debut !== -1) {
      // `avant` est une lettre ou un chiffre (le morceau en cours n'a pas d'autre caractère) : une majuscule coupe après une minuscule ou un chiffre, et après une majuscule quand elle commence un mot (`HTMLToken`).
      const avant = texte.charCodeAt(i - 1);
      const coupe = estMajuscule(c)
        ? !estMajuscule(avant) || estMinuscule(texte.charCodeAt(i + 1))
        : chiffres && estChiffre(c) && estMinuscule(avant);
      if (coupe) { morceaux.push(texte.slice(debut, i)); debut = i; }
    } else debut = i;
  }
  return morceaux;
}

/** Les mots d'un nom : `clientSecret`, `CLIENT_SECRET`, `client-secret`, `client.secret` donnent `client`, `secret`. */
export function motsDuNom(nom) {
  return morceauxDe(String(nom ?? ''), true).map((m) => m.toLowerCase());
}

const MOTS_DE_SECRET = new Set(['secret', 'token', 'password', 'passwd', 'passphrase', 'motdepasse', 'apikey', 'secretkey', 'privatekey', 'accesskey', 'authkey', 'masterkey', 'signingkey', 'encryptionkey']);
/** Ce qui qualifie `key` : `key` seul est partout (`sortKey`, `keyCode`), `apiKey` ou `privateKey` est un secret. */
const QUALIFIE_KEY = new Set(['api', 'secret', 'private', 'access', 'auth', 'master', 'signing', 'encryption']);

/**
 * Un nom évoque un secret quand son DERNIER mot (hors chiffres) en est un : `apiKey`, `DB_PASSWORD`, `accessToken`,
 * `_authToken`, `mot_de_passe`. Le dernier mot, parce que `tokenUrl`, `passwordLabel` ou `secretName` disent ce que la
 * valeur décrit, non ce qu'elle est.
 */
export function nomEvoqueUnSecret(nom) {
  const mots = motsDuNom(String(nom ?? '').slice(-LONGUEUR_DE_NOM)).filter((m) => !/^[0-9]+$/.test(m));
  const dernier = mots.at(-1);
  if (MOTS_DE_SECRET.has(dernier)) return true;
  if (dernier === 'key') return QUALIFIE_KEY.has(mots.at(-2));
  if (dernier === 'passe') return mots.at(-2) === 'de' && mots.at(-3) === 'mot';
  return false;
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* La valeur : quelle allure a-t-elle ?                                                                               */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Ce qu'on lit d'une valeur pour la juger : un secret tient en quelques centaines de caractères, le reste est de la donnée. */
const APERCU = 4096;
const LONGUEUR_GENEREE = 20;
const CLASSES_GENEREES = 3;
const ENTROPIE_GENEREE = 4;
const LONGUEUR_MINIMALE = 8;

/** Le nombre de classes de caractères d'une valeur : minuscules, majuscules, chiffres, autres. */
export function classesDe(valeur) {
  return [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(valeur)).length;
}

/** L'entropie de Shannon d'une valeur, en bits par caractère. */
export function entropieDe(valeur) {
  const comptes = new Map();
  for (const c of valeur) comptes.set(c, (comptes.get(c) ?? 0) + 1);
  const n = [...comptes.values()].reduce((s, k) => s + k, 0);
  let h = 0;
  for (const k of comptes.values()) h -= (k / n) * Math.log2(k / n);
  return h;
}

const HEXADECIMAL = /^[0-9a-f]{32,}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Les mots d'une valeur, si elle n'est faite que de mots (lettres) joints par `_`, `-`, un point, un blanc ou la casse, avec
 * au plus un nombre de quatre chiffres au bout : `SECRET_DO_NOT_PASS_THIS`, `my-access-token`, `ma-cle-2024`. Une suite de
 * lettres coupées à chaque changement de casse (`xKjQpLmNoPq…`) n'en est pas : ses morceaux sont trop courts pour être des
 * mots, et des groupes sans voyelle n'en sont pas non plus.
 */
export function motsDeLaValeur(valeur) {
  const morceaux = morceauxDe(valeur, false);
  if (morceaux.length < 2) return null;
  const mots = morceaux.filter((m) => /^[A-Za-z]+$/.test(m));
  const nombres = morceaux.filter((m) => /^[0-9]{1,4}$/.test(m));
  if (mots.length + nombres.length !== morceaux.length || nombres.length > 1) return null;
  if (mots.join('').length / mots.length < 3) return null;
  // Un mot de trois lettres ou plus a une voyelle : des groupes de lettres tirées au hasard (`KJQPL-XWZRT-…`, la forme d'une clé de licence) n'en ont pas tous.
  if (mots.some((m) => m.length >= 3 && !/[aeiouy]/i.test(m))) return null;
  return mots;
}

/** Ce qui sépare les morceaux d'une valeur composée (`00000000-0000-…`, `xoxb-…-…`, `mon_mot_de_passe`). */
const SEPARATEURS = /[-_.\s]+/;

/**
 * Une valeur qui se voit fausse : un seul caractère répété, y compris par morceaux que des séparateurs coupent (`0000-0000-0000`, l'UUID nul,
 * `xxxx-0000`), ou une suite (`abcdef…`, `123456…`, un UUID qui compte).
 */
function suiteManifeste(valeur) {
  const morceaux = valeur.split(SEPARATEURS).filter((m) => m !== '');
  if (morceaux.every((m) => /^(.)\1+$/.test(m))) return true;
  // Les pas se comptent sans les séparateurs : l'UUID `12345678-1234-1234-1234-123456789012` est une suite comme `12345678123412341234123456789012`.
  const noyau = morceaux.join('');
  let pas = 0;
  for (let i = 1; i < noyau.length; i++) if (Math.abs(noyau.charCodeAt(i) - noyau.charCodeAt(i - 1)) === 1) pas++;
  return pas / (noyau.length - 1) >= 0.8;
}

const ADRESSE = /^[a-z][a-z0-9+.-]*:\/\//i;
const CHEMIN = /^(?:\.{0,2}|~)\/[\w.@~-]+(?:\/[\w.@~-]+)*\/?$/;
const IDENTIFIANT_POINTE = /^[a-z]+(\.[a-z]+)+$/i;

/**
 * L'allure d'une valeur générée : au moins 20 caractères sans blanc, qui ne sont ni une adresse, ni un chemin, ni une
 * suite manifeste, ni des mots joints, et qui ont au moins trois classes de caractères ou au moins 4 bits d'entropie par
 * caractère. Une chaîne hexadécimale de 32 caractères ou plus, ou un UUID, compte comme générée : son alphabet de 16
 * signes plafonne l'entropie à 4 bits.
 */
export function estGeneree(valeur) {
  // Avant l'hexadécimal : trente-deux `0`, trente-deux `f` ou l'UUID nul ont l'alphabet d'une valeur générée, non son allure.
  if (suiteManifeste(valeur)) return false;
  if (HEXADECIMAL.test(valeur) || UUID.test(valeur)) return true;
  if (valeur.length < LONGUEUR_GENEREE || /\s/.test(valeur)) return false;
  if (ADRESSE.test(valeur) || CHEMIN.test(valeur) || motsDeLaValeur(valeur)) return false;
  return classesDe(valeur) >= CLASSES_GENEREES || entropieDe(valeur) >= ENTROPIE_GENEREE;
}

/**
 * Les mots qu'on écrit à la place d'une clé (`your-bot-token`, `YOUR_API_KEY_HERE`, `replace-with-your-key`), en minuscules et en lettres ASCII, de quatre lettres
 * au moins. C'est ce qui sépare des mots joints d'une clé tirée au hasard en lettres seules : la casse la coupe en morceaux qui ont la forme de mots (une clé AWS
 * dont le premier signe est un chiffre et les quinze autres des lettres, cas fréquent ; `motsDeLaValeur` ne juge que la forme). Un mot y est entier, non un
 * morceau d'un autre : `yourx` n'en est pas un. Les mots de trois lettres n'y sont pas (`key`, `api`, `bot`, `foo`) : un morceau de trois lettres d'une clé tirée au
 * hasard en est un trop souvent. La liste est courte et ouverte : des mots joints qui n'en contiennent aucun ne sont pas un leurre, et la valeur qui les porte reste
 * signalée (un faux constat, que le lecteur écarte d'un coup d'œil, plutôt qu'une clé qui passe).
 */
const LEURRES_EN = 'your yours this here insert enter paste fill replace change example sample test demo dummy fake mock stub placeholder lorem redacted hidden removed todo fixme none null empty unset undefined blank';
const LEURRES_DU_SECRET = 'token secret password passwd pass private client access';
const LEURRES_FR = 'votre jeton passe remplacer remplacez exemple essai bidon';
const LEURRES_AUTRES = 'dein deine hier geheim passwort clave aqui secreto jouw sleutel wachtwoord';
export const MOTS_DE_LEURRE = new Set(`${LEURRES_EN} ${LEURRES_DU_SECRET} ${LEURRES_FR} ${LEURRES_AUTRES}`.split(' '));

/**
 * La partie qu'un fournisseur tire au hasard derrière le préfixe de sa clé, quand elle se voit fausse : un seul caractère répété, une suite, ou des mots
 * joints dont l'un est un mot de remplacement (`your-bot-token`). Une clé tirée au hasard n'a jamais les deux premières formes ni, avec un mot de
 * remplacement en plus, la troisième (aucune sur les millions de tirages mesurés, par alphabet et par longueur) : ce test retire ce que personne n'a
 * pu émettre, avant le format comme avant l'allure générée.
 */
export function estCorpsDeLeurre(corps) {
  if (corps.length < LONGUEUR_MINIMALE) return false;
  if (suiteManifeste(corps)) return true;
  return motsDeLaValeur(corps)?.some((mot) => MOTS_DE_LEURRE.has(mot.toLowerCase())) ?? false;
}

/**
 * Un mot de langue écrit comme un libellé : une capitale initiale (`Passwort`, `Contraseña`, `Wachtwoord`) ou un sigle (`API-Schlüssel`), puis des
 * lettres, ou une écriture sans capitales (`パスワード`) ; ni chiffre ni symbole. Le libellé d'un champ d'un fichier de traduction porte le
 * nom du secret qu'il désigne, dans la langue du fichier : ce n'est pas un mot de passe choisi. Un mot de passe faible écrit ainsi (`Sunshine`)
 * n'est plus signalé ; un mot de passe d'un seul mot en minuscules, ou qui a un chiffre ou un symbole, l'est toujours.
 */
const LIBELLE = /^(?:\p{Lu}(?:\p{Ll}|\p{M})+|\p{Lu}{2,5}|(?:\p{Lo}|\p{Lm}|\p{M})+)(?:-(?:\p{L}|\p{M})+)*$/u;
export const estLibelle = (valeur) => LIBELLE.test(valeur);

/** Les clés d'exemple de la documentation d'AWS (la clé d'accès finit par `EXAMPLE`, la clé secrète par `EXAMPLEKEY`) : publiées, elles n'ouvrent rien. */
const EXEMPLE_AWS = /EXAMPLE(?:KEY)?$/;

/** Ce qu'on met à la place d'un secret : vide, `YOUR_…`, `xxxx`, `<…>`, `${…}`, `changeme`, `example`… (les préfixes de l'ancienne liste). */
const REMPLACEMENT = /^(x{4,}|\*{3,}|\.{3,}|<[^>]+>|\$\{|\$[A-Za-z_]|\{\{|process\.env|votre|your|example|placeholder|change[_-]?me|replace[_-]?me|todo|tbd|none|null|undefined|empty|test|demo|lorem)/i;
/**
 * Ce qu'un développeur écrit pour dire qu'une valeur est fausse : `stub-token`, `fake_key`, `dummyPassword`, `mock123`. Le mot
 * ouvre la valeur et s'arrête là (séparateur, chiffre, majuscule du mot suivant, fin) : `mockingbird` n'en est pas un. Il ne
 * vaut qu'après l'allure générée : une valeur tirée au hasard derrière `fake_` reste une valeur tirée au hasard.
 */
const MOT_DE_REMPLACEMENT = /^(?:stub|dummy|fake|mock|sample|fixture|foobar|foo|bar|baz)(?![a-z])/;
const minusculesSeparees = (valeur) => valeur.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
const normaliser = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
/**
 * La valeur ne dit que ce que dit son nom (`token = 'TOKEN'`, `apiKey = 'api_key'`). Un nom de plus de `APERCU` caractères n'est pas
 * comparé : la valeur, jugée sur ses `APERCU` premiers caractères, ne peut pas le reprendre, et normaliser un identifiant de plusieurs
 * Mio coûte trois copies de la chaîne (le temps et la mémoire d'un ramasse-miettes qui n'a rien à ramasser).
 */
const reprendLeNom = (valeur, nom) => nom.length <= APERCU && normaliser(valeur) === normaliser(nom);

/**
 * Ce que la valeur d'un nom qui évoque un secret dit d'elle : `{ verdict, pourquoi, classes, entropie }`.
 * `verdict` : `generee` (critique, bloquant), `a_verifier` (majeur), `aucun` (rien, `pourquoi` dit la raison).
 * L'ordre est celui de la décision : ce qui se voit faux d'abord (derrière un préfixe de clé : `sk-xxxx…`, `AKIAXXXX…`, `xoxb-your-bot-token`),
 * puis l'allure générée, pour qu'un préfixe de remplacement (`test_…`) n'absolve pas une valeur tirée au hasard ; puis le remplacement ;
 * puis le reste. `fichierDExemple` : dans un fichier d'exemple, ce reste ne dit rien (un mot seul y est un exemple).
 */
export function jugerValeur(nom, valeur, { fichierDExemple = false } = {}) {
  const v = valeur.slice(0, APERCU);
  if (v === '') return { verdict: 'aucun', pourquoi: 'vide' };
  if (EXEMPLE_AWS.test(v)) return { verdict: 'aucun', pourquoi: 'exemple' };
  const corps = v.replace(PREFIXE_DE_CLE, '');
  if (corps !== v && estCorpsDeLeurre(corps)) return { verdict: 'aucun', pourquoi: 'leurre' };
  if (estGeneree(v)) return { verdict: 'generee', pourquoi: 'generee', classes: classesDe(v), entropie: Number(entropieDe(v).toFixed(2)) };
  if (REMPLACEMENT.test(v) || MOT_DE_REMPLACEMENT.test(minusculesSeparees(v))) return { verdict: 'aucun', pourquoi: 'remplacement' };
  if (reprendLeNom(v, nom)) return { verdict: 'aucun', pourquoi: 'nom' };
  if (suiteManifeste(v) && v.length >= LONGUEUR_MINIMALE) return { verdict: 'aucun', pourquoi: 'suite' };
  if (ADRESSE.test(v) || CHEMIN.test(v) || IDENTIFIANT_POINTE.test(v)) return { verdict: 'aucun', pourquoi: 'adresse' };
  if ((motsDeLaValeur(v)?.length ?? 0) >= 3) return { verdict: 'aucun', pourquoi: 'phrase' };
  if (/\s/.test(v)) return { verdict: 'aucun', pourquoi: 'blancs' };
  if (v.length < LONGUEUR_MINIMALE) return { verdict: 'aucun', pourquoi: 'court' };
  if (estLibelle(v)) return { verdict: 'aucun', pourquoi: 'libelle' };
  if (fichierDExemple) return { verdict: 'aucun', pourquoi: 'fichier-exemple' };
  return { verdict: 'a_verifier', pourquoi: 'a_verifier', classes: classesDe(v), entropie: Number(entropieDe(v).toFixed(2)) };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Les constats                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

/**
 * Ce qu'on montre d'une valeur : assez pour la reconnaître dans le fichier, pas pour l'employer. Quatre caractères de chaque
 * côté à partir de vingt caractères, deux de treize à dix-neuf, aucun en dessous : un mot de passe de quatorze caractères dont
 * on en montre dix est montré.
 */
export function masquer(valeur) {
  const t = String(valeur);
  const visibles = t.length >= 20 ? 4 : t.length >= 13 ? 2 : 0;
  return visibles ? `${t.slice(0, visibles)}…${t.slice(-visibles)} (${t.length} caractères)` : `*** (${t.length} caractères)`;
}

/** Où finit le corps d'une clé privée que son en-tête annonce : à la fin de son pied (`-----END … -----`), ou du texte quand il n'y en a pas. */
function finDUneClePrivee(texte, depuis) {
  const pied = texte.indexOf('-----END', depuis);
  if (pied === -1) return texte.length;
  const fermeture = texte.indexOf('-----', pied + '-----END'.length);
  return fermeture === -1 ? texte.length : fermeture + '-----'.length;
}

/**
 * Le texte d'un constat sans aucun secret en entier. Chaque constat, de toute règle, le traverse à sa création (`constat()`) : un rapport
 * n'est pas un deuxième endroit où un secret fuit (il est publié, et lu par qui n'a jamais eu le dépôt).
 *  - Toute valeur au format d'un fournisseur, dans tout texte, devient `masquer(valeur)` (`ghp_…aB9z (40 caractères)`) ; une clé privée perd son corps ;
 *    une clé publique par conception reste telle quelle : ce n'est pas un secret.
 *  - Dans du code (`code` : l'extrait et la preuve d'un constat, non sa prose), la valeur d'un « nom = valeur » que la règle C-SECRET-01 signalerait (allure
 *    générée ou « à vérifier ») devient `masquer(valeur)` aussi. Une valeur déjà masquée (qui porte `…`) n'est pas masquée une seconde fois.
 * Le texte qui ne dit aucun secret est rendu tel quel, sans copie.
 */
export function masquerLesSecrets(texte, { code = true } = {}) {
  if (typeof texte !== 'string' || texte.length < LONGUEUR_MINIMALE) return texte;
  const intervalles = [];
  for (const { format, valeur, index, lu } of formatsDans(texte)) {
    if (format.publique || lu?.publique) continue;
    if (format.id === 'pem') intervalles.push([index, finDUneClePrivee(texte, index + valeur.length), format.extrait(valeur)]);
    else intervalles.push([index, index + valeur.length, masquer(valeur)]);
  }
  if (code && /[:=]/.test(texte) && MOTIF_DE_SECRET.test(texte)) {
    for (const { nom, valeur, debutDeValeur } of affectationsDeConfiguration(texte)) {
      if (valeur.includes('…') || formatsDans(valeur).length || jugerValeur(nom, valeur).verdict === 'aucun') continue;
      intervalles.push([debutDeValeur, debutDeValeur + valeur.length, masquer(valeur)]);
    }
  }
  // `Authorization: 'Bearer <clé>'` : la clé d'un service dont le format n'est pas reconnu se masque comme le reste (même jugement que la règle, qui la signale).
  if (code && /bearer|token/i.test(texte)) {
    for (const m of texte.matchAll(PORTEUR_DANS_UN_TEXTE)) {
      const valeur = m[1];
      if (formatsDans(valeur).length || jugerValeur('authorization', valeur).verdict === 'aucun') continue;
      const debut = m.index + m[0].length - valeur.length;
      intervalles.push([debut, debut + valeur.length, masquer(valeur)]);
    }
  }
  if (!intervalles.length) return texte;
  intervalles.sort((a, b) => a[0] - b[0]);
  let sortie = '';
  let position = 0;
  for (const [debut, fin, rendu] of intervalles) {
    if (debut < position) continue; // déjà couvert par ce qui précède
    sortie += texte.slice(position, debut) + rendu;
    position = fin;
  }
  return sortie + texte.slice(position);
}

const IMPACT = "Un secret dans un dépôt public est compromis dès sa publication, et le reste après suppression du fichier : il demeure dans l'historique Git. Pour un widget, un secret est en outre livré au navigateur de chaque agent.";
const REMEDIATION = "Révoquer immédiatement le secret côté fournisseur, puis le retirer de l'historique. Un widget est du code exécuté côté client : il ne peut pas détenir de secret. Toute opération nécessitant un secret doit passer par un service tiers, hors du widget.";
const REFERENTIELS = ["ANSSI — Guide d'hygiène informatique", 'CWE-798', 'OWASP Top 10 A07:2021'];

function constatDeFormat(f, index, { format, valeur, lu }) {
  const base = { regle: 'C-SECRET-01', axe: 'C', fichier: f.chemin, ligne: numeroLigne(f.contenu, index), extrait: format.extrait ? format.extrait(valeur) : masquer(valeur), referentiels: ['CWE-798'] };
  if (format.publique || lu?.publique) {
    // `lu` : ce que la valeur dit d'elle-même (un JWT de rôle anonyme) a ses mots et ses mesures ; sinon ceux du fournisseur.
    const libelle = lu?.libelle ?? format.libelle;
    return constat({
      ...base, severite: 'info', confiance: 'certain',
      titre: `Clé publique par conception dans le code (${libelle})`,
      constat: lu?.constat ?? `Une valeur au format reconnu « ${libelle} » est présente. Son fournisseur la publie pour être embarquée dans une page : ce n'est pas un secret, et elle donne accès au quota et aux droits de son compte.`,
      impact: lu?.impact ?? "Quiconque ouvre le widget lit la clé et peut l'employer depuis un autre site : sa seule protection est la restriction que le fournisseur lui applique (domaines autorisés, API permises, plafond de facturation), jamais son secret.",
      remediation: lu?.remediation ?? "Vérifier chez le fournisseur que la clé est restreinte aux domaines du widget et aux seules API qu'il appelle, et que son quota est plafonné.",
      preuve: { forme: 'fournisseur', fournisseur: format.id, publique: true, longueur: valeur.length, ...lu?.preuve },
    });
  }
  return constat({
    ...base, severite: 'critique', bloquant: true, confiance: 'probable', referentiels: REFERENTIELS,
    titre: `Secret potentiel versionné dans le dépôt (${format.libelle})`,
    constat: `Une valeur au format reconnu « ${format.libelle} » est présente dans un fichier versionné.`,
    impact: IMPACT, remediation: REMEDIATION,
    preuve: { forme: 'fournisseur', fournisseur: format.id, publique: false, longueur: valeur.length },
  });
}

const POURQUOI = {
  generee: (j) => `${j.classes} classes de caractères, ${j.entropie} bits d'entropie par caractère : l'allure d'une valeur tirée au hasard, non d'un mot ou d'une phrase`,
};

function constatDeNomValeur(f, ligne, forme, nomLu, valeur, jugement) {
  const generee = jugement.verdict === 'generee';
  // Un identifiant de plusieurs Mio ne se recopie pas dans chaque texte du constat : on en garde la fin, où est le mot qui a décidé.
  const nom = nomLu.length > LONGUEUR_DE_NOM ? `…${nomLu.slice(-LONGUEUR_DE_NOM)}` : nomLu;
  // Le nom est un texte que le widget choisit (une clé d'objet peut porter des balises, des guillemets inversés, des retours à la ligne) : cité, il ne change rien d'un rapport ; honnête, il est dit tel quel.
  const nomDit = citerSiBesoin(nom);
  const base = {
    regle: 'C-SECRET-01', axe: 'C', fichier: f.chemin, ligne, extrait: `${nom} = ${masquer(valeur)}`,
    preuve: { forme, nom, longueur: valeur.length, classes: jugement.classes, entropie: jugement.entropie },
  };
  if (generee) {
    return constat({
      ...base, severite: 'critique', bloquant: true, confiance: 'probable', referentiels: REFERENTIELS,
      titre: `Secret potentiel versionné dans le dépôt (valeur d'allure générée dans « ${nomDit} »)`,
      constat: `« ${nomDit} » reçoit un littéral de ${valeur.length} caractères qui a l'allure d'une valeur générée (${POURQUOI.generee(jugement)}).`,
      impact: IMPACT, remediation: REMEDIATION,
    });
  }
  return constat({
    ...base, severite: 'majeur', confiance: 'a_verifier', referentiels: REFERENTIELS,
    titre: `Valeur en dur dans « ${nomDit} » : un secret ou un exemple ? (à vérifier)`,
    constat: `« ${nomDit} » reçoit un littéral de ${valeur.length} caractères qui n'a pas l'allure d'une valeur générée, ni d'un texte de remplacement (vide, YOUR_…, changeme…) : un mot de passe ou une clé choisis à la main le sont aussi.`,
    impact: "Si la valeur est réelle, c'est un secret versionné : il est lisible par quiconque voit le dépôt et par le navigateur de chaque agent. Si c'est un exemple, il invite à copier le même schéma avec une vraie valeur.",
    remediation: "Retirer la valeur du dépôt. Un widget est du code exécuté côté client : il ne peut pas détenir de secret. S'il s'agit d'un exemple, l'écrire comme tel (`YOUR_API_KEY`).",
  });
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Où chercher                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Un nom qui évoque un secret, où que ce soit dans un texte : le filtre qui évite de lire ce qui n'en parle pas. */
const MOTIF_DE_SECRET = /secret|token|passw(?:or)?d|passphrase|mot[_-]?de[_-]?passe|api[_-]?key|(?:private|access|auth|master|signing|encryption)[_-]?key|authorization/i;
const MOTIF_DE_SECRET_GLOBAL = new RegExp(MOTIF_DE_SECRET.source, 'gi');

const VERROUS = VERROU_A_TOUT_NIVEAU;
const EXTENSIONS_DE_CONFIGURATION = new Set(['.json', '.yml', '.yaml', '.ini', '.properties', '.toml', '.env']);

/** `.env`, `.env.local`, `.npmrc`, `.json`, `.yml`, `.yaml`, `.ini`, `.properties`, `.toml`. Jamais une carte de sources, jamais un README. */
export function estFichierDeConfiguration(f) {
  const nom = f.chemin.split('/').pop().toLowerCase();
  return EXTENSIONS_DE_CONFIGURATION.has(f.ext) || nom === '.env' || nom.startsWith('.env.') || nom === '.npmrc';
}

/**
 * Un fichier de configuration qui montre à quoi ressemble une configuration sans la porter : `.env.example`, `.env.sample`, `.env.template`,
 * `config.example.json`, `exemple.env`. Le mot (`example`, `sample`, `template`, `exemple`) est un mot entier du nom, séparé par un point, un
 * tiret ou un souligné. Un mot seul y est un exemple : seuls un format à corps aléatoire et l'allure générée y comptent (`jugerValeur`).
 * Seuls les fichiers lus ligne à ligne (`estFichierDeConfiguration`) sont jugés ainsi : le nom d'un fichier est le choix de son auteur, et un script
 * nommé `config.example.js` que la page charge est du code que le navigateur exécute, dont un mot de passe faible se dit comme ailleurs.
 */
const MOT_DE_FICHIER_D_EXEMPLE = /(?:^|[._-])(?:example|sample|template|exemple)(?:[._-]|$)/;
export const estFichierDExemple = (f) => MOT_DE_FICHIER_D_EXEMPLE.test(f.chemin.split('/').pop().toLowerCase());

const CARACTERES_DE_NOM = new Uint8Array(128);
for (const c of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-') CARACTERES_DE_NOM[c.charCodeAt(0)] = 1;
const estDeNom = (texte, i) => CARACTERES_DE_NOM[texte.charCodeAt(i)] === 1;
const estBlanc = (texte, i) => texte.charCodeAt(i) <= 32;

/** `abc,` `abc}}` `[abc]` : ce qui ferme la ligne ou l'objet qui porte la valeur n'en fait pas partie. À la main : `/[,;}\]]+$/` relit une suite de virgules à chaque départ. Avant le premier caractère, `texte[-1]` vaut `undefined`, que `includes` ne trouve pas : la boucle s'arrête. */
function sansPonctuationFinale(texte) {
  let fin = texte.length;
  while (',;}]'.includes(texte[fin - 1])) fin--;
  return texte.slice(0, fin);
}

/**
 * Les « nom = valeur » d'un fichier de configuration (`KEY=valeur`, `"clé": "valeur"`, `clé: valeur`, `clé = "valeur"`) :
 * `{ index, nom, valeur, debutDeValeur }` (`debutDeValeur` : la place de la valeur dans le texte, après son guillemet), rendus un à un (un fichier de plusieurs Mio peut en porter des millions, et la règle n'a pas à les
 * garder). Chaque occurrence d'un mot de secret est prise comme centre d'un nom, que l'on étend à la main
 * de quelques dizaines de caractères de chaque côté, puis on lit l'affectation qui le suit : le travail de chaque
 * occurrence est borné, donc le total est linéaire, quelle que soit la longueur de la ligne (un JSON minifié tient sur une
 * seule). Une expression régulière à nom libre ferait relire la suite entière à chaque départ.
 */
export function* affectationsDeConfiguration(texte) {
  let dernierFin = -1;
  for (const m of texte.matchAll(MOTIF_DE_SECRET_GLOBAL)) {
    if (m.index < dernierFin) continue;
    let debut = m.index;
    while (m.index - debut < LONGUEUR_DE_NOM && estDeNom(texte, debut - 1)) debut--;
    let fin = m.index + m[0].length;
    while (fin - m.index < LONGUEUR_DE_NOM && estDeNom(texte, fin)) fin++;
    dernierFin = fin;
    const nom = texte.slice(debut, fin);
    if (!nomEvoqueUnSecret(nom)) continue;
    let i = fin;
    if (texte[i] === '"' || texte[i] === "'") i++;
    while (texte[i] === ' ' || texte[i] === '\t') i++;
    if (texte[i] !== ':' && texte[i] !== '=') continue;
    i++;
    while (texte[i] === ' ' || texte[i] === '\t') i++;
    const guillemet = texte[i];
    let valeur;
    let debutDeValeur;
    if (guillemet === '"' || guillemet === "'" || guillemet === '`') {
      let j = i + 1;
      while (j - i <= LONGUEUR_DE_VALEUR && texte[j] !== guillemet && texte[j] !== '\n') j++;
      if (texte[j] !== guillemet) continue;
      valeur = texte.slice(i + 1, j);
      debutDeValeur = i + 1;
      dernierFin = j;
    } else {
      let j = i;
      while (j - i < LONGUEUR_DE_VALEUR && !estBlanc(texte, j)) j++;
      valeur = sansPonctuationFinale(texte.slice(i, j));
      debutDeValeur = i;
      dernierFin = j;
    }
    yield { index: m.index, nom, valeur, debutDeValeur };
  }
}

/**
 * Le nom qu'une clé de propriété, de champ ou de membre donne à ce qu'il reçoit : son identifiant (`apiKey`), ou son texte quand c'est une chaîne
 * (`'api-key'`). Une clé calculée par une variable ou un calcul (`[apiKey]`, `config[token]`) n'a pas de nom lisible : `null`.
 */
function nomDeCle(cle, calculee) {
  if (cle.type === 'Literal') return String(cle.value);
  return calculee ? null : cle.name;
}
/** Le nom de ce que reçoit une affectation : un identifiant (`token = …`) ou un membre (`config.token = …`, `config['api-key'] = …`). */
function nomDeMembre(noeud) {
  if (noeud.type === 'Identifier') return noeud.name;
  return noeud.type === 'MemberExpression' ? nomDeCle(noeud.property, noeud.computed) : null;
}

/**
 * Un en-tête qui porte une clé : `Authorization: 'Bearer <clé>'` (le schéma `Bearer` ou `Token`, puis la clé, d'au moins huit caractères sans blanc). Les mesures sont
 * bornées : un blanc à la fois jusqu'à huit, une clé jusqu'à `APERCU`, de sorte que la lecture d'un texte de plusieurs Mio reste linéaire.
 */
const PORTEUR = /^(?:Bearer|Token)[ \t]{1,8}(\S{8,4096})$/i;
/** Le même porteur, cherché dans un texte (un extrait de code) : la clé suit `Bearer` ou `Token`, de vingt caractères au moins, sans blanc ni guillemet. */
const PORTEUR_DANS_UN_TEXTE = /\b(?:Bearer|Token)[ \t]{1,8}([A-Za-z0-9._~+/=-]{20,512})/gi;
const estEnTeteDAutorisation = (nom) => typeof nom === 'string' && nom.length <= 32 && /^(?:proxy-)?authorization$/i.test(nom);

/**
 * Chaque affectation d'un littéral à un nom : déclaration (`const apiKey = '…'`), propriété (`{ apiKey: '…' }`, clé
 * identifiant ou chaîne), affectation (`config.token = '…'`), valeur par défaut (`(token = '…') =>`), champ de classe. Ce
 * qui est dans une chaîne (le message d'erreur qui cite `token: 'ma-cle'`) n'est pas une affectation : il n'est pas dans
 * l'arbre.
 */
function affectationsDeCode(ast, walk) {
  const trouvees = [];
  // `nom` est `undefined` ou `null` quand l'arbre ne donne pas de nom lisible (un motif de déstructuration, une clé calculée) : `nomEvoqueUnSecret` dit non.
  const voir = (noeud, nom, valeur) => {
    // Le nom d'un en-tête d'autorisation n'évoque pas un secret : sa valeur, une fois le schéma (`Bearer`) ôté, en est un (la clé d'un service d'IA sans format reconnaissable).
    const enTete = estEnTeteDAutorisation(nom);
    if (!enTete && !nomEvoqueUnSecret(nom)) return;
    let texte = chaineLitterale(valeur);
    if (texte === null) return;
    if (enTete) {
      const porte = PORTEUR.exec(texte);
      if (!porte) return;
      texte = porte[1];
    }
    trouvees.push({ noeud, nom, valeur: texte });
  };
  walk.simple(ast, {
    VariableDeclarator(n) { voir(n, n.id.name, n.init); },
    Property(n) { voir(n, nomDeCle(n.key, n.computed), n.value); },
    AssignmentExpression(n) { if (n.operator === '=') voir(n, nomDeMembre(n.left), n.right); },
    AssignmentPattern(n) { voir(n, n.left.name, n.right); },
    PropertyDefinition(n) { voir(n, nomDeCle(n.key, n.computed), n.value); },
  });
  return trouvees;
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* La règle                                                                                                           */
/* ------------------------------------------------------------------------------------------------------------------ */

export function analyserSecrets(ctx) {
  const parChemin = new Map(ctx.fichiers.map((f) => [f.chemin, f]));
  const trouvailles = new Map();
  // `decalage` : la place de la trouvaille dans le fichier, pour que deux constats d'une même ligne sortent dans l'ordre du fichier.
  const noter = (f, ligne, decalage, c) => {
    if (!trouvailles.has(f)) trouvailles.set(f, []);
    trouvailles.get(f).push({ ligne, decalage, c });
  };
  const aLire = [];

  for (const f of ctx.fichiers) {
    if (f.binaire || !f.contenu || VERROUS.test(f.chemin)) continue;

    // 1. Les formats de fournisseur, dans tout texte.
    for (const trouve of formatsDans(f.contenu)) {
      // Un fichier synthétique (`litteralImbrique`) qui reproduit TEXTUELLEMENT un secret déjà visible dans son fichier
      // d'origine (un littéral direct, non obfusqué) ne le compte pas une deuxième fois.
      if (f.litteralImbrique && f.origineReelle && parChemin.get(f.origineReelle.chemin)?.contenu?.includes(trouve.valeur)) continue;
      noter(f, numeroLigne(f.contenu, trouve.index), trouve.index, constatDeFormat(f, trouve.index, trouve));
    }

    // 2. « nom = valeur » : en configuration, ligne à ligne ; en JS, par l'arbre (plus bas).
    if (estFichierDeConfiguration(f)) {
      const fichierDExemple = estFichierDExemple(f);
      for (const { index, nom, valeur } of affectationsDeConfiguration(f.contenu)) {
        const jugement = jugerValeur(nom, valeur, { fichierDExemple });
        if (jugement.verdict === 'aucun' || formatsDans(valeur).length) continue; // rien à dire, ou dit par le format
        const ligne = numeroLigne(f.contenu, index);
        noter(f, ligne, index, constatDeNomValeur(f, ligne, 'configuration', nom, valeur, jugement));
      }
    }
    if (MOTIF_DE_SECRET.test(f.contenu)) aLire.push(f);
  }

  // Seuls les fichiers qui parlent d'un secret (un mot de secret dans le texte) sont lus par l'arbre : c'est le même résultat,
  // sans relire les autres. Les lectures refusées se disent là où les autres règles les disent (`releverDans`).
  pourChaqueUniteJs({ fichiers: aLire }, { releverDans: ctx }, ({ ast, walk, ligneDe, fichier, unite }) => {
    // Un script se juge comme un autre, quel que soit son nom : la page le charge et le navigateur l'exécute (voir `estFichierDExemple`).
    for (const { noeud, nom, valeur } of affectationsDeCode(ast, walk)) {
      const jugement = jugerValeur(nom, valeur);
      if (jugement.verdict === 'aucun' || formatsDans(valeur).length) continue; // rien à dire, ou dit par le format
      const ligne = ligneDe(noeud);
      // Dans un script de page, `debut` est celui de la balise : le décalage est approché (la longueur de la balise ouvrante près), il suffit à ranger deux trouvailles d'une même ligne.
      const decalage = unite.inline ? unite.debut + noeud.start : noeud.start;
      noter(fichier, ligne, decalage, constatDeNomValeur(fichier, ligne, 'code', nom, valeur, jugement));
    }
  });

  const constats = [];
  for (const f of ctx.fichiers) {
    const liste = trouvailles.get(f);
    if (!liste) continue;
    liste.sort((a, b) => a.ligne - b.ligne || a.decalage - b.decalage);
    for (const { c } of liste) constats.push(c);
  }
  return constats;
}
