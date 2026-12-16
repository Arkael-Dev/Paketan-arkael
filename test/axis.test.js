'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function baca(...bagian) {
  return fs.readFileSync(path.join(__dirname, '..', ...bagian), 'utf8');
}

test('Web hanya Smartfren + XL: tidak ada Axis di web', () => {
  const server = baca('server.js');
  const xlWeb = baca('xl-web.js');
  const app = baca('public', 'app.js');
  const css = baca('public', 'style.css');
  // Gambar base64 di index.html bisa mengandung potongan huruf acak,
  // jadi data URI dibuang dulu sebelum memeriksa teks halamannya.
  const html = baca('public', 'index.html').replace(/data:image\/[^"'\s]+/g, '');

  for (const [nama, isi] of [
    ['server.js', server],
    ['xl-web.js', xlWeb],
    ['public/app.js', app],
    ['public/index.html', html],
    ['public/style.css', css],
  ]) {
    assert.doesNotMatch(isi, /axis/i, nama + ' masih menyebut Axis');
  }

  // Smartfren dan XL tetap ada: chip, menu bawah, jendela, dan route.
  assert.match(html, /id="op-smartfren"/);
  assert.match(html, /id="op-xl"/);
  assert.match(html, /data-bottom="smartfren"/);
  assert.match(html, /data-bottom="xl"/);
  assert.match(app, /xl-window/);
  assert.match(app, /bindXlPanel\('xl'\)/);
  assert.match(server, /\/api\/xl\//);
  assert.match(xlWeb, /arkael_xl_session/);
  assert.match(xlWeb, /'xl-sessions\.enc'/);
});

test('Pilihan operator tersimpan lama jatuh aman ke Smartfren', () => {
  const app = baca('public', 'app.js');
  // setOperator hanya menerima XL, nilai lain jadi Smartfren.
  assert.match(app, /if \(op !== 'xl'\) op = 'smartfren';/);
  // Nilai tersimpan yang bukan xl/smartfren ditulis ulang ke Smartfren.
  assert.match(app, /savedOp !== 'smartfren'\) setOperator\('smartfren'\)/);
  assert.match(app, /if \(savedOp === 'xl'\) setOperator\('xl'\);/);
});
