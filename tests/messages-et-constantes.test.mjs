import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { construireContexte } from '../src/contexte/inventaire.js';
import { analyserPostMessage, analyserEmissionPostMessage } from '../src/regles/c-securite.js';

/**
 * Les messages entre fenêtres écrits autrement que `addEventListener('message', …)` et `postMessage(m, '*')` : `window.onmessage`, un nom d'évènement
 * ou une origine mis dans une constante, l'origine donnée par `{ targetOrigin }`, un `postMessage` renommé.
 */

function widget(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-msg-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>t</title></head><body><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'app.js'), code);
  const ctx = construireContexte(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return ctx;
}
const ecoute = (code) => analyserPostMessage(widget(code)).filter((c) => c.regle === 'C-PM-01');
const emission = (code) => analyserEmissionPostMessage(widget(code)).filter((c) => c.regle === 'C-PM-02');

test("C-PM-01 : window.onmessage et un nom d'évènement en constante sont lus comme addEventListener('message')", () => {
  assert.equal(ecoute('window.onmessage = (e) => { use(e.data); };')[0]?.confiance, 'probable');
  assert.equal(ecoute('function sur(e) { use(e.data); }\nwindow.onmessage = sur;')[0]?.confiance, 'probable');
  assert.equal(ecoute("const EV = 'message';\nwindow.addEventListener(EV, (e) => { use(e.data); });")[0]?.confiance, 'probable');
  assert.equal(ecoute('window.onmessage = externe;')[0]?.confiance, 'a_verifier');
});

test("C-PM-01 : un onmessage qui contrôle l'émetteur, qui s'efface, celui d'un worker (self, onmessage nu) ou d'un window que le widget lie ne sont pas dits", () => {
  const muets = [
    "window.onmessage = (e) => { if (e.origin !== 'https://docs.getgrist.com') return; use(e.data); };",
    'function sur(e) { if (e.source !== window.parent) return; use(e.data); }\nwindow.onmessage = sur;',
    'window.onmessage = null;',
    'self.onmessage = (e) => { use(e.data); };',
    'onmessage = (e) => { use(e.data); };',
    'function f(window) { window.onmessage = (e) => { use(e.data); }; }\nf(w);',
  ];
  for (const code of muets) assert.deepEqual(ecoute(code), [], code);
});

test("C-PM-01 : le relais de transport de grist-plugin-api.js (window.onmessage vers receiveMessage) n'est pas le widget ; la même forme sans ce transport l'est", () => {
  const transport = 'class Rpc { setSendMessage(f) { this.f = f; } receiveMessage(m) { use(m); } }\nconst rpc = new Rpc();\n';
  assert.deepEqual(ecoute(`${transport}window.onmessage = (e) => rpc.receiveMessage(e.data);`), []);
  assert.deepEqual(ecoute(`${transport}window.onmessage = (e) => { rpc.receiveMessage(e.data); };`), []);
  assert.equal(ecoute('window.onmessage = (e) => rpc.receiveMessage(e.data);').length, 1);
  assert.equal(ecoute(`${transport}window.onmessage = (e) => rpc.receiveMessage(e.data, e);`).length, 1);
  assert.equal(ecoute(`${transport}window.onmessage = (e) => rpc.receiveMessage(JSON.parse(e.data));`).length, 1);
  // la vraie bibliothèque, telle que les widgets l'embarquent
  const ctx = construireContexte(new URL('../fixtures/widget-exemple', import.meta.url).pathname);
  assert.deepEqual(analyserPostMessage(ctx).filter((c) => c.regle === 'C-PM-01'), []);
});

test("C-PM-02 : l'origine '*' donnée par une constante, par { targetOrigin } ou par un postMessage renommé est lue", () => {
  const dits = [
    "const T = '*';\nwindow.parent.postMessage({ d: secret }, T);",
    "window.parent.postMessage({ d: secret }, { targetOrigin: '*' });",
    "const T = '*';\nwindow.parent.postMessage({ d: secret }, { targetOrigin: T });",
    "const send = window.parent.postMessage.bind(window.parent);\nsend({ d: secret }, '*');",
    "window.parent.postMessage({ d: secret }, '*');",
  ];
  for (const code of dits) assert.equal(emission(code).length, 1, code);
});

test("C-PM-02 : une origine précise, une constante réaffectée ou masquée par un paramètre ne sont pas dites", () => {
  const muets = [
    "const T = 'https://docs.getgrist.com';\nwindow.parent.postMessage({ d: secret }, T);",
    "let T = '*';\nT = origine();\nwindow.parent.postMessage({ d: secret }, T);",
    "const T = '*';\nfunction f(T) { window.parent.postMessage({ d: secret }, T); }\nf(o);",
    "window.parent.postMessage({ d: secret }, { targetOrigin: 'https://docs.getgrist.com' });",
  ];
  for (const code of muets) assert.deepEqual(emission(code), [], code);
});
