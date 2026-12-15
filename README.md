# gwaudit — audit automatisé de widgets Grist

Outil en ligne de commande qui analyse un widget personnalisé Grist et
produit un rapport d'audit couvrant six axes : qualité du code, lisibilité
humaine, sécurité applicative, sécurité en condition réelle, chaîne de
dépendances, et conformité Grist.Gouv / souveraineté / accessibilité ; un
septième axe facultatif, les pen-tests contre un Grist réel (`--grist-reel`),
compte dans la note quand il est lancé.

Conçu pour un niveau d'exigence proche d'un audit DINUM avant hébergement
sur une instance officielle (grist.numerique.gouv.fr), et pour être lancé
en quelques secondes sur un widget en cours de développement.

## Installation

### Sous Windows : `installer.cmd`

Un double-clic sur `installer.cmd` (à la racine du dossier de l'outil) prépare
tout, sans droit d'administrateur ni Node.js déjà installé :

1. **Node.js** : celui du poste s'il est en version 20 ou plus ; sinon le zip
   officiel de Node.js (win-x64) est téléchargé depuis nodejs.org, son
   empreinte SHA-256 est vérifiée contre celle épinglée dans
   `scripts/installer.ps1` (le fichier est refusé et supprimé si elle
   diffère), puis il est rangé dans `.outils\node`, dans le dossier de l'outil
   (ignoré par git). `lancer-interface.cmd` utilise ce Node.js portable en
   priorité.
2. **`npm ci`** : les dépendances exactes de `package-lock.json`.
3. **Chromium de Playwright** pour l'axe D (150 à 300 Mio).

Relancer `installer.cmd` est sans danger : ce qui est déjà en place n'est pas
retéléchargé. Pour retirer le Node.js portable, supprimer le dossier `.outils`.
`--node-portable` (`installer.cmd --node-portable`) prend le Node.js portable
même si le poste en a un.

`git` n'est pas installé par ce script : il sert à auditer un lien GitHub (le
seul mode de l'interface), et le script signale son absence. Sans `git` pour
récupérer l'outil lui-même : sur la page GitHub du dépôt, « Code » puis
« Download ZIP », à extraire dans un dossier au chemin court (par exemple
`D:\gwaudit`).

Ensuite, `lancer-interface.cmd` (double-clic) ouvre l'interface. En ligne de
commande avec le Node.js portable :
`.\.outils\node\node.exe bin\gwaudit.js C:\chemin\vers\mon-widget`.

### À la main

Prérequis : [Node.js](https://nodejs.org/) 20 ou plus récent, et `git`
disponible dans le `PATH` (utilisé pour auditer une URL de dépôt et pour
lier chaque rapport au commit audité).

```powershell
npm install                                   # dépendances de l'outil
npx playwright install chromium               # nécessaire pour l'axe D (analyse dynamique)
```

`npm install` ne télécharge lui-même aucun navigateur (Playwright n'a plus
de script d'installation automatique) : la seconde commande est donc bien
nécessaire, et télécharge environ 150 à 300 Mio depuis les serveurs de
Playwright — prévoir un accès réseau à ce moment précis, y compris derrière
un proxy d'entreprise (voir plus bas ce qui, une fois ce téléchargement
fait, ne dépend plus du réseau). Si cette étape est ignorée ou échoue,
`gwaudit` ne plante pas : l'axe D est signalé comme non exécuté dans le
rapport (constat `D-INDISPONIBLE`), les cinq autres axes s'exécutent
normalement. Utiliser `--sans-dynamique` pour l'ignorer volontairement.

### Windows

L'outil est conçu, utilisé et éprouvé (CI `windows-latest`) sous Windows 11 ;
les commandes de ce document sont écrites pour PowerShell. Le code reste
portable, mais Linux et macOS ne sont plus suivis : rien n'y est garanti.

La protection qui plafonne le temps CPU que peut consommer Chromium pendant
l'axe D repose sous Linux/macOS sur `ulimit`, absent de Windows — elle y est
donc réimplémentée avec l'équivalent natif (Job Objects Win32, via un script
PowerShell généré à la volée ; PowerShell 5.1, présent par défaut sur
Windows 10/11, suffit). Confirmé sur une machine Windows 11 réelle : le
mécanisme s'installe sans erreur (pas de message `⚠ Plafond CPU inactif
pour ce lancement de Chromium (Windows)` dans la sortie). Si ce message
apparaît malgré tout, cette protection précise n'a pas pu s'activer pour
cette exécution (l'audit continue normalement, sans ce filet) — un
signalement (issue) est bienvenu dans ce cas.

**Limite connue, sur les deux plateformes** : ce plafond CPU est une
protection de dernier recours qui, dans le déroulement normal de l'axe D,
n'a structurellement pas l'occasion de s'exercer. Un widget qui bloque le
thread principal dès le chargement fait expirer le timeout propre de
Playwright (30s) avant que le plafond CPU (réglé à ce timeout + 30s) n'ait
le temps d'intervenir ; un widget qui charge normalement puis sature le
CPU en arrière-plan (Web Workers) ne retarde pas les étapes du scénario
qui gouvernent la durée de l'axe D, qui se termine donc normalement bien
avant ce plafond, sans laisser de processus derrière lui. Mesuré dans les
deux cas : le plafond CPU n'a jamais été le mécanisme qui met fin à
l'exécution. Il reste un filet de sécurité en profondeur, pas la
protection qui agit en pratique.

### Chromium déjà présent, mais sous une autre révision (`GWAUDIT_CHROMIUM_PATH`)

Playwright attend une révision précise de Chromium (celle que
`npx playwright install chromium` installe). Si un Chromium est déjà
présent ailleurs sur la machine — cas de certains environnements de
développement cloud, où un Chromium est pré-installé pour d'autres usages
sous une révision différente — `gwaudit` ne le trouve pas automatiquement
et l'axe D échoue (message `Executable doesn't exist at ...`, ou le
message plus vague `Target page, context or browser has been closed` si
l'échec survient après le lancement plutôt qu'avant). Pointer explicitement
dessus avec la variable d'environnement `GWAUDIT_CHROMIUM_PATH` :

