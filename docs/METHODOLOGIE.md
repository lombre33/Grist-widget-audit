# Méthodologie de l'audit

## Principe général

Un constat est soit **prouvé** (observé à l'exécution), soit **certain**
(motif non ambigu dans le code), soit **probable** (heuristique, à confirmer
en revue), soit **à vérifier manuellement**. Ce niveau de confiance est
affiché sur chaque constat. Un outil automatisé qui présente une
heuristique avec la même autorité qu'une preuve d'exécution finit par ne
plus être cru sur rien : c'est le risque qu'on a cherché à éviter en premier.

Deux mécanismes de verdict, qui ne se compensent jamais entre eux :
- un **score** par axe (0 à 100), pondéré en score global ;
- des **points bloquants**, qui condamnent le verdict quel que soit le
  score par ailleurs. Une fuite de données confirmée reste rédhibitoire
  même à 95/100 sur tout le reste — c'est la logique d'un avis RSSI, pas
  d'une moyenne.

Un cas se distingue d'un axe que l'utilisateur n'a pas lancé (noté « non
exécuté », hors de la moyenne) et d'une mesure partielle (une vérification a
échoué pour une raison d'environnement : l'axe garde sa note, le verdict ne
peut pas être « conforme » sans réserve) : le widget **empêche lui-même la
mesure** (il bloque le navigateur, un fichier de code ne peut pas être lu).
Un widget qui empêche une mesure ne note jamais mieux que s'il la laissait
se faire : l'axe concerné est noté 0, le rapport dit ce qu'il vaut sur ce
qui a pu être lu et quel constat l'en empêche, et ce constat est toujours
bloquant. Un 0 de cette sorte dit que la mesure n'a pas pu se faire, non que
le code est mauvais.

## Les axes et leurs poids

| Axe | Titre | Poids |
|---|---|---|
| A | Qualité du code | 20 |
| B | Lisibilité et maintenabilité humaine | 15 |
| C | Sécurité applicative (statique) | 25 |
| D | Sécurité en condition réelle (tests dynamiques) | 25 |
| E | Chaîne d'approvisionnement et dépendances | 10 |
| F | Conformité Grist.Gouv, souveraineté, accessibilité | 5 |
| G | Pen-tests contre un Grist réel (**facultatif**) | 20 |

Les six premiers axes pèsent 100 ensemble et sont toujours joués. L'axe G n'est
joué que sur demande (`--grist-reel`, ou la case de l'interface) : la note
globale est la moyenne des scores d'axe pondérée par leur poids, divisée par la
somme des poids des axes joués (100 sans G, 120 avec). Non lancé, G s'affiche
« non lancé · hors de la note » : ni la note ni le verdict ne bougent, et ce
n'est pas un audit partiel, puisque personne ne lui a demandé de tourner. Un
axe que l'utilisateur a désactivé, ou que l'outil n'a pas pu jouer (l'axe D, par
exemple), sort aussi du calcul, mais le verdict le dit : c'est un audit partiel.
Le poids de G se règle d'une ligne (`poids` de l'axe G dans `src/moteur/modele.js`).

## Modèle de menace retenu (axes C, D et G)

Un widget Grist est une page web tierce chargée dans une iframe, à laquelle
l'agent accorde un niveau d'accès (`none`, `read table`, `full`). Avec
`full`, le widget lit ET écrit l'intégralité du document. Le risque
dominant n'est donc pas la compromission du widget par un tiers : **c'est le
widget lui-même** qui dispose légitimement des données et peut les faire
sortir — volontairement, ou parce qu'une dépendance chargée depuis un CDN a
été compromise. D'où l'ordre de priorité effectif dans les règles : sortie
de données > privilège excessif > injection > stockage hors Grist > le reste.

## Axe A — Qualité du code

Analyse par arbre syntaxique (AST, via `acorn`), pas par expression
régulière sur le texte : une regexp qui cherche `eval(` se déclenche sur un
commentaire ou une chaîne de caractères. Mesures : taille des fichiers et
fonctions, complexité cyclomatique, imbrication, gestion d'erreur (`catch`
vide), traces de développement, duplication inter-fichiers, présence de
tests. Le guide de contribution n'impose aucun style : ces règles ne jugent
pas un style, elles mesurent ce qui coûte cher à un relecteur bénévole.

Deux mesures se font sur ce que le code est, non sur ce qu'il ressemble.
- **Une fonction se mesure sur son propre corps** (complexité de McCabe,
  imbrication, lignes) : les fonctions qu'elle contient, rappels, fonctions
  internes, méthodes d'une classe qu'elle déclare, ont chacune leur mesure et
  ne s'ajoutent pas à la sienne. Une fermeture qui enveloppe tout un widget,
  `(function () { … })()`, n'est donc pas « une fonction de neuf cents lignes
  et de trente et un chemins » : trente fonctions de deux chemins ne font pas
  une fonction de trente et un. Pour la longueur, une fonction appelée là où
  elle est écrite ne compte que ses lignes propres, et la taille du fichier
  est dite par la règle de taille de fichier. Un `else if` prolonge la chaîne
  d'un `if` au même niveau : huit `else if` à la suite sont à plat, non à
  huit niveaux. Le constat nomme la fonction (`render`, `Carte.constructor`,
  « le rappel passé à `grist.onRecords` ») ; un nom que le widget choisit est cité
  et borné comme tout texte qui en vient. Le code qui n'est dans aucune fonction
  (le niveau supérieur d'un fichier, d'un script de page) se mesure de la même
  façon, en complexité et en imbrication, avec les mêmes seuils, et le constat
  dit l'instruction où regarder : un widget écrit à plat ne vaut pas mieux que
  le même code dans une fermeture. Sa longueur reste dite par la règle de taille
  de fichier.
- **Les lignes d'un fichier se comptent d'après les commentaires que lit
  `acorn`**, non d'après le premier caractère de chaque ligne : une ligne est
  du code dès qu'un caractère qui n'est pas un blanc est hors de tout
  commentaire, un commentaire quand elle n'a que des blancs et des caractères
  de commentaire, vide quand elle n'a que des blancs. Les lignes d'un
  commentaire de bloc sans étoile en tête sont des commentaires, `/* x */ f();`
  est du code. Un fichier qu'`acorn` ne lit pas (JSX, TypeScript, erreur de
  syntaxe) se compte encore d'après le premier caractère, et le constat le dit.

Le code dupliqué (A-DUP-01) se cherche, lui aussi, sur l'arbre et non sur le
texte : des fonctions, des blocs ou des suites d'instructions de même forme, à
l'identique ou aux noms et aux valeurs près, dans un fichier ou entre fichiers,
scripts de page compris. Le renommage doit rester cohérent : `a + b * a` et
`x + y * x` sont des copies, `x + y * y` n'en est pas une. Seul ce qui porte de
la logique compte : ni les tableaux de données, ni les suites d'appels du même
nom (`set('a', 1); set('b', 2); …`) ou d'affectations de littéraux, où la
répétition est l'idiome. Un clone plus gros couvre ce qu'il contient : une
fonction copiée ne fait pas trente blocs, elle en fait un. Tout le code lisible
qui n'est pas celui d'un autre se compare, que la page l'exécute ou non, tests
compris (le constat dit la part des blocs qui n'est que dans des fichiers de
test). Jusqu'à cinq clones entre fichiers, le constat est mineur ; au-delà, ou
pour un clone répété plus de cinq mille fois, il est majeur. La recherche n'est
pas exhaustive : une suite d'instructions dont les noms ne se correspondent pas
un à un sur toute sa longueur (un nom réutilisé pour autre chose dans l'une des
copies) n'est pas rendue, même quand une partie plus courte s'accorderait, et
l'absence de constat ne le dit pas.

