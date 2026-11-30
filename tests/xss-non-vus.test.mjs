import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { construireContexte } from '../src/contexte/inventaire.js';
import { analyserInjections } from '../src/regles/c-securite.js';

/**
 * Du balisage ou du code qui entre dans la page sous une forme que `innerHTML` et `eval` ne nomment pas : jQuery, `setHTMLUnsafe`, `Object.assign`,
 * le texte d'un `<script>` créé, une navigation vers `javascript:`. Et ce qui n'en est pas : le `append` d'un élément natif insère du texte.
 */

function constats(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-xss-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>t</title></head><body><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'app.js'), code);
  const ctx = construireContexte(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  return analyserInjections(ctx).filter((c) => c.regle !== 'C-XSS-06');
}

const VUS = [
  ["const li = $('<li>' + nom + '</li>');", 'C-XSS-05', 'majeur'],
  ['const li = jQuery(`<li class="x">${nom}</li>`);', 'C-XSS-05', 'majeur'],
  ["$('#liste').append('<li>' + nom + '</li>');", 'C-XSS-05', 'majeur'],
  ["const $liste = $('#liste');\n$liste.find('ul').prepend(`<li>${nom}</li>`);", 'C-XSS-05', 'majeur'],
  ["$(el).before('<p>' + t + '</p>');", 'C-XSS-05', 'majeur'],
  ["class A { r() { this.$el.after('<p>' + t + '</p>'); } }", 'C-XSS-05', 'majeur'],
  ["$('#x').replaceWith('<div>' + t + '</div>');", 'C-XSS-05', 'majeur'],
  ['el.setHTMLUnsafe(contenu);', 'C-XSS-01', 'majeur'],
  ["const d = Document.parseHTMLUnsafe('<p>' + t);", 'C-XSS-01', 'majeur'],
  ['Object.assign(el, { innerHTML: contenu });', 'C-XSS-01', 'majeur'],
  ["const d = Object.assign(document.createElement('div'), { className: 'a', innerHTML: '<b>' + t + '</b>' });", 'C-XSS-01', 'majeur'],
  ["const s = document.createElement('script');\ns.textContent = code;\ndocument.head.appendChild(s);", 'C-XSS-04', 'majeur'],
  ["document.createElement('script').text = code;", 'C-XSS-04', 'majeur'],
  ["location = 'javascript:' + code;", 'C-XSS-03', 'critique'],
  ["window.location = 'javascript:alert(1)';", 'C-XSS-03', 'critique'],
  ["location.assign('javascript:' + x);", 'C-XSS-03', 'critique'],
  ["window.location.replace('javascript:' + x);", 'C-XSS-03', 'critique'],
  ["window.open('javascript:' + x);", 'C-XSS-03', 'critique'],
];

test("du HTML assemblé donné à jQuery, setHTMLUnsafe ou Object.assign, du texte donné à un <script> créé, une navigation vers javascript: sont dits", () => {
  for (const [code, regle, severite] of VUS) {
    const [c, ...autres] = constats(code);
    assert.ok(c, code);
    assert.equal(autres.length, 0, code);
    assert.equal(c.regle, regle, code);
    assert.equal(c.severite, severite, code);
    assert.equal(c.bloquant === true, severite === 'critique', code);
  }
});

const MUETS = [
  "document.querySelector('#l').append('<li>' + nom + '</li>');\nel.append('<b>' + x);\nel.prepend(`<i>${x}</i>`);",   // un élément natif insère du texte
  "$('#' + id).append(x);\n$('.row-' + i).before(node);\n$liste.append(node);",
  "$('#l').append('<li>constant</li>');\n$('<div>');",
  "$('#l').append(texte + ' !');",
  "el.setHTML(x);\nel.setHTMLUnsafe('<b>fixe</b>');",
  "Object.assign(el, { innerHTML: '<b>fixe</b>', textContent: x });",
  "const s = document.createElement('script');\ns.type = 'application/json';\ns.textContent = JSON.stringify(d);",
  "const s = document.createElement('script');\ns.setAttribute('type', 'importmap');\ns.textContent = JSON.stringify(d);",
  "const s = document.createElement('script');\ns.textContent = 'window.x = 1;';",
  "const d = document.createElement('div');\nd.textContent = x;",
  "function f(location) { location = 'javascript:' + x; }\nf(1);",
  "location = 'https://docs.getgrist.com/' + id;",
];

test("l'append d'un élément natif, un sélecteur assemblé, du HTML constant, un script de données, un nom que le widget définit ne sont pas dits", () => {
  for (const code of MUETS) assert.deepEqual(constats(code), [], code);
});