```powershell
$env:GWAUDIT_CHROMIUM_PATH = "C:\chemin\vers\chrome.exe"
node bin/gwaudit.js C:\chemin\vers\mon-widget
```

### Le bac à sable de Chromium (`GWAUDIT_CHROMIUM_SANS_SANDBOX`)

L'axe D exécute le widget audité, du code non fiable, dans Chromium. Le bac à
sable natif de Chromium est **actif par défaut** : Playwright, lui, lance
Chromium avec `--no-sandbox` tant qu'on ne lui demande pas l'inverse, et
`gwaudit` le lui demande (`chromiumSandbox: true`).

Quand Chromium ne peut pas démarrer avec son bac à sable, l'axe D est signalé
non exécuté avec cette cause précise (`D-INDISPONIBLE`), jamais
silencieusement. Deux issues : corriger l'environnement, ou déroger
**explicitement** :

```powershell
$env:GWAUDIT_CHROMIUM_SANS_SANDBOX = "1"
node bin/gwaudit.js C:\chemin\vers\mon-widget
```

C'est alors le widget audité qui s'exécute dans un Chromium sans bac à sable, sur
votre machine : une faille du moteur de rendu que ce code exploiterait lui
donnerait vos droits. À ne faire que sur un widget dont la source est connue. Le
rapport le dit (`D-INDISPONIBLE-BAC-A-SABLE`, information, sans effet sur le
verdict). `GWAUDIT_CHROMIUM_SANDBOX=1`, l'ancien nom de la demande, est encore
accepté et ne change rien.

Un widget qui garde le navigateur occupé (boucle sans fin au chargement) n'est
pas une panne de l'axe D : `D-TIMEOUT-01`, bloquant, le dit — bloquer la mesure
ne rapporte pas une meilleure note que la laisser tourner. Le délai global du
scénario est de 45 s (`GWAUDIT_DELAI_AXE_D_MS` pour l'allonger) ; celui du
chargement de la page en est déduit, 15 s de moins.

### Installation globale (commande `gwaudit` disponible partout)

Depuis une copie clonée du dépôt :

```powershell
npm install
npm link                                      # crée le lien symbolique global
gwaudit /chemin/vers/mon-widget               # utilisable depuis n'importe quel dossier
```

`npm link` s'appuie sur le champ `bin` de `package.json` (déjà présent) :
aucune configuration supplémentaire n'est nécessaire. Pour retirer le lien :
`npm unlink -g grist-widget-audit`.

## Utilisation

```powershell
node bin/gwaudit.js /chemin/vers/mon-widget
node bin/gwaudit.js https://github.com/quelquun/grist-widget-exemple
node bin/gwaudit.js https://github.com/quelquun/recueil-de-widgets/tree/main/projects/mon-widget
```

Le dernier lien est celui de la page d'un dossier sur GitHub (`…/tree/<branche>/<dossier>`) : l'outil clone le dépôt à cette
branche (un seul commit) et n'audite que ce dossier, y compris pour l'historique Git (C-SECRET-02). Une branche dont le nom
contient des `/` est reconnue (la plus longue qui existe vraiment gagne) ; un dossier absent de la branche est dit, avec les
dossiers qui existent. Les liens vers un commit (`…/tree/<empreinte>/…`) ne sont pas pris en charge : donner celui de la branche.
Le dossier est audité seul : un fichier qu'il lirait ailleurs dans le dépôt (`../commun/lib.js`) n'est pas lu. Deux exceptions voulues : la
licence à la racine du dépôt (ou dans un dossier qui contient le dossier audité) compte pour lui, comme pour tout recueil de
widgets ; et le README, lui, doit être dans le dossier du widget.

(ou `gwaudit /chemin/vers/mon-widget` après `npm link`, voir ci-dessus.)

Le rapport est écrit dans `./rapport-<nom-du-widget>/rapport.md`.

Options :
- `--sans-dynamique` : n'exécute que l'analyse statique (pas de navigateur).
- `--grist-reel` : joue en plus le widget contre un vrai Grist (Grist Desktop, installé et lancé tout seul dans un profil jetable), voir [Essais contre un Grist réel](#essais-contre-un-grist-réel).
- `--sans-reseau` : n'interroge ni le registre npm (`npm audit`, dates de publication, paquets introuvables ou tout neufs) ni OSV.dev (avis connus des bibliothèques chargées de loin ou reconnues identiques à un paquet publié, paquets malveillants), et ne télécharge aucun paquet pour reconnaître une bibliothèque embarquée (fonctionne hors-ligne). Pour un dépôt qui verrouille ses dépendances, le rapport dit alors l'axe E mesuré en partie (E-VULN-OPTION) et le verdict ne peut pas être « CONFORME » ; le bilan (E-DEP-07) écrit la régularité de publication « non mesurée ».
- `--sortie <dossier>` : change le dossier de sortie.
- `--json` : écrit aussi `rapport.json`, pour intégration outillée.
- `--sarif` : écrit aussi `rapport.sarif` (SARIF 2.1.0), pour l'ingestion CI
  — par exemple `github/codeql-action/upload-sarif` en GitHub Actions, qui
  affiche alors les constats dans l'onglet Security du dépôt.
- `--version` : affiche la version de l'outil et quitte.

Le code de sortie reflète le verdict : `0` conforme, `1` conforme sous
réserve, `2` non conforme (point bloquant), `3` erreur d'exécution de
l'outil lui-même, `4` cible refusée ou inaccessible (URL refusée par la
validation, clonage impossible, chemin introuvable) : un refus est dit en clair, sans pile, et ce n'est pas une panne.

## Comparer deux audits

Pour suivre l'effet d'un correctif, ou faire échouer une étape CI en cas de
régression, comparer deux rapports `--json` déjà générés (pas besoin de
relancer l'analyse) :

```powershell
node bin/gwaudit.js /chemin/vers/mon-widget --json --sortie ./avant
# ... correctifs sur le widget ...
node bin/gwaudit.js /chemin/vers/mon-widget --json --sortie ./apres

node bin/gwaudit.js --diff ./avant/rapport.json ./apres/rapport.json
```

Affiche l'évolution du score global et par axe, et liste les constats
corrigés, nouveaux et persistants. `--sortie <fichier.md>` écrit la
comparaison dans un fichier au lieu de l'afficher. Le code de sortie est `2`
si des constats nouveaux sont apparus (utile pour gater une CI dessus),
sinon `0`.

## Le dépôt a-t-il changé depuis l'audit ?

Grist charge un widget par son adresse : ce que cette adresse sert demain n'est
pas forcément ce que l'audit a lu aujourd'hui. Chaque rapport garde donc
l'empreinte de ce qui a été audité (E-FIGE-01 : le SHA-256 des contenus de tous
les fichiers, hors `.git` et `node_modules`, avec le commit et la branche) ; un
audit d'une adresse `https://…` lit la pointe de la branche par défaut, et le
rapport le dit. Pour comparer ce que la cible est aujourd'hui à ce qui a été
audité, à partir d'un rapport écrit avec `--json` :

```powershell
node bin/gwaudit.js https://github.com/mon-compte/mon-widget --json --sortie ./audit
# ... plus tard ...
node bin/gwaudit.js --verifier ./audit/rapport.json
# pour un audit de dossier local, dire le dossier :
node bin/gwaudit.js --verifier ./audit/rapport.json C:\widgets\mon-widget
```

Code de sortie : `0` identique à l'audit, `2` modifié (les fichiers modifiés,
ajoutés et retirés sont nommés), `3` rapport illisible ou sans empreinte, `4`
cible refusée ou inaccessible. Une empreinte égale dit « les mêmes octets » ; elle
ne dit rien des services externes que le widget appelle ni des bibliothèques
qu'il charge de loin (voir E-DEP-01).

