'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Axis web: route, cookie, sesi, dan jendela terpisah dari XL', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const xlWeb = fs.readFileSync(path.join(__dirname, '..', 'xl-web.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(server, /\/api\/axis\//);
  assert.match(server, /operator: 'axis'/);
  assert.match(xlWeb, /arkael_axis_session/);
  assert.match(xlWeb, /operator \+ '-sessions\.enc'/);
  assert.match(html, /id="op-axis"/);
  assert.match(html, /data-bottom="axis"/);
  assert.match(app, /axis-window/);
  assert.match(app, /bindXlPanel\('axis'\)/);
});
