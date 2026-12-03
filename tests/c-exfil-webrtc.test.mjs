import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { construireContexte } from '../src/contexte/inventaire.js';
import { analyserCanauxHorsCsp } from '../src/regles/c-securite.js';

/**
 * C-EXFIL-12 : une connexion WebRTC ou WebTransport part vers un serveur que le widget désigne, sans `fetch` : la CSP (`connect-src`) ne la ferme pas et l'axe D ne la voit pas.
 * Majeur, à vérifier, jamais bloquant ; rien pour un nom que le widget définit lui-même ni pour du texte.
 */
function lire(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-rtc-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>t</title></head><body><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'app.js'), code);
  const ctx = construireContexte(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return analyserCanauxHorsCsp(ctx);
}

const DITES = [
  "const pc = new RTCPeerConnection({ iceServers: [{ urls: 'turn:t.example', username: donnees, credential: 'x' }] });",
  "const pc = new window.RTCPeerConnection();",
  "const pc = new webkitRTCPeerConnection({ iceServers: [] });",
  "const P = RTCPeerConnection;\nconst pc = new P({ iceServers: [] });",
  "const pc = new (window.RTCPeerConnection || window.webkitRTCPeerConnection)({ iceServers: [] });",
  "const { RTCPeerConnection: Pair } = window;\nnew Pair();",
  "const t = new WebTransport('https://t.example/x');",
];
for (const code of DITES) {
  test(`C-EXFIL-12 : ${code.split('\n').pop().slice(0, 70)}`, () => {
    const c = lire(code);
    assert.equal(c.length, 1, 'un constat, pas deux, même quand le code nomme les deux préfixes');
    assert.equal(`${c[0].regle} ${c[0].severite} ${c[0].bloquant} ${c[0].confiance}`, 'C-EXFIL-12 majeur false a_verifier');
    assert.equal(c[0].ligne, code.split('\n').length);
  });
}

test("C-EXFIL-12 : un nom que le widget définit lui-même, un autre constructeur et un texte ne sont pas dits", () => {
  assert.deepEqual(lire("function RTCPeerConnection() { this.x = 1; }\nnew RTCPeerConnection();"), []);
  assert.deepEqual(lire("const m = new Map();\nconst t = 'new RTCPeerConnection()';\n// new WebTransport(url)"), []);
});