## Personnaliser le scénario de l'axe D

Par défaut, l'axe D (analyse dynamique) charge le widget face à un document
de test fixe (table `Contacts`, quelques colonnes). `--scenario <fichier.json>`
remplace ces données par les vôtres — utile pour tester avec des noms de
colonnes que le widget attend réellement, plus de lignes, ou des valeurs
limites (nombres négatifs, cellules vides, texte très long) :

```json
{
  "tableId": "Commandes",
  "colonnes": {
    "id": [1, 2],
    "Client": ["Marie Curie", "Ada Lovelace"],
    "Montant": [42.5, 0],
    "Statut": ["payée", "en attente"]
  }
}
```

```powershell
node bin/gwaudit.js /chemin/vers/mon-widget --scenario ./mon-scenario.json
```

`colonnes` est obligatoire (un objet de tableaux de valeurs, une entrée par
colonne) ; `tableId` et `nom` sont optionnels. Un scénario invalide (JSON
mal formé, `colonnes` absent ou mal typé) est ignoré avec un avertissement
sur la sortie d'erreur, et l'audit continue avec le scénario par défaut —
il ne fait jamais échouer tout l'outil.

La sonde qui prouve qu'une valeur de cellule peut s'exécuter comme du code
(constat `D-XSS-01`) est toujours ajoutée, dans sa propre colonne, quel que
soit le scénario fourni : la personnaliser sert à tester avec des données
représentatives, pas à retirer cette vérification.
Une batterie de 19 charges d'attaque (`D-XSS-02`, `D-XSS-03`) est ensuite jouée sur une page à part : elle essaie les contextes
que la charge simple ne couvre pas (attribut, lien `javascript:`, Markdown, gabarit…) par les cellules, les noms de colonnes,
les options du widget, l'adresse et un message.
Le document de test porte, en plus de ses colonnes, une colonne par nom que le widget lit sur ses lignes (`r.Message`, `r['Date']`)
et par colonne qu'il déclare (`columns` de `grist.ready`, que l'hôte de test lie à la colonne du même nom), chacune remplie de la
charge ; le curseur passe sur chaque ligne, pour qu'un widget qui affiche la ligne sous le curseur (`grist.onRecord`) la reçoive.
Une charge posée par n'importe quelle colonne qu'il affiche l'atteint donc sans scénario ; un scénario reste utile pour des valeurs
de forme précise.

## Interface web locale