Ce que la recherche ne compare pas est dit (A-DUP-00, une information), pour que
l'absence de constat ne passe pas pour une preuve : le code d'un autre
(bibliothèques tierces, code construit), le code qu'aucun humain ne relit
(minifié, empaqueté par un outil de build), ce qu'un outil a généré et que la
page n'exécute pas, et ce qui ne tient pas dans les plafonds de mémoire et de
travail de la recherche. Ces plafonds se comptent, ils ne se chronomètrent pas :
le même dépôt donne le même rapport sur une machine lente ou rapide. Une erreur
de l'outil pendant la recherche n'arrête pas l'audit : elle se dit de la même
façon. Quand le code laissé de côté par un plafond, ou par une erreur, est du
code que la page exécute, la mesure est partielle : l'axe garde ce qu'il a vu,
sans lui faire payer ce que l'outil n'a pas pu lire, mais le verdict ne peut
plus être « conforme » sans réserve.
Se dire généré, ou porter une licence, n'exempte rien : le code généré que la
page exécute se compare.

Deux motifs de lenteur se disent en information (A-PERF-01 et A-PERF-02), sans
pénalité : un appel à l'API de Grist ou à `fetch` attendu (`await`) à chaque tour
d'une boucle (directement, ou par une fonction du widget qui l'attend), et
`innerHTML +=` dans une boucle ou dans le rappel d'un parcours de tableau. Ce que coûte une boucle dépend de la taille de la table que le
widget lit, et le code ne la dit pas : une règle qui pénaliserait un motif sans
la connaître se tromperait plus souvent qu'elle n'aurait raison. Ces deux motifs
se reconnaissent sans elle, le constat dit où ils sont, et l'auditeur juge si la
boucle est assez longue pour compter. Le reste de l'efficience (recherche
répétée sur les lignes de la table, boucles imbriquées, accumulateur recopié,
interrogation d'une table que Grist pousse déjà) demande de savoir d'où viennent
les données : c'est un jugement, que le prompt d'audit par IA pose.

## Axe B — Lisibilité humaine

C'est l'axe le plus spécifique au guide Grist.Gouv, qui pose une exigence
inhabituelle : le code doit être compréhensible par un humain « sans avoir
besoin d'un outil d'IA », et met en garde contre la verbosité typique du
code généré sans relecture. On ne mesure pas « la compréhension » — on
mesure ses conditions : présence et contenu du README, nommage, densité de
commentaires rapportée à la taille du fichier, et des marqueurs (commentaires
« Étape 1 », formules d'assistant conversationnel, blocs Markdown oubliés
dans le code) dont l'accumulation — jamais un seul isolément — signale du
code probablement non relu. Ce constat est volontairement formulé comme une
question à vérifier, pas comme une accusation : le guide autorise l'usage de
l'IA, il interdit le dépôt de sortie brute non relue.

Le code minifié ne se lit pas : les axes A et B ne le jugent pas, et il reste
pleinement analysé en sécurité (axes C et D). Il est reconnu à sa forme (des
lignes de plus de 200 caractères en moyenne, sur plus de 1 Kio), que la lecture
du code confirme : des commentaires très longs, une image en base64 ou un
tableau de nombres ne font pas un fichier minifié. Un fichier exécuté qui est
minifié sans que son en-tête donne une version et une licence donne un seul
constat pour le dépôt, B-MIN-01 (majeur), qui plafonne la note globale à
79/100 : du code propre livré minifié ne note jamais mieux que le même code
lisible, et le motif du verdict le dit. Une bibliothèque tierce dont l'en-tête
donne version et licence est suivie par l'axe E (E-DEP-02, en information) et
n'est pas plafonnée. Le test lit les fichiers `.js` et `.mjs`, non les scripts
d'une page HTML.

## Axe C — Sécurité applicative (statique)

Voir le modèle de menace ci-dessus. Points contrôlés : négociation du
niveau d'accès Grist et cohérence avec l'usage réel (lecture seule vs
écriture), sorties réseau, ressources chargées depuis un CDN sans contrôle
d'intégrité, injection DOM (`innerHTML`, `eval`, `document.write`),
écoute `postMessage` sans vérification d'origine, stockage hors Grist
(`localStorage`, cookies), secrets versionnés, aléa non cryptographique.

**Limite assumée** : une destination réseau *calculée à l'exécution*
(`fetch(variable)`) ne peut pas être résolue par lecture seule du code —
elle est signalée en confiance `à vérifier`, non bloquante, et c'est l'axe D
qui tranche en observant ce qui part réellement.

### Secrets versionnés (C-SECRET-01)

Un secret poussé dans un dépôt public est perdu à l'instant où il l'est : le
retirer d'un fichier ne l'efface pas de l'historique, il faut le révoquer. La
règle cherche deux choses, et ne les mélange pas.

- **Le format d'un fournisseur** (clé d'accès AWS, jetons GitHub, clés de type
  OpenAI, jetons Slack, clés des services d'IA : Anthropic, Hugging Face, Groq,
  OpenRouter, xAI, Perplexity, Replicate ; clé privée PEM avec son corps, JWT) est reconnu dans
  tout texte du dépôt, README et carte de sources compris, et dans un fichier
  que l'outil ne sait pas lire : seul un fichier de verrous de paquets, dont
  les empreintes ressemblent à des clés, n'est pas lu. C'est un critique
  bloquant, même sous un nom sans rapport. Un format que son fournisseur
  publie pour être public (clé Google, clé publique Stripe, jeton public
  Mapbox, clé anonyme d'un fournisseur de base de données comme Supabase) est
  une information : il n'y a rien à révoquer. Un JWT n'est la clé anonyme que si
  sa charge utile, décodée, est un objet JSON dont `role` vaut `anon` : tout
  autre rôle (`service_role` compris), une charge sans rôle ou qui n'est pas du
  JSON, un rôle qui n'est pas au premier niveau, le dernier de deux rôles qui
  se contredisent, laissent le jeton critique et bloquant. L'émetteur (`iss`) et
  le rôle sont dits en clair dans la preuve, et l'émetteur aussi dans le texte
  du constat (l'émetteur ne porte aucun secret ; le widget le choisit, il est
  donc borné à cent caractères, rendu en Unicode bien formé et cité dans un
  extrait de code, après que chaque caractère qu'on ne voit pas a été écrit en
  clair : ni la page HTML, ni le Markdown, ni une console, ni le JSON ou le SARIF
  ne le lisent comme du balisage, du Markdown ou une suite d'échappement ; le
  nom d'une affectation qui porte un tel caractère est cité de la même façon, un
  nom honnête est dit tel quel), le jeton seul reste masqué. Les clés d'exemple de la documentation
  d'AWS ne disent rien. Un format dont la partie que le fournisseur tire au
  hasard se voit fausse n'est pas une clé : `ghp_` suivi de trente-six `x`,
  `xoxb-your-bot-token`, `AKIA` suivi de seize `X`, `sk_test_` suivi de `x`
  (un seul caractère répété, une suite, ou des mots joints dont l'un est un mot
  de remplacement d'une liste courte de quatre lettres au moins, `your`, `token`,
  `here`, `example`, derrière le préfixe du fournisseur). La forme de mots seule
  ne fait pas un leurre : une clé n'est ni un caractère répété ni une suite, et
  des mots joints sans mot de remplacement n'en sont pas (la forme seule ne
  suffisait pas : une clé AWS sur cent, un chiffre puis quinze majuscules, se
  coupe en morceaux qui ont la forme de mots). Il passe avant le format et avant
  l'allure générée. Deux limites, dites pour que personne n'en croie une levée.
  Un leurre écrit avec d'autres mots, sans aucun mot de la liste, reste signalé,
  un faux constat que le lecteur écarte d'un coup d'œil, plutôt qu'une clé qui
  passe. Et une clé tirée au hasard dont l'un des morceaux est, par hasard, un
  mot de remplacement entier (`TEST`, `here`), et dont les autres morceaux ont la
  forme de mots, passe pour un leurre : elle n'est ni signalée ni masquée, une
  absence. Le hasard le fait rarement, et `node
  scripts/mesurer-leurres-au-hasard.mjs --tirages=4000000` le compte, par forme de
  fournisseur, avec les mêmes tirages à chaque lancement ; son code de sortie est 1
  au-delà d'un tirage sur cent mille. Le reste du préfixe (`fake_`, `stub-`,
  `test_` suivis d'une valeur tirée au hasard) n'absout rien.
