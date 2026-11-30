/**
 * Les fichiers de verrouillage des dépendances qu'un dépôt versionne : celui de npm (`package-lock.json`, ou `npm-shrinkwrap.json`, que npm lit en
 * priorité et publie avec le paquet), de Yarn, de pnpm, de Bun (`bun.lock` en texte, `bun.lockb` en binaire).
 */

/** À la racine du dépôt : ce que l'inventaire nomme (chemin relatif). */
export const VERROU_DE_DEPENDANCES = /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;

/** À n'importe quelle profondeur : ce que les règles qui lisent le texte des fichiers laissent de côté (des empreintes et des adresses, jamais le code du widget). */
export const VERROU_A_TOUT_NIVEAU = /(^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;

/** Le verrou au format de npm, que les règles lisent hors ligne et que `npm audit` accepte : `package-lock.json` ou `npm-shrinkwrap.json`. */
export const VERROU_NPM = /^(?:npm-shrinkwrap|package-lock)\.json$/;