`--interface` lance une interface minimale au lieu d'un audit direct : un
formulaire (lien du dépôt à auditer), le suivi en direct de l'audit, puis
la page de rapport une fois terminé. La case « Ajouter les essais contre un
Grist réel » (décochée par défaut) ajoute `--grist-reel` à l'audit classique,
dans le même rapport : voir [Essais contre un Grist réel](#essais-contre-un-grist-réel).
Le premier audit coché télécharge Grist Desktop (environ 320 Mo) ; le délai
global de l'interface passe alors de 5 à 20 minutes.

```powershell
node bin/gwaudit.js --interface          # http://127.0.0.1:4317
node bin/gwaudit.js --interface --port 8080
```

Sous Windows, un double-clic sur `lancer-interface.cmd` (à la racine) fait la
même chose : il démarre l'interface et ouvre le navigateur par défaut. Il
garde aussi tout le travail sur le disque de l'outil : les rapports vont dans
ce dossier, les fichiers temporaires dans `.tmp-travail` et Grist Desktop
(téléchargé pour les essais contre un Grist réel) dans `.tmp-cache`, au lieu
des dossiers de `C:`.

Cette interface ne réimplémente rien : elle pilote `gwaudit` lui-même en
sous-processus et affiche ce qu'il imprime déjà (mêmes rapports, mêmes
codes de sortie).

Pensée pour un usage local, mono-utilisateur, sans authentification : elle
n'écoute que sur `127.0.0.1`, un audit à la fois, et seuls les liens de dépôt
(`https://` ou `git@`) sont acceptés — jamais un chemin local, pour qu'un
formulaire ne puisse jamais faire auditer (donc lire) un dossier arbitraire
de la machine qui l'héberge. Un usage hébergé et exposé publiquement
(plusieurs utilisateurs, code non fiable) demanderait une isolation que cet
outil ne fournit pas (voir [`docs/archive-v2-vps.md`](docs/archive-v2-vps.md)) :
ne jamais la lier à une interface réseau publique.

