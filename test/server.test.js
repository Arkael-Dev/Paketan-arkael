'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const realSmartfren = require('../smartfren');
const { createServer, encryptSession, decryptSession, ADMIN_ONLY_SKUS } = require('../server');

const ADMIN_MDN = '088800000001';
const USER_MDN = '088800000002';
const SECRET = 'kunci-tes-bukan-secret-asli';
const ADMIN_SKU = ADMIN_ONLY_SKUS[0];

function stubSmartfren() {
  return {
    ...realSmartfren,
    async requestOtp() {},
    async verifyOtp(mdn) {
      const normalized = realSmartfren.normalizeMdn(mdn);
      return {
        mdn: normalized,
        refreshToken: 'stub-refresh-token',
        sessionId: 'stub-session-' + normalized,
        sessionExp: Math.floor(Date.now() / 1000) + 3600,
      };
    },
    async refreshAuth(refreshToken, mdn) {
      return {
        mdn,
        refreshToken,
        sessionId: 'stub-session-baru',
        sessionExp: Math.floor(Date.now() / 1000) + 3600,
      };
    },
    async getAccount(session, mdn) {
      return {
        mdn,
        statusLabel: 'Aktif',
        balance: 100000,
        validUntil: '2027-01-31',
        offerName: 'Smartfren',
        locationName: 'Jakarta',
      };
    },
    async getActivePlan() {
      return {
        packages: [{ name: 'Unlimited 5G - 28 Hari', code: 'X', expires: '2027-01-15', expiresLabel: '' }],
        benefits: [{ label: 'Internet', amount: 'Sepuasnya', expires: '2027-01-15' }],
      };
    },
    async getPackageDetail(session, code) {
      if (code === 'TIDAKADA') throw new Error('Paket dengan kode TIDAKADA tidak ditemukan.');
      return {
        code,
        name: 'Paket ' + code,
        category: '',
        subcategory: '',
        price: 39000,
        validity: '28 Hari',
        quota: 'Sepuasnya',
        description: 'Deskripsi lengkap dari server Smartfren.',
        benefits: [
          { label: 'Internet', value: 'Sepuasnya' },
          { label: 'Nelpon', value: 'Ke semua operator' },
        ],
        tncUrl: 'https://example.com/syarat',
        recurring: true,
        productType: 'PACKAGE',
      };
    },
    async buyWithBalance() {
      return { success: true, message: 'Pembelian berhasil.' };
    },
    async createQrisOrder(session, pkg) {
      return {
        reference: 'ref-tes-123',
        total: pkg.price,
        qrImage: 'data:image/png;base64,iVBORw0KGgo=',
        expiresAt: new Date(Date.now() + 15 * 60000).toISOString(),
      };
    },
    async getPaymentStatus() {
      return 'paid';
    },
  };
}

