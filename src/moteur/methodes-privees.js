/**
 * Les méthodes privées (`#nom() {}`) que le widget écrit lui-même, pour qu'une règle qui lit un appel à un nom de l'API du navigateur (`fetch`, `open`) ne prenne pas pour
 * l'API la méthode du widget qui porte ce nom (`this.#fetch(table)` lit une table Grist par le courtier).
 *
 * C'est le seul cas où le receveur se prouve sans suivre de valeur : un nom privé se lit dans la classe qui le déclare, et `this.#nom` lève une erreur si `this` n'est pas une
 * instance de cette classe, donc ni `window`, ni un `XMLHttpRequest`, ni rien que `.call()` puisse y mettre. Une méthode privée ne se réécrit pas non plus. Un nom privé
 * qui est AUSSI déclaré ailleurs comme champ (`#fetch = window.fetch.bind(window)`) ou comme accesseur ne se prouve plus : il compte comme n'importe quel nom, pas comme une méthode.
 * Le corps d'une telle méthode est lu comme tout le code : un `fetch(…)` qu'il contient est vu à sa place.
 */
import { pourChaqueUniteJs } from './analyse-js.js';

/** Une fonction `nom → booléen` : vrai si, dans tout le code de la surface, le nom privé `nom` (sans le `#`) n'est déclaré que comme méthode ordinaire. */
export function methodesPriveesDuWidget(ctx) {
  const methodes = new Set();
  const autres = new Set();
  pourChaqueUniteJs(ctx, { surfaceSeulement: true }, ({ ast, walk }) => {
    walk.simple(ast, {
      MethodDefinition(n) { if (n.key.type === 'PrivateIdentifier') (n.kind === 'method' ? methodes : autres).add(n.key.name); },
      PropertyDefinition(n) { if (n.key.type === 'PrivateIdentifier') autres.add(n.key.name); },
    });
  });
  return (nom) => methodes.has(nom) && !autres.has(nom);
}

/** Vrai si `callee` est `this.#nom` où `nom` est une méthode privée du widget (voir `methodesPriveesDuWidget`). */
export function estMethodePriveeDuWidget(callee, estMethode) {
  return callee?.type === 'MemberExpression' && !callee.computed && callee.object.type === 'ThisExpression' && callee.property.type === 'PrivateIdentifier' && estMethode(callee.property.name);
}