Lancée avec succès sous Windows 11 (parcours complet : démarrage,
formulaire, clonage, audit, page de rapport) — aucune invite de pare-feu au
démarrage, `127.0.0.1` ne semble donc pas en déclencher. Reste non vérifié
sur Windows : le rattrapage au bout de 5 minutes (`taskkill /T /F` pour
arrêter Chromium si l'audit traîne) n'a encore été exercé sur aucune
machine Windows réelle, cette exécution s'étant terminée normalement avant
le délai. Un signalement (issue) est bienvenu si ce cas se présente et se
comporte autrement.

## Ce que l'outil vérifie

Voir [`docs/METHODOLOGIE.md`](docs/METHODOLOGIE.md) pour le détail des six
axes, leur pondération, et — point important — leurs limites : ce que
l'outil peut prouver, ce qu'il ne fait que suspecter, et ce qu'il ne
regarde pas du tout.

En bref :

| Axe | Ce qui est mesuré | Comment |
|---|---|---|
| A — Qualité | taille, complexité, duplication, gestion d'erreur, tests | analyse statique (AST) |
| B — Lisibilité | README, nommage, densité de commentaires, signaux de code généré non relu | analyse statique |
| C — Sécurité | accès Grist demandé, fuite de données, injection DOM, secrets, CDN non maîtrisés | analyse statique (AST) |
| D — Sécurité réelle | trafic réseau réellement émis, XSS réellement exécuté, accessibilité mesurée | exécution dans Chromium face à un hôte Grist de test (protocole RPC réel) |
| E — Dépendances | intégrité des ressources distantes, `npm audit`, licence | statique + `npm audit` |
| F — Conformité | souveraineté des flux, RGAA (partiel), écoconception, conventions du guide | statique + résultats de l'axe D |

## Faire auditer par une IA

`docs/PROMPT-AUDIT-LLM.md` est un prompt à copier-coller dans un assistant IA qui lit des fichiers et lance une commande (Claude Code, par exemple). Il fait trois choses dans cet ordre : l'IA audite le widget **seule**, sur au moins tout ce que l'outil regarde et sur ce qu'un script ne juge pas (ce que le widget doit faire, la logique métier, les flux de données, les menaces propres à Grist) ; elle lance `gwaudit` avec la commande Windows exacte ; elle compare les deux audits et analyse les écarts, les faux constats et les angles morts de chaque côté. Une étape facultative, désactivée par défaut (`SIMULATION = oui` dans le prompt), fait en plus rejouer ses pistes par l'outil avec un jeu de données écrit par l'IA, pour voir le widget se comporter dans le bac à sable. `docs/PROMPT-ATTAQUANT-LLM.md` fait chercher les failles plus à fond, en attaquant.

## Essais contre un Grist réel

Ces essais forment l'**axe G, « Pen-tests contre un Grist réel »**, une carte de plus dans le rapport, avec son score, sa section et un **bloc dépliant par essai** (comme les constats des autres axes ; les essais qui n'ont rien trouvé y figurent aussi, pour qu'un « Bien » ou un « Pas testé » se lise). L'axe est **facultatif** : sans `--grist-reel` (ou sans la case de l'interface), il s'affiche « non lancé · hors de la note » et ne change ni la note ni le verdict. Lancé, il pèse **20** dans la note globale (contre 25 pour la sécurité statique et la sécurité en condition réelle, 20 pour la qualité) : la note globale est la moyenne des axes pondérée par leur poids, divisée par la somme des poids des axes joués. Le poids se règle d'une ligne (`poids` de l'axe G dans `src/moteur/modele.js`). Les règles gardent leurs numéros `D-REEL-NN`. Un essai « Pas testé » ne pèse ni pour ni contre : la carte dit combien d'essais ont été joués (« 21/23 essais joués »). Seul le cas où des bibliothèques du widget n'ont pas pu être téléchargées rend l'axe « mesure partielle » (constat `D-REEL-BIBLIOTHEQUES`) : la note ne dit alors rien des essais non joués, et le verdict le dit comme pour tout audit partiel. Demandé mais impossible à lancer (Grist Desktop introuvable, par exemple), l'axe est « non exécuté » : audit partiel, jamais un axe silencieux.

`gwaudit <widget> --grist-reel` ajoute à l'audit des essais joués par un vrai Grist, au lieu du faux hôte de test de l'axe D. Rien à préparer : au premier lancement, l'outil télécharge Grist Desktop (version épinglée dans `src/runtime/grist-reel/grist-desktop.json`, environ 300 Mo, empreinte SHA-256 vérifiée), le range dans un dossier de cache (`%LOCALAPPDATA%\gwaudit\cache`, ou `GWAUDIT_CACHE`) et le réutilise ensuite. Il n'utilise jamais ton propre Grist Desktop, tes documents ni ton profil : chaque audit lance une instance neuve dans un dossier temporaire, y crée un document de test (valeurs « canaris », table appât, section Custom qui charge le widget), joue le widget, puis arrête l'instance et supprime le dossier.

Ce qui est joué (numéros du catalogue de l'étude) : le widget chargé au niveau d'accès « none » puis à celui qu'il demande ; 1 XSS par valeur de cellule, avec lecture d'une autre table par l'API Grist au niveau réellement accordé, puis sortie ; 7 aucune donnée transmise à « none » ; 8, 9 et 12 « dépendance piégée » (voir ci-dessous) ; 13 exfiltration mesurée (un canari du document retrouvé dans une requête sortante) ; 15 navigation de la page Grist ; 16 fenêtres, boîtes de dialogue, téléchargements. Les requêtes vers l'extérieur sont interceptées, jamais envoyées. Le rapport gagne une section « Essais contre un Grist réel » et des constats `D-REEL-NN`, notés comme les autres ; un essai qui n'a pas pu se jouer est dit « non testé » avec sa raison, jamais « rien trouvé ».
Le document de test du vrai Grist reçoit, comme celui de l'axe D, une colonne chargée par nom que le widget lit sur ses lignes (un identifiant que Grist garde tel quel : pas de mot réservé de Python, pas d'espace), pour que l'essai 1 atteigne un widget qui lit `r.Message` sans que le document ait cette colonne.

Bibliothèques du widget (esm.sh, CDN…) : le navigateur des essais reste coupé d'Internet, mais l'outil télécharge lui-même, avant les essais, les bibliothèques que le widget déclare (balise `<script src>`, import map, `import` à adresse littérale) et les imports en clair de ces modules chez le même hôte, puis les sert au widget pour qu'il s'affiche pour de vrai. Seul du JavaScript, en https, depuis un nom public (jamais une IP, un nom interne, un autre port), avec des plafonds de nombre, de taille et de durée ; chaque fichier est consigné avec son empreinte SHA-256 dans le rapport. Une adresse calculée à l'exécution n'est jamais téléchargée. Si une bibliothèque n'a pas pu l'être (hors ligne, proxy, refus), les essais qui n'ont « rien observé » passent à « Pas testé » avec la raison : leur résultat ne prouverait rien.

Dépendance piégée (essais 8, 9 et 12) : l'audit joue, depuis l'intérieur du cadre du widget chargé par le vrai Grist, ce que ferait du code étranger (une bibliothèque dont le mainteneur est piraté, un CDN compromis) avec le niveau d'accès réellement accordé : lire la liste des tables, une table sans rapport avec le widget et les tables système (8) ; obtenir un jeton d'accès et appeler directement l'API du document, y compris sur un autre document de l'instance (9) ; créer un webhook, une sortie permanente de données (12). Rien n'est détruit ni écrit dans les données. Le rapport dit « avec ce niveau, une dépendance piégée obtiendrait : … ». À « read table », Grist refuse tout (essais « Bloqué ») ; à « full », 8 et 9 sont des constats d'information (`D-REEL-08`, `D-REEL-09`) sans effet sur la note, le niveau demandé étant déjà pesé par C-GRIST-03. L'essai 12 vaut pour le réglage par défaut de Grist (aucune adresse de webhook autorisée) : l'instance jetable ignore la configuration de la machine ; s'il aboutissait, ce serait un constat majeur (`D-REEL-12`).

Bibliothèque modifiée à la source (essai 21, ajouté à la suite du catalogue) : si le CDN d'une bibliothèque, ou quelqu'un qui en a pris le contrôle, servait un fichier modifié à la même adresse, le widget l'exécuterait-il ? Quand le widget déclare des bibliothèques que l'outil a téléchargées, une troisième passe les sert à la même adresse avec une ligne de plus à la fin. Cette ligne ne fait que consigner un identifiant dans une variable globale : elle ne lit rien et n'envoie rien. Si le navigateur refuse le fichier (empreinte `integrity` qui ne correspond plus), l'essai est « Bloqué ». S'il l'exécute sans qu'aucune empreinte ne soit déclarée, c'est une information qui confirme E-DEP-01, sans pénalité de plus. S'il l'exécute alors que l'analyse du code croit le fichier protégé par une empreinte, c'est un constat critique (`D-REEL-21`) : l'empreinte ne joue pas son rôle dans ce navigateur. Ce que ferait un vrai code malveillant avec les droits du widget est mesuré à part (essais 8 et 9).

Voies de sortie (essai 22, ajouté à la suite du catalogue) : si une bibliothèque du widget était piégée, par quelles voies du navigateur pourrait-elle envoyer ce qu'elle a lu ? Dans une passe à part, au niveau que le widget demande, l'audit tente onze envois vers un hôte factice qu'il intercepte (fetch, XMLHttpRequest, image, sendBeacon, WebSocket, balise script, cadre iframe, feuille de style, image de fond CSS, préchargement, formulaire) et dit lesquels aboutissent et lesquels la politique de sécurité (CSP) du widget arrête, directive nommée. Les WebSocket ne sont pas interceptées dans cette passe : l'interception de Playwright les soustrairait à la CSP. Sans CSP, les onze voies sont ouvertes (information `D-REEL-22`, sans pénalité de plus : C-CSP-01 et C-CSP-02 pèsent déjà l'absence de CSP) ; avec une CSP stricte, l'essai est « Bloqué ». La navigation du cadre vers l'extérieur est signalée à part : aucune CSP ne la ferme.

Écritures (essai 10) : toujours dans la dernière passe, au niveau que le widget demande, du code joué dans le cadre du widget tente cinq écritures, chacune sur sa propre table créée pour l'essai : ajouter une ligne, renommer une colonne, supprimer une colonne, supprimer une table, créer une règle d'accès. L'audit relit ensuite le document côté serveur et ne compte que ce qui y a vraiment changé, jamais ce que le widget rapporte. À « read table », Grist refuse tout (« Bloqué ») ; à « full », les cinq effets sont constatés (information `D-REEL-10`, sans pénalité de plus : C-GRIST-03 pèse déjà ce niveau). La reprise après de tels effets (historique, sauvegardes) n'est pas mesurée.

Droits du navigateur donnés au cadre (essais 17 et 18) : dans la dernière passe, l'audit pose une petite surface transparente dans le cadre du widget (pour que son clic ne déclenche aucun bouton du widget), y fait un vrai clic, puis le cadre écrit un texte de test dans le presse-papier que l'audit relit depuis la page Grist. Le navigateur de l'audit accorde l'écriture au presse-papier à la page Grist seule, comme un Chrome ordinaire pour l'onglet actif ; le cadre n'a rien d'autre que ce que Grist lui délègue (attribut `allow` du cadre). Sur Grist Desktop 0.3.17, l'écriture aboutit (information `D-REEL-17`, sans pénalité : Grist donne ce droit à tous les widgets) ; la lecture du presse-papier, la caméra, le micro, la position, le partage d'écran, le plein écran, l'USB, le paiement… ne sont pas délégués : l'essai 18 est « Bloqué » (il ne produit un constat `D-REEL-18` que si un de ces droits sensibles était délégué). La politique est lue dans le cadre, telle que Chromium l'applique.

Données hostiles (essai 3) : dans la dernière passe, l'audit ajoute à la fin de la table du widget (colonnes de texte seulement) des lignes piégées : un JSON avec `__proto__`, un JSON avec `constructor.prototype`, un chemin `__proto__.clé` et des mots dangereux (`constructor`, `toString`, `hasOwnProperty`). Une fois le widget chargé et ses données reçues, l'audit cherche dans `Object.prototype` les clés inventées que ces lignes tentaient d'y ajouter : une clé trouvée ne peut venir que de ces données, c'est une pollution de prototype prouvée (constat majeur non bloquant `D-REEL-03`). Un widget qui ne lit que la ligne sélectionnée (`onRecord`) ne reçoit pas les lignes d'office : l'audit place alors le curseur sur chacune des lignes piégées (l'ancre d'adresse de Grist, `#a1.s<section>.r<ligne>.c<colonne>`, sans recharger la page) et relit après chaque déplacement. Si rien n'est ajouté, l'essai dit « Rien observé » et il ne couvre que ces trois formes de piège ; si le widget n'a reçu aucune ligne piégée (niveau « none », colonnes non liées, widget qui ne lit que d'autres tables du document par leur nom, `docApi.fetchTable("Nom")`), il dit « Non testé » ; un widget qui lit à la fois la ligne sélectionnée et d'autres tables n'est joué que sur la ligne sélectionnée.

Stockage dans le navigateur (essai 23, ajouté à la suite du catalogue) : une fois le widget chargé avec ses données, au niveau qu'il demande, l'audit lit dans son cadre ce qu'il a gardé : `localStorage`, `sessionStorage`, IndexedDB (lecture jusqu'à 200 entrées par magasin) et les cookies de son origine, et y cherche les valeurs du document de test (canaris et valeurs ordinaires). Des valeurs retrouvées sont un constat mineur non bloquant `D-REEL-23` : elles survivent à la fermeture du document, hors des règles d'accès de Grist, et tout code de la même origine peut les lire. Un réglage sans donnée du document n'est pas un constat ; les cookies sont nommés dans le détail (jamais leur valeur). Un widget cross-origin ne peut en pratique déposer un cookie que `SameSite=None; Secure`. Si le widget n'a reçu aucune donnée ou si le stockage est illisible, l'essai dit « Non testé ».