async function startServer(t, options = {}) {
  const server = createServer({
    smartfren: stubSmartfren(),
    sessionSecret: SECRET,
    adminMdn: ADMIN_MDN,
    ...options,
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
  const setCookie = res.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];
  const data = await res.json();
  return { cookie, data };
}

async function api(base, path, cookie, options = {}) {
  const res = await fetch(base + path, {
    method: options.method || 'GET',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

test('enkripsi sesi cookie: bolak-balik, rusak, dan kunci salah', () => {
  const session = { mdn: '6288800000001', sessionId: 'sesi', refreshToken: 'refresh', sessionExp: 123 };
  const encrypted = encryptSession(session, SECRET);
  assert.ok(!encrypted.includes('refresh'));
  assert.deepEqual(decryptSession(encrypted, SECRET), session);
  assert.equal(decryptSession(encrypted, 'kunci-lain'), null);
  assert.equal(decryptSession(encrypted.slice(0, -3) + 'abc', SECRET), null);
  assert.equal(decryptSession('bukan-cookie', SECRET), null);
  assert.equal(decryptSession('', SECRET), null);
});

test('health dan halaman utama', async (t) => {
  const base = await startServer(t);
  const health = await api(base, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Arkael/);
  assert.match(html, /Perpanjang Masa Aktif/);
});

test('static menolak path traversal', async (t) => {
  const base = await startServer(t);
  const url = new URL(base);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: url.hostname, port: url.port, path: '/%2e%2e/server.js', method: 'GET' },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 404);
});

test('katalog tamu: hot 8, unlimited terurut, SKU admin tersembunyi', async (t) => {
  const base = await startServer(t);
  const { status, data } = await api(base, '/api/catalog');
  assert.equal(status, 200);
  assert.equal(data.isAdmin, false);
  assert.equal(data.hot.length, 8);
  assert.deepEqual(data.hot.map((p) => p.hotRank), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(data.unlimited.length >= 20);
  const prices = data.unlimited.map((p) => p.price);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
  assert.ok(!data.unlimited.some((p) => p.code === ADMIN_SKU));
  assert.ok(!data.items.some((p) => p.code === ADMIN_SKU));
  assert.ok(!data.categories.some((c) => c.name === 'Package Detail'));
});

test('non-admin: gating potong pulsa, SKU manual, dan SKU admin-only', async (t) => {
  const base = await startServer(t);
  const { cookie, data: loginData } = await login(base, USER_MDN);
  assert.equal(loginData.isAdmin, false);

  const me = await api(base, '/api/me', cookie);
  assert.equal(me.status, 200);
  assert.equal(me.data.isAdmin, false);
  assert.equal(me.data.balance, 100000);
  assert.equal(me.data.validUntil, '2027-01-31');

  const catalogRes = await api(base, '/api/catalog?q=' + ADMIN_SKU, cookie);
  assert.equal(catalogRes.data.itemsTotal, 0);

  const detail = await api(base, '/api/package/' + ADMIN_SKU, cookie);
  assert.equal(detail.status, 404);

  const pulsa = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: 'NS8GB1D' },
  });
  assert.equal(pulsa.status, 403);
  assert.match(pulsa.data.error, /admin/i);

  const manual = await api(base, '/api/admin/sku', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(manual.status, 403);

  const qrisAdminSku = await api(base, '/api/buy/qris', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(qrisAdminSku.status, 404);

  // Non-admin tetap boleh QRIS paket katalog biasa.
  const qris = await api(base, '/api/buy/qris', cookie, {
    method: 'POST',
    body: { code: 'NS8GB1D' },
  });
  assert.equal(qris.status, 200);
  assert.equal(qris.data.reference, 'ref-tes-123');
  assert.ok(qris.data.qrImage.startsWith('data:image/png'));

  const statusRes = await api(base, '/api/buy/qris/status?reference=ref-tes-123', cookie);
  assert.equal(statusRes.data.status, 'paid');
});

test('admin: SKU admin-only tampil, detail harga live, SKU manual, potong pulsa', async (t) => {
  const base = await startServer(t);
  const { cookie, data: loginData } = await login(base, ADMIN_MDN);
  assert.equal(loginData.isAdmin, true);

  const me = await api(base, '/api/me', cookie);
  assert.equal(me.data.isAdmin, true);

  const catalogRes = await api(base, '/api/catalog', cookie);
  assert.equal(catalogRes.data.isAdmin, true);
  assert.ok(catalogRes.data.unlimited.some((p) => p.code === ADMIN_SKU));

  const search = await api(base, '/api/catalog?q=' + ADMIN_SKU, cookie);
  assert.equal(search.data.itemsTotal, 1);
  assert.equal(search.data.items[0].adminOnly, true);

  const detail = await api(base, '/api/package/' + ADMIN_SKU, cookie);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.package.price, 39000); // harga live dari stub
  assert.equal(detail.data.package.catalogPrice, 40000);
  assert.equal(detail.data.package.priceSource, 'live');
  assert.equal(detail.data.package.description, 'Deskripsi lengkap dari server Smartfren.');
  assert.deepEqual(detail.data.package.benefits, [
    { label: 'Internet', value: 'Sepuasnya' },
    { label: 'Nelpon', value: 'Ke semua operator' },
  ]);
  assert.equal(detail.data.package.tncUrl, 'https://example.com/syarat');
  assert.equal(detail.data.package.recurring, true);
  assert.equal(detail.data.balance, 100000);

  const manual = await api(base, '/api/admin/sku', cookie, {
    method: 'POST',
    body: { code: 'MANUAL123' },
  });
  assert.equal(manual.status, 200);
  assert.equal(manual.data.package.code, 'MANUAL123');

  const pulsa = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(pulsa.status, 200);
  assert.equal(pulsa.data.ok, true);
});

test('tanpa login: me dan beli ditolak 401', async (t) => {
  const base = await startServer(t);
  assert.equal((await api(base, '/api/me')).status, 401);
  assert.equal(
    (await api(base, '/api/buy/qris', null, { method: 'POST', body: { code: 'NS8GB1D' } })).status,
    401,
  );
  assert.equal((await api(base, '/api/package/NS8GB1D')).status, 401);
});

test('rate limit OTP maks 3x per 10 menit', async (t) => {
  const base = await startServer(t);
  for (let i = 0; i < 3; i += 1) {
    const res = await api(base, '/api/auth/otp', null, {
      method: 'POST',
      body: { mdn: USER_MDN },
    });
    assert.equal(res.status, 200);
  }
  const fourth = await api(base, '/api/auth/otp', null, {
    method: 'POST',
    body: { mdn: USER_MDN },
  });
  assert.equal(fourth.status, 429);
});

test('detail fallback katalog: deskripsi dan benefit kosong, tidak dikarang', async (t) => {
  const smartfren = {
    ...stubSmartfren(),
    async getPackageDetail() {
      throw new Error('detail live tidak tersedia');
    },
  };
  const base = await startServer(t, { smartfren });
  const { cookie } = await login(base, ADMIN_MDN);
  const detail = await api(base, '/api/package/' + ADMIN_SKU, cookie);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.package.priceSource, 'catalog');
  assert.equal(detail.data.package.description, '');
  assert.deepEqual(detail.data.package.benefits, []);
  assert.equal(detail.data.package.tncUrl, null);
  assert.equal(detail.data.package.recurring, false);
});
