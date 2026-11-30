/**
 * Les paquets que disent `yarn.lock` (classique et Berry), `pnpm-lock.yaml` et `bun.lock` : `{ nom, version, resolved, integrity, ligne }`, comme les règles E-VERROU
 * et OSV les lisent dans `package-lock.json`. Un texte que l'on lit ligne à ligne, sans exécuter ni interpréter autre chose que ce qu'il écrit.
 *
 * Une entrée dont le nom ou la version ne désignent pas sans doute un paquet (un alias `npm:autre@1`, un dossier local, un espace de travail) n'est pas rendue : mieux
 * vaut un paquet de moins qu'un nom ou une version faux. `resolved` n'est dit que pour une adresse que le fichier écrit (le registre par défaut n'a pas d'adresse
 * dans les formats de Yarn Berry, de pnpm et de Bun : l'absence ne dit rien). `bun.lockb`, binaire, n'est pas lu.
 */

const MAX_PAQUETS = 200_000;
const MAX_LIGNES = 2_000_000;

export const FORMATS_DE_VERROU = [
  { format: 'yarn', nom: 'yarn.lock' },
  { format: 'pnpm', nom: 'pnpm-lock.yaml' },
  { format: 'bun', nom: 'bun.lock' },
];

const sansGuillemets = (s) => s.trim().replace(/^(["'])(.*)\1$/, '$2');

/** `@scope/nom@^1.0.0` donne `@scope/nom` : le nom finit au premier `@` qui n'est pas le premier caractère. */
function nomDeLaCle(cle) {
  const i = cle.indexOf('@', 1);
  return i > 0 ? cle.slice(0, i) : null;
}

/** Les blocs `clé:` à la marge, avec leurs lignes indentées : `[{ cle, ligne, corps: [[numéro, texte], …] }]`. */
function blocsALaMarge(lignes) {
  const blocs = [];
  let courant = null;
  for (let i = 0; i < lignes.length && i < MAX_LIGNES; i++) {
    const l = lignes[i];
    if (!l.trim() || l.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(l)) {
      courant = l.endsWith(':') ? { cle: l.slice(0, -1), ligne: i + 1, corps: [] } : null;
      if (courant) blocs.push(courant);
    } else if (courant) courant.corps.push([i + 1, l.trim(), l.length - l.trimStart().length]);
  }
  return blocs;
}

/** La valeur du champ `nom` du bloc, lu à l'indentation de sa première ligne : une dépendance qui se nomme `integrity` n'est pas le champ. */
const champ = (corps, nom) => {
  const marge = corps[0]?.[2];
  for (const [, t, indent] of corps) {
    if (indent === marge && (t.startsWith(`${nom} `) || t.startsWith(`${nom}:`))) return sansGuillemets(t.slice(nom.length + 1));
  }
  return undefined;
};

/** `yarn.lock` : le format classique (`version "1.0.0"`, `resolved "…"`, `integrity …`) et celui de Berry (`version: 1.0.0`, `resolution: "nom@npm:1.0.0"`, `checksum: …`). */
function yarn(texte) {
  const lignes = texte.split('\n');
  const berry = lignes.some((l) => l.startsWith('__metadata:'));
  const paquets = [];
  for (const { cle, ligne, corps } of blocsALaMarge(lignes)) {
    if (paquets.length >= MAX_PAQUETS) break;
    const premiere = sansGuillemets(cle.split(',')[0]);
    const nom = nomDeLaCle(premiere);
    const version = champ(corps, 'version');
    if (cle === '__metadata' || !nom || !version) continue;
    const specification = premiere.slice(nom.length + 1);
    if (berry) {
      const resolution = champ(corps, 'resolution') ?? '';
      const apres = resolution.startsWith(`${nom}@`) ? resolution.slice(nom.length + 1) : null;   // un alias (`a@npm:b@1`) se résout sous le nom de l'autre
      if (!apres || /^(?:workspace|patch|link|portal|file|exec):/.test(apres) || (apres.startsWith('npm:') && apres.includes('@', 4))) continue;
      paquets.push({ nom, version, resolved: apres.startsWith('npm:') ? undefined : apres, integrity: champ(corps, 'checksum'), ligne });
    } else {
      if (specification.startsWith('npm:') && specification.includes('@', 4)) continue;           // un alias : le nom écrit n'est pas celui du paquet
      paquets.push({ nom, version, resolved: champ(corps, 'resolved'), integrity: champ(corps, 'integrity'), ligne });
    }
  }
  return paquets;
}

/** `pnpm-lock.yaml` : la section `packages:` (clés `/nom@1.0.0`, `nom@1.0.0` ou, avant la version 6, `/nom/1.0.0`), `resolution: {integrity, tarball | repo, commit}`. */
function pnpm(texte) {
  const lignes = texte.split('\n');
  const debut = lignes.findIndex((l) => /^packages:\s*$/.test(l));
  if (debut < 0) return [];
  const paquets = [];
  let courant = null;
  const clore = () => {
    if (!courant || paquets.length >= MAX_PAQUETS) return;
    const cle = sansGuillemets(courant.cle).replace(/^\//, '').replace(/\(.*$/, '');
    let nom; let version;
    const m = /^(@?[^@/\s]+(?:\/[^@/\s]+)?)@(\S+)$/.exec(cle);
    if (m) [, nom, version] = m;
    else { const v5 = /^(@[^/\s]+\/[^/\s]+|[^/\s]+)\/([^/\s_]+)/.exec(cle); if (v5) [, nom, version] = v5; }
    const resolution = (champ(courant.corps, 'resolution') ?? '').replace(/^\{|\}$/g, '');
    const valeur = (k) => { const r = new RegExp(`(?:^|,\\s*)${k}:\\s*([^,}]+)`).exec(resolution); return r ? sansGuillemets(r[1]) : undefined; };
    if (!nom || !version || valeur('directory')) return;
    const git = valeur('repo');
    paquets.push({ nom, version, resolved: valeur('tarball') ?? git, integrity: valeur('integrity'), ligne: courant.ligne });
  };
  for (let i = debut + 1; i < lignes.length && i < MAX_LIGNES; i++) {
    const l = lignes[i];
    if (!l.trim() || l.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(l)) break;                                   // la section suivante
    const cle = /^ {2}(\S.*):\s*$/.exec(l);
    if (cle) { clore(); courant = { cle: cle[1], ligne: i + 1, corps: [] }; } else if (courant && /^ {3,}/.test(l)) courant.corps.push([i + 1, l.trim()]);
  }
  clore();
  return paquets;
}

/** `bun.lock` : du JSON qui tolère virgules finales et commentaires ; `packages` donne `"nom": ["nom@1.0.0", "adresse du registre", { … }, "empreinte"]`. */
function bun(texte) {
  const propre = [];
  let dansTexte = false;
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i];
    if (dansTexte) { propre.push(c); if (c === '\\') propre.push(texte[++i] ?? ''); else if (c === '"') dansTexte = false; continue; }
    if (c === '"') { dansTexte = true; propre.push(c); continue; }
    if (c === '/' && texte[i + 1] === '/') { while (i < texte.length && texte[i] !== '\n') i++; propre.push('\n'); continue; }
    if (c === ',') { let j = i + 1; while (/\s/.test(texte[j] ?? '')) j++; if (texte[j] === '}' || texte[j] === ']') continue; }
    propre.push(c);
  }
  let json;
  try { json = JSON.parse(propre.join('')); } catch { return []; }
  if (!json?.packages || typeof json.packages !== 'object') return [];
  const lignes = texte.split('\n');
  const paquets = [];
  for (const [cle, a] of Object.entries(json.packages)) {
    if (paquets.length >= MAX_PAQUETS) break;
    if (!Array.isArray(a) || typeof a[0] !== 'string') continue;
    const nom = nomDeLaCle(a[0]);
    const version = nom ? a[0].slice(nom.length + 1) : null;
    if (!nom || !version || /^(?:workspace|file|link|folder|npm):/.test(version)) continue;
    const ligne = lignes.findIndex((l) => l.includes(`${JSON.stringify(cle)}:`)) + 1 || undefined;
    if (/^\d/.test(version)) paquets.push({ nom, version, resolved: typeof a[1] === 'string' && a[1] ? a[1] : undefined, integrity: typeof a[3] === 'string' ? a[3] : undefined, ligne });
    else paquets.push({ nom, version, resolved: version, ligne });
  }
  return paquets;
}

const LECTEURS = { yarn, pnpm, bun };

/** Le verrou de Yarn, pnpm ou Bun que l'inventaire donne (le premier, dans cet ordre), lu ; null s'il n'y en a pas de lisible. */
export function lireUnVerrou(ctx) {
  for (const { format, nom } of FORMATS_DE_VERROU) {
    const fichier = ctx.fichiers.find((f) => f.chemin === nom && typeof f.contenu === 'string');
    if (fichier) return { format, fichier: fichier.chemin, paquets: LECTEURS[format](fichier.contenu) };
  }
  return null;
}