Écritures spontanées du widget (essai 24, ajouté à la suite du catalogue) : l'audit charge le widget au niveau qu'il demande, sans cliquer ni saisir, et lit le journal de ses appels à Grist : un `applyUserActions` accepté par Grist dès le chargement (ajout, mise à jour, suppression) est une écriture que personne n'a demandée (information `D-REEL-24`, sans pénalité : parfois voulu, comme l'initialisation d'une colonne, parfois une erreur ou une boucle). Une écriture refusée par Grist n'a rien changé : elle est notée dans le détail de l'essai « Rien observé ».

Messages forgés (essai 4) : dans la dernière passe, un cadre voisin sans aucun droit (cadre `sandbox` à l'origine opaque « null », comme le serait un autre widget de la même page ou une page qui encadre le widget) envoie au cadre du widget quatre formes de message `postMessage` (texte brut, objet, objet imbriqué, JSON) avec les noms de champs usuels (`html`, `text`, `data`, `url`…). Les champs de texte portent une charge `<img onerror>` qui compte ses exécutions, les champs d'adresse visent un hôte factice intercepté par l'audit. Une charge exécutée, ou une adresse appelée à cause d'un message, prouve que le widget n'a vérifié ni l'origine ni la source de ce qu'il reçoit : constat majeur non bloquant `D-REEL-04` (XSS par message, CWE-79 et CWE-346). Des messages reçus sans effet donnent « Rien observé » (l'essai ne couvre que ces formes et ces noms de champs) ; des messages qui ne sont pas arrivés dans le cadre donnent « Non testé ».