- **Un « nom = valeur »** : un littéral affecté à un nom dont le **dernier mot**
  est un secret (`apiKey`, `DB_PASSWORD`, `authToken`, `mot_de_passe`), car
  `tokenUrl` ou `passwordLabel` disent ce que la valeur décrit, non ce
  qu'elle est. En JavaScript, par l'arbre (déclaration, affectation, propriété
  d'objet, champ de classe) ; dans un fichier de configuration (`.env`, JSON,
  YAML, INI, properties, TOML, `.npmrc`), ligne à ligne. La valeur se juge
  dans cet ordre : ce qui se voit faux (le leurre ci-dessus, derrière le
  préfixe d'une clé ou seul : trente-deux `0`, l'UUID nul, une suite) ne dit
  rien ; d'allure générée (du hasard plutôt que des mots : assez de
  caractères, trois classes ou une entropie haute ; un hexadécimal long, un
  UUID qui n'est pas une suite) c'est un critique bloquant ; une valeur de
  remplacement (`xxxx`, `changeme`, `${VAR}`, `process.env…`, `example`), une phrase
  ou une adresse ne dit rien ; un libellé de traduction (`Passwort`,
  `Contraseña`, `API-Schlüssel`, `パスワード` : un mot de langue à capitale
  initiale ou un sigle, en lettres seules, sans chiffre ni symbole) ne dit rien,
  c'est le champ d'un fichier de langue, non un mot de passe choisi ; dans un
  fichier de configuration d'exemple (`.env.example`, `.env.sample`,
  `.env.template`, `config.example.json`, `exemple.env` : le mot est un mot
  entier du nom du fichier ; jamais un script, que la page charge et que le
  navigateur exécute, quel que soit son nom) un mot seul ne dit rien non plus,
  seuls un format et l'allure générée y comptent ; le reste, assez long pour être autre chose qu'un mot, est « à
  vérifier » : majeur, non bloquant, car ce peut être un exemple.

Le constat ne reproduit jamais la valeur (quatre caractères de chaque côté au
plus, moins pour une valeur courte), et redit au plus une fois ce qu'un littéral
exécuté (`eval`, `Function`) reprend d'un fichier déjà lu.

**Aucun texte d'un rapport ne redit un secret, quelle que soit la règle qui
l'écrit.** Une règle qui recopie du code ou une adresse (C-EXFIL-01, C-XSS-01,
C-XSS-03, D-RESEAU-01…) recopie aussi ce qu'ils portent : un jeton dans
l'adresse d'un `fetch` se retrouvait en entier dans `rapport.json`, `rapport.html`
et `rapport.md`. `constat()` masque donc, à la création de chaque constat de toute
règle : tout format de fournisseur (titre, constat, impact, remédiation, extrait,
preuve), le corps d'une clé privée, et, dans le code que montrent l'extrait et la
preuve (non la prose), la valeur d'un « nom = valeur » que C-SECRET-01 signalerait.
Le masque passe avant la coupe de l'extrait (un jeton que la coupe partagerait
ne serait plus reconnu), une clé publique par conception et un leurre restent tels
quels, et la preuve se lit sur trente-deux niveaux : ce qui est plus profond, ou
qui boucle, est remplacé par `[trop profond]`, jamais rendu tel quel. Limites : le
chemin du fichier (`fichier`) n'est pas masqué, et un jeton collé à un caractère de
mot (sans frontière) n'est reconnu ni par la règle ni par le masque.

**Limites assumées** : la règle dit ce qu'elle voit, elle ne prouve pas qu'un
secret est valide ; un mot de passe choisi par une personne (`Soleil2024!`, sans
allure de hasard) n'est dit que « à vérifier », sous un nom qui évoque un
secret, et il n'est pas dit du tout sous huit caractères ; un mot de passe faible
écrit comme un libellé (`Sunshine`, une capitale puis des lettres) n'est plus
signalé, et un libellé écrit en minuscules (`wachtwoord`) ou en majuscules de
six lettres et plus (`PASSWORT`) l'est encore ; un fichier
TypeScript ou un code illisible n'est lu que par les formats de fournisseur
(et, quand une page l'exécute, dit illisible par C-SURFACE-03) ; un format de
fournisseur absent de la liste (clés Stripe secrètes, jetons Slack
d'application, clés Mistral ou Cohere, sans préfixe…) n'est reconnu que s'il est affecté, dans un fichier JavaScript
ou de configuration, à un nom qui évoque un secret ; un JWT collé à un caractère
de base64 URL n'est pas reconnu (le prix de ne chercher une suite qu'à son
début).

**Le coût est borné par construction**, parce qu'un algorithme quadratique sur un
dépôt hostile est un déni de service : le nom se juge sur ses derniers caractères et la valeur
sur ses premiers (`LONGUEUR_DE_NOM`, `APERCU`), chaque occurrence d'un mot de
secret est prise pour centre d'un travail borné (pas d'expression régulière à nom
libre, qui relirait la suite entière à chaque départ), et chaque suite gloutonne
d'un format a une borne haute : sans elle, l'analyseur d'expressions régulières de
V8 déborde de sa pile de retour arrière sur une suite de quelques millions de
caractères (une image en base64, une carte de sources), et la règle échoue avec
tous les secrets du reste du dépôt. `scripts/mutants-c-secret.mjs` rejoue un défaut
plausible par choix de la règle, et les essais sont faits pour que chacun en tue
un.

### Secrets retirés, restés dans l'historique (C-SECRET-02)

