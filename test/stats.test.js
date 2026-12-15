'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const realSmartfren = require('../smartfren');
const { createServer } = require('../server');

const ADMIN_MDN = '088800000001';
const USER_MDN = '088800000002';

function stubSmartfren() {
  return {
    ...realSmartfren,
    async requestOtp() {},
    async verifyOtp(mdn) {
      return {
        mdn: realSmartfren.normalizeMdn(mdn),
        refreshToken: 'stub-refresh-token',
        sessionId: 'stub-session',
        sessionExp: Math.floor(Date.now() / 1000) + 3600,
      };
    },
    async refreshAuth(refreshToken, mdn) {
      return { mdn, refreshToken, sessionId: 'stub-session-baru', sessionExp: Math.floor(Date.now() / 1000) + 3600 };
    },
  };
}

async function start(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkael-paket-stats-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = createServer({
    smartfren: stubSmartfren(),
    sessionSecret: 'kunci-tes-bukan-secret-asli',
    adminMdn: ADMIN_MDN,
    ordersFile: path.join(dir, 'orders.json'),
    skuStoreFile: path.join(dir, 'sku-overrides.json'),
    statsFile: path.join(dir, 'stats.json'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

async function login(base, mdn) {
  const res = await fetch(base + '/api/auth/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mdn, otp: '123456' }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

test('statistik paket: hanya admin, domain sendiri', async (t) => {
  const base = await start(t);
  await fetch(base + '/', { headers: { 'x-forwarded-host': 'arkaelpaket.us.ci' } });

  const anon = await fetch(base + '/api/admin/stats');
  assert.equal(anon.status, 401);

  const userCookie = await login(base, USER_MDN);
  const user = await fetch(base + '/api/admin/stats', { headers: { Cookie: userCookie } });
  assert.equal(user.status, 401);

  const adminCookie = await login(base, ADMIN_MDN);
  const res = await fetch(base + '/api/admin/stats', {
    headers: { Cookie: adminCookie, 'x-forwarded-host': 'arkaelpaket.us.ci' },
  });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.ok(j.perDomain['arkaelpaket.us.ci'].request >= 1);
  assert.ok(j.perDomain['arkaelpaket.us.ci'].pengunjung >= 1);
  assert.ok('Order biaya admin hari ini' in j.pemakaian);

  const page = await fetch(base + '/stats');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Statistik Arkael Paket/);
});