API de l'instance appelée depuis le widget (essai 20, en partie) : dans la dernière passe, le cadre du widget appelle l'API REST de l'instance (`/api/docs/<id>/tables/<table>/records` et `/sql`) avec la session de la personne (`credentials: 'include'`) et l'audit regarde si le document se lit, quel que soit le niveau d'accès accordé au widget. Le même appel fait depuis la page Grist sert de témoin : sans lui, un échec ne prouverait rien (« Non testé »). Sur Grist Desktop 0.3.17 le navigateur l'arrête (CORS ; le cookie de session est `SameSite=Lax`) : « Bloqué ». Un widget qui lirait quand même serait un défaut de Grist ou de son déploiement, pas du widget (information `D-REEL-20`, sans pénalité, à signaler). L'essai vaut pour un widget hébergé sur un site différent de celui de Grist (l'audit sert le widget sur `127.0.0.1` et Grist sur `localhost`) ; un widget hébergé sur un sous-domaine du même site, où le cookie `SameSite` serait envoyé, n'est pas simulé, pas plus que le rebinding DNS, `electron_key` ou le Private Network Access : à vérifier sur l'instance visée. Aucune écriture n'est tentée par ce chemin.

Adresse forgée (essai 5) : avant la dernière passe, l'audit rejoue le widget, au niveau qu'il a demandé, avec une adresse qui affirme `?access=full&readonly=false` (Grist y ajoute ensuite ses propres paramètres sans retirer les faux : un widget qui lit le premier `access` avec `URLSearchParams.get` lit le faux). Il compare les appels du widget à Grist avec ceux de la passe normale du même niveau : un accès demandé différent, ou une écriture (`applyUserActions`) tentée seulement avec l'adresse forgée, montre un widget qui se règle sur son adresse plutôt que sur ce que Grist lui accorde (information `D-REEL-05`, sans pénalité : Grist fixe le niveau réel, le widget n'obtient rien de plus). Seuls ses appels à Grist sont comparés, pas l'apparence de sa page ; au niveau « full », l'adresse forgée dit la même chose que Grist : l'essai est « Sans objet » (il ne s'applique pas à ce widget), et non « Non testé ».

En-têtes de la page Grist (essai 19) : l'audit lit, dans la réponse de la page du document telle que le navigateur la reçoit, quatre en-têtes de sécurité : une politique de sécurité du contenu (CSP), une protection contre l'inclusion de la page dans un cadre d'une autre origine (`X-Frame-Options` ou `frame-ancestors`), `Referrer-Policy` et `X-Content-Type-Options: nosniff`. Seule leur présence est mesurée, pas leur contenu. Un en-tête absent donne l'information `D-REEL-19`, sans pénalité : c'est une mesure de Grist et de son déploiement (une instance derrière un proxy peut les poser), pas du widget. Les en-têtes de la page du widget ne sont pas mesurés ici : c'est l'audit qui la sert, ils ne diraient rien de son hébergement réel ; l'effet de sa CSP est l'objet de l'essai 22.

Pièce jointe HTML (essai 14, en partie) : l'audit dépose dans le document de test une pièce jointe HTML dont le seul script note l'origine où il s'exécute, puis ouvre son adresse dans le navigateur avec la session de la personne. Si Grist la servait en page sur sa propre origine, quiconque peut déposer un fichier dans un document pourrait y faire agir du code avec les droits de celui qui l'ouvre, et un widget logé à cette adresse lirait la page Grist qui l'encadre (`window.parent.document`) et contournerait les niveaux d'accès (information `D-REEL-14`, sans pénalité : défaut de Grist, pas du widget). Sur Grist Desktop 0.3.17 la pièce jointe est servie en téléchargement (`Content-Disposition: attachment`, `Content-Security-Policy: sandbox`) : « Bloqué ». Un widget servi comme fichier statique de l'instance n'est pas simulé : l'audit sert toujours le widget sur une autre origine que Grist.

Valeurs limites et rafale (essais 2 et 6, en partie) : avant la dernière passe, l'audit ajoute à la table du widget 5 009 lignes (une cellule de 1 Mo, un texte de droite à gauche, un caractère nul, un émoji composé, le vide, `null`, du HTML, un mot de 5 000 lettres, un pourcentage mal formé, puis 5 000 lignes courtes) et, pour un widget qui lit toute la table, une colonne « Any » (liste, erreur, dates invalides). Le widget est chargé, l'audit compte ses erreurs non rattrapées (celles dont la pile passe par son origine, et qu'il n'avait pas dans les autres passes ; les erreurs des bibliothèques tierces et de Grist ne lui sont pas imputées) et vérifie que son cadre répond à un aller-retour en moins de 10 secondes : une erreur nouvelle ou un cadre figé est un constat mineur non bloquant `D-REEL-02`. Il envoie ensuite au document une rafale de changements (30 lots de 50 mises à jour envoyés ensemble, puis dix ajouts et retraits de lignes) et mesure de la même façon : une erreur qui n'existait pas avant la rafale, ou un cadre figé, est le constat mineur non bloquant `D-REEL-06`. Les lignes et la colonne ajoutées sont retirées ensuite. Ce n'est pas un essai de charge : ni fuite de mémoire ni boucle sans erreur ne sont mesurées, et la suppression de la table lue pendant la lecture n'est pas jouée.