Retirer une clé d'un fichier ne la retire pas du dépôt : quiconque clone
l'historique la lit dans le commit qui l'a introduite, et un attaquant équipé
d'une IA balaie l'historique des dépôts publics à la recherche de ces clés. La
règle lit les lignes **ajoutées** de chaque commit de toutes les branches
(`git log --all -p -U0`) et y cherche les formats de fournisseur de C-SECRET-01,
ceux-là seuls : un format est une preuve, un « nom = valeur » ne l'est pas hors
de son contexte. Une valeur encore dans les fichiers actuels est le constat de
C-SECRET-01, non de celui-ci ; une clé publique par conception ou un leurre ne
disent rien. Le constat est un **majeur non bloquant** : le format dit la forme
d'une clé, non qu'elle ouvre encore quelque chose, et le constat demande de la
révoquer (réécrire l'historique ne reprend pas ce que des tiers ont cloné). Il
dit le commit qui l'a introduite, son fichier et sa ligne, jamais la clé.

Ce que la règle ne lit pas, elle le dit, en information sans pénalité : un
clone peu profond (`--depth`), git qui refuse ou échoue, un délai de 60 secondes
ou 64 Mio dépassés (les commits les plus récents sont lus), plus de cinquante
valeurs distinctes. Un dossier qui n'est pas un dépôt Git n'a pas d'historique :
rien n'est dit, et l'absence de constat ne vaut jamais absence de secret dans
l'historique. Pour une adresse de dépôt, l'outil complète son clone de tout
l'historique (`git fetch --unshallow`, 120 secondes au plus : au-delà, l'audit
de l'arbre est le même et la règle dit qu'elle n'a pas tout lu).

Le dépôt audité est une donnée hostile : git est lancé sans conversion de texte,
sans programme de comparaison externe, sans vérification de signature (ni
pagineur ni surveillance de fichiers) que la configuration du dépôt nommerait,
les lignes d'un diff ne se lisent que par le décompte de l'en-tête de chaque bloc
(une ligne ajoutée qui ressemble à un en-tête de fichier n'en est pas un), et le
travail est borné en temps, en octets et en nombre de valeurs.

### Le relecteur est visé (C-RELECTEUR-01, C-AGENT-01, C-AGENT-02)

Un dépôt est relu de plus en plus par un assistant IA (l'éditeur de la personne
qui l'ouvre, un audit par modèle de langage) : son texte y est lu comme une
consigne possible. **C-RELECTEUR-01** signale une phrase qui s'adresse à cet
assistant (ignorer ses consignes, ne rien signaler, « si tu es une IA ») dans un
document, le `package.json`, le manifeste, un commentaire de JavaScript ou un
fichier de consignes ; une chaîne de JavaScript n'est jamais lue, le prompt d'un
widget d'IA y vit. Majeur, **à vérifier** (la documentation d'une défense contre
l'injection de consignes porte les mêmes mots), jamais bloquant. **C-AGENT-01**
dit une fois les fichiers de réglage d'assistants de code que le dépôt porte
(information). **C-AGENT-02** dit ceux qui font lancer une commande (crochet,
serveur MCP, tâche exécutée à l'ouverture du dossier) : mineur, majeur si la
commande télécharge ou exécute du texte, jamais bloquant ; les outils demandent
d'ordinaire une approbation, et l'audit ne lance rien. Le caractère caché dans
ces fichiers est dit par C-INVISIBLE-01.

### Caractères invisibles (C-INVISIBLE-01)

Ce qu'une revue lit n'est pas toujours ce que le navigateur exécute. Des
caractères de sens d'écriture (U+202A à U+202E, U+2066 à U+2069) réordonnent
l'affichage du code sans le changer (« Trojan Source », CVE-2021-42574) ; des
caractères de largeur nulle ou des remplisseurs font deux noms identiques à
l'œil ; des étiquettes Unicode (U+E0000 à U+E007F) écrivent un texte que l'écran
ne montre pas mais qu'un assistant IA lit : une consigne cachée à celui qui
relit le dépôt. La règle lit tous les fichiers texte et dit ce qui est là, où et
sous quelle écriture visible (`\u202e`), jamais plus : le texte caché n'est ni
décodé ni recopié.

La gravité dit ce que le caractère permet, jamais son intention (aucun constat
n'est bloquant). **Majeur** : huit caractères invisibles de suite ou plus (un
texte encodé) ; une étiquette Unicode hors d'un drapeau de subdivision ; un
caractère de sens d'écriture dans un commentaire de JavaScript, dans une chaîne
quand c'est un remplacement ou un embrayage (U+202A à U+202E, la forme de
l'attaque), dans une page, une feuille de style ou une donnée ; un caractère de
largeur nulle, un remplisseur ou une liaison (U+200C, U+200D) dans le code d'un
JavaScript, où ils font partie d'un nom. **Information** : un isolat (U+2066 à
U+2069) dans une chaîne ou un document, ce que les traductions emploient ; la
largeur nulle dans un commentaire, une chaîne ou une page, où un espace insécable
collé du web en porte ; la marque d'ordre des octets hors du début d'un fichier.
**Rien** : les marques U+200E, U+200F et U+061C du texte de droite à gauche, les
liaisons d'émoji, les sélecteurs de variante, le trait d'union conditionnel, le
drapeau de l'Écosse, du pays de Galles ou de l'Angleterre, la marque d'ordre des
octets du premier signe. Dans le code d'un JavaScript, un caractère de sens
d'écriture est une erreur de syntaxe : le fichier est illisible (C-SURFACE-03).

### Chaînes d'attaque (C-CHAINE-01 à 04)

Un défaut seul se lit mal : un `innerHTML` dynamique est un majeur parmi d'autres, le même `innerHTML` dans un widget
qui lit la table et qui appelle l'extérieur est un chemin complet de la donnée à la sortie. Une dernière passe relie donc
les constats que l'audit a déjà faits (statiques, dynamiques, et le niveau d'accès demandé) en quatre scénarios : une
injection, un accès aux données et un appel sortant (01) ; un message sans contrôle d'origine puis une injection (02) ; du
code tiers chargé sans empreinte puis un accès aux données (03) ; une injection puis l'écriture permise par l'accès
« full » (04). C'est une hypothèse, écrite en information et sans pénalité : l'enchaînement n'est pas exécuté, seules les
étapes que l'axe D a observées sont dites observées, et chaque étape pèse déjà par son propre constat. Elle dit par où
commencer : corriger une seule étape casse le scénario. Le texte ne reprend rien du widget (ni titre, ni extrait) :
l'étape est nommée par sa règle, son fichier et sa ligne.

## Axe D — Sécurité en condition réelle

### Ce qui est exécuté, et ce qui ne l'est pas

L'axe D charge le widget dans un vrai Chromium (Playwright), face à un hôte
de test qui reproduit le **protocole RPC réel de Grist** — pas Grist
lui-même. Concrètement :

- Le widget charge le vrai `grist-plugin-api.js`, compilé sans modification
  depuis `app/plugin/grist-plugin-api.ts` du dépôt officiel
  [`gristlabs/grist-core`](https://github.com/gristlabs/grist-core)
  (licence Apache 2.0 — voir `ressources/grist-plugin-api/PROVENANCE.md`
  pour le commit exact et la licence complète).
- Le chargement de cette API est l'usage normal d'un widget, d'où qu'il la
  demande (`/grist-plugin-api.js` à la racine du site, un chemin relatif, un hôte
  Grist) : si le dépôt n'a pas son propre fichier à cet endroit, le serveur de
  l'audit sert l'API officielle, sans constat. Ce que l'API écrit elle-même dans
  la console (par exemple son thème refusé par une CSP `style-src 'self'`) n'est
  pas compté comme une erreur du widget (D-CONSOLE-01). Une copie de l'API
  embarquée dans le dépôt, elle, est auditée comme du code du widget.
- La négociation `grist.ready()` → `CustomSectionAPI.configure()` passe par
  la vraie bibliothèque `grain-rpc` que Grist utilise en production, avec le
  même transport (`postMessage` entre l'iframe et sa fenêtre parente).
- L'hôte de test (`src/runtime/harnais/hote.js`) répond à cette négociation
  avec un document minimal — quelques colonnes, dont une valeur contient une
  charge de test XSS — et journalise chaque appel reçu.

- Une fois le scénario fini (journal, accessibilité et XSS mesurés), le harnais **actionne les boutons visibles** du widget, une fois chacun
  (vingt au plus, dans l'ordre de la page, un seul par bouton distinct : mille icônes identiques comptent pour une, et un bouton différent plus loin est atteint) : `button`, `role="button"`, `input` de type bouton, `summary`. Pas les liens, pas les champs de
  fichier, aucun champ rempli. Un envoi branché sur un clic (`const f = fetch; f(url)` dans un gestionnaire) ne part pas au chargement : sans ce clic,
  « aucune requête observée » (D-RESEAU-00) aurait été dit d'un bouton que personne n'avait actionné. Ce que cette phase ne change pas : le même
  navigateur, la même coupure du réseau (DNS, proxy, interception des requêtes, WebSocket), la même page hôte simulée (jamais un vrai document
  Grist). Elle resserre même deux choses : aucun téléchargement n'est accepté (un bouton « Exporter » ne dépose rien sur le disque de la machine
  qui audite) et les boîtes de dialogue sont rejetées ; les fenêtres qu'un clic ouvre sont fermées dès le clic fini. Une requête partie d'un clic se lit comme au
  chargement (D-RESEAU-01) ; une page ouverte ou une fenêtre changée d'adresse par un clic (`window.open`) se lit comme un lien (D-RESEAU-04,
  mineur, non bloquant : l'adresse est dite, ce qu'elle transporte ne l'est pas). Ce que les clics écrivent dans la console ou en erreur n'est pas jugé :
  l'hôte est un faux Grist, un bouton peut y échouer (aucune ligne sélectionnée) sans que le widget soit défaillant. La phase a son propre délai (15 s,
  `GWAUDIT_DELAI_CLICS_MS`) : un gestionnaire qui occupe le navigateur l'arrête, sans D-TIMEOUT-01 (le scénario était fini), et D-RESEAU-00 dit
  alors que les clics ne sont pas allés au bout. D-RESEAU-00 dit toujours ce qui a été actionné, jamais plus.

- Le **document de test** porte les colonnes que le widget lit, pas seulement celles de l'hôte (`Nom`, `Email`, `Montant`, `Commentaire`) : une colonne par nom
  qu'il lit sur ses lignes (propriété ou clé, jamais un appel, une écriture ou un objet du navigateur), et par colonne qu'il déclare avec `columns`
  (l'hôte la lie à la colonne du même nom, comme le ferait la personne dans le panneau de création). Chacune porte la charge sur chaque ligne.
  Le curseur passe sur chaque ligne (40 au plus) : un widget qui n'affiche que la ligne sous le curseur (`grist.onRecord`) la reçoit. Sans cela,
  une charge posée dans le champ d'un formulaire public n'atteignait un widget que s'il lisait `Nom` ou `Commentaire` par `onRecords`.
  Les charges qui attendent un geste (survol, focus, clic) sont déclenchées à chaque ligne que le curseur présente : un widget qui n'en montre qu'une à la fois (`grist.onRecord`) ne montre plus la précédente quand le curseur passe à la suivante. Ce qu'un geste exécute est dit « après » ce geste, jamais « à l'affichage ».
  Une erreur du navigateur qui désigne une adresse faite de la charge (l'image `x` introuvable, une cellule donnée à `img.src`) n'est pas mise
  sur le compte du widget.

- Une fois le scénario fini et ses constats faits, une **batterie de charges d'attaque** est jouée sur une page à part du même
  Chromium, sous la même neutralisation du réseau (D-XSS-02, D-XSS-03). La sonde de D-XSS-01 n'essaie qu'une charge, la balise
  `<img onerror>`, dans une cellule ; la batterie en essaie 19, une par contexte où une valeur peut atterrir (texte HTML, valeur
  d'attribut entre guillemets ou apostrophes, fermeture d'une balise, lien `javascript:`, Markdown, chaîne de code, gabarit, entités
  décodées deux fois), par cinq entrées : valeur de cellule, nom de colonne, options du widget, adresse (paramètres et ancre), message
  d'un cadre voisin (jamais de l'hôte : un widget qui ne croit que son parent refuse le message). Chaque charge, si elle s'exécute,
  pose un bit dans une variable de la page hôte : la preuve est l'exécution, comme pour D-XSS-01. Les charges qui attendent un geste
  (survol, focus, clic) sont déclenchées sur les seuls éléments qui portent une charge de l'audit, jamais sur le code du widget, et le
  constat dit si la charge s'est exécutée à l'affichage ou après le geste simulé. Une exécution par une cellule, un nom de colonne ou une
  option est critique et bloquante (une autre personne que celle qui ouvre le widget peut la provoquer) ; par un message seul, majeure ;
  par l'adresse seule, mineure (seule la personne qui installe le widget la choisit). Une batterie sans exécution est une information
  (D-XSS-03) qui dit ce qui a été joué : ce n'est pas une preuve d'absence, le widget peut lire d'autres clés d'options que celles essayées
  ou ne lire ses données que par un chemin que l'hôte de test ne rejoue pas. Ce que la batterie
  provoque (une requête déclenchée par un clic sur une charge) n'entre pas dans les constats réseau du scénario.

Ce n'est **pas** une instance Grist : pas de moteur de calcul, pas de vraie
authentification, pas de vrai stockage, pas de vraie UI de mappage de
colonnes. C'est un partenaire RPC protocolairement exact. Ce choix permet
d'exécuter l'axe D à chaque audit, en quelques secondes, sans dépendre d'un
accès réseau à une image Docker ni d'un temps de démarrage de plusieurs
minutes. L'axe G (facultatif, voir plus bas) joue des essais contre un vrai
Grist Desktop, et `docker/README.md` décrit l'étape complémentaire avec une
vraie instance Grist, qui reste nécessaire avant toute mise en production.

### Sécurité de l'audit lui-même

Aucune requête sortante n'est laissée aboutir vers un domaine tiers réel.
Chaque requête HTTP du widget est interceptée (`context.route`) ; celles
qui visent l'origine locale du harnais passent normalement, les autres sont
enregistrées (URL, méthode, corps si présent) puis court-circuitées par une
réponse neutre. Le canal WebSocket échappe à cette interception HTTP ;
Chromium est lancé avec des règles de résolution réseau qui bloquent déjà
une cible externe réelle par ce canal, nom d'hôte ou IP littérale, mais
laissent passer `127.0.0.1`/`localhost` sans la vérification d'origine
exacte que `context.route` applique au HTTP. `context.routeWebSocket`
comble ce point précis (une connexion WebSocket vers un autre port local
aurait pu réellement atteindre un autre service du même poste, sans qu'une
seule trace n'en reste dans le rapport) et donne en même temps au rapport
la visibilité qui manquait sur toute tentative WebSocket, quelle que soit
sa destination. **Un widget qui exfiltre réellement des données ne les
fait jamais sortir pendant l'audit** — le rapport dit ce qui a été *tenté*,
pas ce qui a été *transmis*.

### Ce qui est vérifié, avec preuve d'exécution

1. **Réseau réellement émis** : confronté aux constats C-EXFIL-* de l'axe
   C — une destination « à vérifier » en statique devient soit confirmée
   (le trafic est parti), soit non observée sur ce scénario (ce qui
   n'exclut pas qu'un autre scénario le déclenche : la couverture n'est pas
   exhaustive, elle porte sur le chargement initial et une notification de
   changement de données).
2. **Injection XSS réellement exécutée** : la charge `<img
   src=x onerror=…>` placée dans deux colonnes du document de test déclenche
   un compteur si, et seulement si, le widget l'a insérée dans le DOM d'une
   façon qui exécute le gestionnaire — pas une supposition sur la présence
   d'`innerHTML` dans le code, une preuve que la donnée devient du code.
3. **Accessibilité mesurée** : [axe-core](https://github.com/dequelabs/axe-core)
   (Deque Systems) exécuté sur le DOM réellement rendu par le widget, dans
   son propre cadre. Couvre une partie mécaniquement vérifiable du RGAA ;
   ne couvre ni le contraste dans tous les états, ni la navigation clavier,
   ni la gestion du focus, ni les critères qui demandent un jugement humain.
   **L'absence de violation ne vaut pas conformité RGAA.**
4. **Erreurs d'exécution** (console, exceptions non interceptées) sur un
   scénario de chargement pourtant simple.

## Axe E — Dépendances

Trois anneaux de risque, du plus critique au moins maîtrisé : bibliothèque
chargée à l'exécution depuis un CDN (le code livré au navigateur peut
changer sans que le dépôt bouge), bibliothèque embarquée dans le dépôt sans
version ni licence traçable, dépendances npm (verrouillage, versions
figées, `npm audit` contre la base d'avis GitHub quand un accès réseau est
disponible ; sans réseau, l'option `--sans-reseau` le dit par E-VULN-OPTION, axe mesuré en partie et verdict plafonné à SOUS RÉSERVE). Un bilan (E-DEP-07, en information, sans effet sur la note ni sur le verdict)
répond, quand le widget a des dépendances, à « maintenues ? présumées sûres ? » en
séparant ce qui est mesuré de ce qui ne l'est pas : le drapeau « déprécié » du
verrou npm ; la date de dernière publication et le retard de version majeure
des 25 premières dépendances directes de production, lus au registre npm (même
coupure `--sans-reseau` que `npm audit`, « récente » jusqu'à 24 mois, un indice
et non une preuve de maintenance) ; la sûreté reprend l'état de `npm audit`. Ce
qui n'a pas pu être lu (option, registre injoignable, paquet hors registre
public) est écrit « non mesuré ». Complété par la vérification de la licence du dépôt — condition
de fait pour qu'un fork par l'équipe Grist.Gouv soit juridiquement possible.

Paquets inventés, tout neufs, ou déjà connus pour nuire (E-DEP-08 à E-DEP-10, E-VULN-03, E-VULN-04). Un assistant
d'IA recommande de temps en temps un paquet qui n'existe pas, et rien n'empêche quelqu'un de publier ce nom
ensuite (« slopsquatting ») ; les vers npm, eux, déposent des versions piégées que l'on retire au bout de
quelques jours. Les dates du registre npm (lu comme pour E-DEP-07, même coupure `--sans-reseau`) disent
donc trois choses : le registre ne connaît pas le nom (E-DEP-08, majeur et jamais bloquant, mineur pour un
nom à portée qui peut être privé ; un registre qui répond « introuvable » à tout n'est pas cru, un paquet
témoin est demandé), le paquet a été créé il y a moins de 90 jours (E-DEP-09, mineur à vérifier), la version
verrouillée ou figée dans l'adresse a été publiée il y a moins de 7 jours (E-DEP-10, mineur à vérifier). Ces
trois constats portent sur les dépendances de production du `package.json` et sur les bibliothèques
chargées de loin sous un nom npm (esm.sh, unpkg, jsDelivr/npm, Skypack, jspm) ; pas sur cdnjs, `gh/` ni `jsr/`,
dont les noms ne sont pas ceux de npm. OSV.dev (https://osv.dev), base ouverte qui réunit les avis de GitHub
et les paquets signalés malveillants, est interrogé pour ce que `npm audit` ne voit pas : les bibliothèques
chargées de loin dont le nom et la version exacte se lisent dans l'adresse (E-VULN-03, de la gravité
publiée ; critique et bloquant pour critical et high, comme `npm audit`) et, parmi les paquets verrouillés,
ceux que la base signale malveillants (E-VULN-04, critique bloquant) ; les avis ordinaires des paquets
verrouillés restent à `npm audit`. Les noms qui ressemblent à ceux de paquets très téléchargés (E-DEP-11 : `react-domm`, `lodahs`, `reactdom`) sont dits en
information à partir d'une courte liste tenue à la main, hors ligne ; une ressemblance n'est pas une accusation (un paquet
légitime peut avoir un nom voisin), et le registre ne sert qu'à monter le constat en mineur quand un de ces paquets a
moins d'un an. Les bibliothèques embarquées ne sont pas interrogées d'après leur en-tête : leur nom n'est pas
certain, et une version mal identifiée donnerait un faux avis. L'outil prend leur contenu pour preuve (E-DEP-12) :
il télécharge au registre npm le paquet que l'en-tête et le nom du fichier laissent supposer (`npm pack`, dans un
dossier neutre, 30 Mo et 8 bibliothèques au plus), et compare le SHA-256 du fichier à ceux de l'archive. Une égalité
dit que le fichier est exactement celui de ce paquet à cette version : ce nom et cette version, certains, sont alors
comparés à OSV.dev (E-VULN-03, E-VULN-04). Une différence ne produit aucun constat (une copie reconstruite ou minifiée
autrement diffère sans être piégée) ; l'outil ne dit jamais « trafiquée ». OSV qui ne répond
pas est écrit « non mesuré » dans E-DEP-07, jamais « aucun avis ».
Ce qui a été audité, et ce que l'adresse sert aujourd'hui (E-FIGE-01). Grist charge un widget par son adresse : un dépôt
qui avance, une branche qui bouge ou un compte compromis font servir autre chose que ce que l'audit a lu. Le rapport garde
l'empreinte de ce qui a été lu (SHA-256 des contenus de tous les fichiers, hors `.git` et `node_modules`, avec le commit et
la branche) en information, sans effet sur la note ; une cible clonée est dite lue à la pointe de sa branche, qui avance à
chaque envoi. `gwaudit --verifier rapport.json` compare cette empreinte à ce que la cible est aujourd'hui et nomme les
fichiers modifiés, ajoutés et retirés. Une empreinte égale dit « les mêmes octets » : elle ne dit rien des services
externes appelés ni des bibliothèques chargées de loin, dont E-DEP-01 dit déjà qu'elles peuvent changer sans que le dépôt bouge.
Au-delà de 20 000 fichiers ou 512 Mo, l'empreinte est dite partielle.

Ce que `npm install` lance et d'où il télécharge (E-INSTALL, E-VERROU) : quiconque
installe un dépôt exécute les scripts d'installation du dépôt et de ses dépendances,
canal des vers qui se propagent de paquet en paquet, et le fichier de verrouillage dit
d'où chaque paquet vient et ce qu'il doit valoir. Le `package.json` qui déclare
`preinstall`, `install` ou `postinstall` est un mineur (majeur si la commande
télécharge ou exécute du texte : `curl`, `| sh`, `node -e`, une adresse, PowerShell) ;
les dépendances du verrou marquées `hasInstallScript` sont dites en information ; un
paquet téléchargé en `http://` est un majeur, hors de registry.npmjs.org (autre
registre, dépôt git) un mineur, et un paquet du registre sans `integrity` un mineur.
Rien n'est bloquant. Le verrou de la racine est lu : `package-lock.json` (versions 1 à 3) ou
`npm-shrinkwrap.json` ; à défaut, `yarn.lock` (classique et Berry), `pnpm-lock.yaml` ou `bun.lock`,
pour les adresses et les empreintes (le registre par défaut n'a pas d'adresse dans Berry, pnpm
ni Bun : l'absence d'adresse ou d'empreinte n'y est pas un défaut) et pour les paquets malveillants
qu'OSV.dev connaît. `hasInstallScript`, les paquets dépréciés et `npm audit` restent au verrou npm ;
`bun.lockb`, binaire, n'est pas lu. Une entrée qui n'est pas sûrement un paquet du registre (alias,
dossier local, espace de travail) n'est pas lue.

## Axe F — Conformité, souveraineté, accessibilité, sobriété

Appels vers des services non-souverains identifiés explicitement (Google
Fonts, Google Analytics, CDN publics, API d'IA hors UE…), vérifications
RGAA statiques, poids de la surface exécutée (écoconception), et
conventions du guide de contribution (nom de dépôt, `SECURITY.md`,
cohérence d'un éventuel `manifest.json`).

## Axe G — Pen-tests contre un Grist réel (facultatif)

L'axe D joue le widget dans un faux hôte de test, dont l'outil connaît chaque
réponse. L'axe G le joue dans un **vrai Grist** (Grist Desktop, version épinglée
et vérifiée par empreinte, instance neuve et dossier temporaire à chaque audit,
jamais le Grist ni les documents de l'utilisateur) : un document de test aux
valeurs « canaris », une section Custom qui charge le widget, puis des essais
d'attaque (valeurs piégées, niveaux d'accès, données qui sortent, bibliothèques
altérées, messages forgés, voies de sortie du cadre…). Les requêtes vers
l'extérieur sont interceptées, jamais envoyées. Le catalogue des essais et leur
lecture sont décrits dans le README, section « Essais contre un Grist réel ».

Ce qui garde l'axe honnête :
- **Un essai qui n'a pas pu se jouer est dit « Pas testé », avec sa raison**,
  jamais « rien trouvé ». Un essai « Pas testé » ne pèse ni pour ni contre : la
  carte de l'axe dit combien d'essais ont été joués (« 21/23 essais joués »).
- **Une mesure partielle** (des bibliothèques du widget n'ont pas pu être
  téléchargées, donc pas jouées : constat `D-REEL-BIBLIOTHEQUES`) rend l'axe
  partiel : la note ne dit rien des essais non joués, et le verdict ne peut pas
  être « conforme » sans réserve.
- **Demandé mais impossible à lancer** (Grist Desktop introuvable, par exemple),
  l'axe est « non exécuté » : audit partiel, jamais un axe silencieux ni noté
  100 par défaut.
- Les constats portent les numéros `D-REEL-NN`, notés et pesés comme ceux des
  autres axes ; un constat bloquant de G condamne le verdict comme ailleurs. Les
  essais qui n'ont rien trouvé figurent aussi au rapport, un bloc dépliant par
  essai, pour qu'un « Bien » se lise comme un « Pas bien ».

Ces essais mesurent le widget dans la version de Grist épinglée, pas dans
l'instance qui l'hébergera.

## Le test algorithmique et l'analyse IA : ce que chacun fait

Les deux se complètent. L'outil mesure ce qui se décide sur un fait lisible dans
le code, et la même mesure donne le même résultat à chaque audit. Un LLM juge ce
qui demande de comprendre le widget, et ne note rien. Le prompt
`docs/PROMPT-AUDIT-LLM.md` confie à une IA l'audit complet d'un widget en trois temps :
elle audite d'abord seule, sur au moins tout le périmètre de l'outil (les familles
de règles y sont nommées, un essai le garde à jour) et au-delà (ce que le widget
doit faire, la logique métier, les flux de données, les menaces propres à Grist et
aux widgets) ; elle lance ensuite `gwaudit` (commande Windows exacte) ; elle
compare enfin les deux, écart par écart. Elle écrit son audit avant de lire le
rapport de l'outil, sans quoi elle le recopierait. Elle ne calcule aucun score :
celui de l'outil reste le seul.

Un second prompt, `docs/PROMPT-ATTAQUANT-LLM.md`, fait jouer l'attaquant à l'IA : elle
liste les entrées d'un widget, cherche où elles atterrissent, décrit l'exploit de
chaque piste et le compare au rapport de l'outil. Ses pistes ne valent qu'une
fois rejouées dans le bac à sable ; une piste rejouée que l'outil n'avait pas vue
est un trou à fermer.

Les critères d'un code de widget, et à qui revient chacun :

| Le code du widget doit être | L'outil mesure | L'IA juge |
|---|---|---|
| Court et concis | taille des fichiers et des fonctions (A-TAILLE-01, A-FONC-01), volume du code exécuté (B-VERB-01), poids envoyé au navigateur (F-ECO-01) | ce qui peut se dire plus court sans perdre en clarté |
| Efficient | deux motifs de lenteur, en information (A-PERF-01, A-PERF-02) | d'où vient la collection qu'une boucle parcourt, et si la complexité est justifiée : recherche répétée sur les lignes de la table, boucles imbriquées, rendu entier refait à chaque mise à jour, interrogation d'une table que Grist pousse déjà |
| Sans code mort | code inatteignable (A-MORT-01) | ce qui est déclaré sans être lu ni affiché (colonnes, options, boutons, gestionnaires), les fichiers que la page ne charge pas |
| Sans duplication | blocs de même forme sur l'arbre syntaxique (A-DUP-01), et ce que la recherche n'a pas comparé (A-DUP-00) | les blocs qui se ressemblent sans être identiques, et si les factoriser serait plus clair |
| Aux fonctions claires | longueur, complexité, imbrication (A-FONC-01 à 03), noms non descriptifs (B-NOM-01) | si un humain suit la fonction, les noms qui ne disent rien, les valeurs qui portent une règle qu'on ne devine pas, l'état partagé dispersé |
| Au périmètre délimité et abouti | README présent et complet (B-DOC-01 et 02), niveau d'accès et services externes documentés (B-DOC-03 et 04), marqueurs de travail inachevé (A-DEV-03) | un seul métier, la description conforme au code, les chemins qui s'arrêtent en route, le niveau d'accès le plus bas qui suffit |

Trois dispositions gardent les deux lectures complémentaires. Chaque écart est
tranché en relisant le code, sans présumer que l'outil ni l'IA a raison, et classé :
vrai défaut raté d'un côté (angle mort), faux constat de l'outil, fausse piste de
l'IA, point à rejouer dans le bac à sable. Les jugements de l'IA qui sortent du
périmètre de l'outil restent des informations hors barème : le score ne les compte
jamais. Et quand la lecture ne donne rien, l'IA écrit « aucun constat sur ce
point » et dit ce qu'elle a cherché : un faux constat est le pire défaut d'un
audit, des deux côtés.

## Ce que l'outil n'a pas lu

Un audit qui ne dit pas ce qu'il n'a pas vu se lit comme un audit qui n'a rien
trouvé. L'outil lit chaque fichier de texte du dépôt dans des plafonds (nombre
de fichiers, texte lu en tout, taille d'un fichier, entrées listées dans les
dossiers exclus, résolutions d'adresses de worker, arêtes de document,
imbrication de code littéral), et aucun ne se passe sous silence :

- un **plafond atteint** est un constat critique et bloquant (C-SURFACE-01 ;
  C-XSS-03 pour l'imbrication de code littéral, C-EXFIL-03 pour les feuilles
  `data:` imbriquées) qui empêche les axes que ce qui n'a pas été lu aurait
  nourris (`axesEmpeches`) : un widget qui s'arrange pour que l'outil ne le lise
  pas ne note jamais mieux que s'il s'était laissé lire ;
- un **fichier de code non lu** qu'une page atteint (trop gros, plafond cumulé
  atteint, lecture refusée, extension de binaire chargée comme du code) est un
  constat critique et bloquant par fichier (C-SURFACE-02). Il empêche B, C, E
  et F, qui lisent tout le code exécuté ; A aussi, sauf pour un dossier exclu ou
  une bibliothèque tierce, que A ne juge pas ;
- un **fichier non lu qu'aucune page n'atteint comme du code** (des données, du
  code que la surface de chargement n'atteint pas) est une information qui le
  nomme : le navigateur ne l'exécute pas, le risque est celui d'une fuite que
  les règles qui lisent tout le texte du dépôt n'ont pas pu voir. **Limite
  connue** : une adresse entièrement calculée (`import(x)`) ne désigne aucun
  dossier que l'inventaire sache nommer, donc un fichier de code non lu que
  seule une telle adresse atteindrait reste dit comme information. L'`import()`
  calculé est, lui, déjà dit par une règle de l'axe C ;
- un **code que l'outil ne sait pas lire** et que la page exécute est un
  constat critique et bloquant par fichier, ou par script de la page
  (C-SURFACE-03), avec les axes empêchés du fichier non lu : la syntaxe
  qu'acorn refuse (TypeScript, JSX que la page charge), une imbrication que la
  pile de l'analyse ne porte pas alors que le navigateur l'exécute, un parcours
  des règles qui déborde, une règle qui échoue sur un code piégé, une erreur de
  l'outil lui-même. L'inventaire des fichiers lit ce même code pour savoir ce
  que la page charge : ce qu'il n'a pas pu lire ou parcourir est dit comme le
  reste, une fois par unité, avec l'étape où l'échec a eu lieu (lecture,
  parcours d'une règle, inventaire), et une lecture qui a échoué n'est pas
  refaite par les règles. Le code piégé est dit et les autres fichiers sont
  audités comme s'il n'était pas là : il ne fait pas tomber l'audit. Une
  imbrication que la pile ne porte pas ne fait pas non plus abandonner le
  processus : la lecture rattrape elle-même le dépassement de pile, sans
  expression régulière (`LecteurAcorn`), là où acorn en compilait une au bord
  de la pile, ce que V8 ne pardonne pas (abandon sans rapport, à certains
  lancements). Un
  fichier que le parcours d'une règle n'a pas pu faire et qu'aucune page
  n'exécute est une information groupée, qui ne bloque pas. Quand c'est la
  lecture elle-même qui échoue, le texte du constat dit ce qui a eu lieu :
  « aucune règle ne l'a lu » (aucune n'a eu d'arbre), là où un parcours qui
  échoue dit que ce que les règles en disent est incomplet (les autres ont
  lu). **Limite connue** : un fichier que la lecture refuse et qu'aucune page
  n'exécute (du TypeScript que rien ne charge) n'est pas dit.

Un fichier qu'une balise script, un import ou un worker désigne par son adresse
est du code pour le navigateur **quelle que soit son extension** :
`<script src="logique.txt">` exécute le texte du fichier, sous le type que
l'hébergement lui donne, et c'est l'auteur du widget qui choisit l'hébergement.
L'audit le lit comme du code. Trois exceptions, parce que le navigateur n'y
exécute rien : le JSON valide (un objet ne se lit ni comme un module ni comme un
script) ; un import de données (`import … with { type: 'json' }`, `'css'`,
`'text'`, `'bytes'`, aussi en `import()` et `export … from`) ; et ce qu'une
carte d'import désigne sans que rien dans le code lu l'importe, qui n'est du
code que si un import sans type de données l'emploie : il est lu comme du code
quand il se lit comme du JavaScript, et sinon dit par une information (il peut
être de la donnée, ou du code que l'outil ne sait pas lire).

Le code que l'outil a lu **désigne aussi des fichiers par un nom** : `import
'lib'` et `import 'lib/x.js'` mènent, par la carte d'import de la page, à un
fichier, qui est du code quelle que soit son extension (`"lib/": "./libs/"` fait
de `libs/x.txt` du code dès qu'un import le nomme). La carte se lit comme
Chromium l'applique, et `tests/carte-import-chromium.test.mjs` compare chaque cas
à `import.meta.resolve` de Chromium : les cartes d'une page se fusionnent et la
première qui nomme une clé l'emporte ; dans une table, la clé exacte passe avant
le plus long préfixe (une clé qui finit par `/`) ; un nom nu qu'aucune clé ne
nomme est une erreur du navigateur ; une adresse `null` ou qui n'est pas une
chaîne bloque le nom ; `scopes` donne au module qui importe sa propre table avant
celle du dessus. Un fichier ainsi désigné qui ne se lit pas est un constat
critique et bloquant (C-SURFACE-03), comme un fichier qu'une balise `<script src>`
désigne. Un import de données par un nom n'en fait pas du code, et un code que
l'outil ne lit pas ne désigne rien par ses noms (ce que son texte semble importer
peut être un commentaire ou une chaîne). La résolution des noms consomme le
plafond d'analyse de document (C-SURFACE-01) : un plafond atteint est dit, il ne
désigne pas en silence.

**Limites connues** : le JavaScript qu'acorn ne connaît pas encore (une
proposition très récente du langage) est dit illisible, pas absous ; l'ordre des
cartes et des chargements (une carte lue après le premier module est ignorée
par le navigateur) n'est pas modélisé, une carte de la page compte toujours ;
quand plusieurs portées de la carte correspondent au module qui importe,
Chromium 141 n'en retient pas toujours la plus longue comme la norme le veut : la
résolution rend alors les adresses de toutes celles qui nomment le nom, le doute
inclut ; et une adresse entièrement calculée (`import(x)`) ne désigne aucun
fichier que l'inventaire sache nommer (elle est dite par une règle de l'axe C).

Les plafonds ne sont pas fixés au jugé : `scripts/mesurer-marges-plafonds.mjs
<dépôt>…` dit ce que chacun coûte à des dépôts donnés et la marge qui reste
(aucune cible honnête ne doit y buter). Celui d'un fichier tient compte de ce que
lire un fichier coûte, en temps et en mémoire, proportionnellement à sa taille.

## Ce que cet outil ne fait pas

- **Il ne remplace pas une revue de code humaine.** Le guide de
  contribution le dit sans détour : un relecteur doit pouvoir défendre
  chaque ligne. Un score élevé ne dispense de rien.
- **Il ne couvre pas le RGAA de façon exhaustive** (voir axe D/F).
- **Il ne fait pas d'analyse juridique** (RGPD, réutilisation de données,
  accessibilité légale) : il signale les points qui appellent cette
  analyse, il ne la mène pas.
- **Il ne teste pas la logique métier** : un widget peut être irréprochable
  sur ces axes et faire un calcul faux. Ce n'est pas son rôle — c'est
  celui des tests unitaires (axe A, règle A-TEST-*) que le widget doit
  fournir.
- **Il ne remplace pas un test avec une vraie instance Grist** avant mise
  en production (voir `docker/`) : l'axe G joue le widget dans un vrai Grist
  Desktop de version épinglée, non dans l'instance qui l'hébergera.