Lire le verdict de chaque essai : chaque essai porte un libellé, une phrase « En clair », une ligne « Le widget a-t-il fait quelque chose de mal ? » (Oui, Non ou On ne sait pas, avec la raison) et une ligne « Que faire » (actions concrètes). Les libellés distinguent ce qui est une faute du widget de ce qui n'en est pas : « Pas bien » = le widget a un défaut, même quand il est déjà compté par une autre règle (essais 21, 22, 5 : la précision dit « déjà compté par E-DEP-01, sans pénalité de plus ») ; « Exposé, sans pénalité » = le niveau d'accès exposerait ce que ferait du code piégé, sans faute propre du widget (essais 8, 9, 10, 17) ; « Côté Grist, sans pénalité » = comportement de Grist ou de son déploiement (essais 14, 19, 20) ; « À vérifier, sans pénalité » = comportement dont l'intention du widget n'est pas connue (essai 24) ; « Bien » = l'attaque a été arrêtée ou n'a rien produit ; « Pas testé » = l'essai n'a pas pu se jouer (la raison est donnée) ; « Sans objet » = l'essai ne s'applique pas à ce widget.

À savoir :
- Windows : une fenêtre de Grist Desktop peut apparaître quelques secondes pendant l'audit. Aucun droit d'administrateur, aucune installation système.
- Derrière un proxy d'entreprise, le téléchargement peut échouer : le message donne l'adresse du fichier et le dossier où le déposer à la main (il est vérifié comme un fichier téléchargé). `GWAUDIT_GRIST_DESKTOP=<exécutable>` impose un Grist Desktop déjà installé.
- Windows : garder le dossier de l'outil à un chemin court (moins de 50 caractères, par exemple `D:\Grist-widget-audit`) : Grist Desktop contient des chemins de 155 caractères, rangés dans `.tmp-cache` sous l'interface web.
- Le résultat vaut pour la version de Grist Desktop testée, pas pour l'instance où le widget sera installé si elle diffère.
- Test de bout en bout : `$env:GWAUDIT_GRIST_REEL_E2E = "1"; node --test tests/grist-reel.test.mjs`.

## Essai manuel dans un Grist réel (Docker, facultatif)

L'axe D par défaut simule un hôte Grist minimal, pas une vraie instance : voir
la méthodologie pour pourquoi ce choix. `--grist-reel` (ci-dessus) joue le
widget dans un vrai Grist, sans rien installer. Pour le voir fonctionner à la
main dans un vrai Grist avant publication, avec Docker Desktop, voir
[`docker/README.md`](docker/README.md).

## Réseau et proxy d'entreprise

L'axe D (navigateur) n'a besoin d'aucun accès réseau réel : le widget testé
et le hôte Grist de test sont tous les deux servis en local
(`127.0.0.1`), et tout le trafic sortant du widget est de toute façon
neutralisé (voir méthodologie). Chromium est donc lancé sans proxy
(`--proxy-server=direct://`) et sans les variables `*_PROXY` de
l'environnement, pour qu'aucun service interne du navigateur ne puisse
sortir non plus — cela **ne dépend d'aucune configuration réseau** :
l'axe D fonctionne à l'identique derrière un proxy d'entreprise ou sans
accès Internet du tout.

`npm audit` et le bilan des dépendances (axe E : avis publiés, dates de publication
des 25 premières dépendances directes de production, lues par `npm view`),
en revanche, ont réellement besoin d'atteindre
`registry.npmjs.org` : ils conservent les variables `HTTP(S)_PROXY`/`NO_PROXY`
de l'environnement pour fonctionner derrière un proxy d'entreprise, tout en
ignorant le `.npmrc` et le reste de l'environnement du dépôt audité (voir
`src/regles/npm-isole.js`, qui les exécute dans un dossier isolé pour
cette raison). Sans accès réseau du tout, utiliser `--sans-reseau` : l'axe E
le dit explicitement dans le rapport plutôt que de laisser croire à une
absence de vulnérabilité.

## Structure du dépôt

```
bin/gwaudit.js              point d'entrée CLI
src/contexte/               inventaire du dépôt, calcul de la surface exécutée
src/moteur/                 modèle de données, notation, analyse JS (AST)
src/regles/                 les règles des axes A, B, C, E, F (analyse statique)
src/runtime/                axe D : hôte Grist de test, serveur local, orchestration Playwright, essais contre un Grist réel
src/rapport/                génération Markdown / HTML / JSON / SARIF
ressources/grist-plugin-api/ client Grist vendu (voir docs/METHODOLOGIE.md § axe D)
tests/                      suite de tests (`npm test`)
scripts/                    outils de mise au point (mutants, mesures) et preuve du bac à sable sous Windows
docker/                     instance Grist réelle pour validation manuelle (facultatif)
docs/                       méthodologie, prompts d'audit par IA, guide de contribution Grist.Gouv (source), archive du projet d'hébergement
```

## Hébergement sur un serveur (abandonné)

Un projet d'audit hébergé (soumission d'un lien par des inconnus, exécution dans
un conteneur durci sur un VPS) a été conçu et en partie éprouvé, puis mis de
côté : l'outil n'est utilisé qu'en local, sous Windows. Ce qui existait, et
comment le retrouver dans l'historique du dépôt, est dans
[`docs/archive-v2-vps.md`](docs/archive-v2-vps.md).

## Licence

GPL 3.0 (`LICENSE`), comme les autres dépôts de la suite Grist Factory. Les copies obtenues avant ce changement de licence restent sous MIT.
