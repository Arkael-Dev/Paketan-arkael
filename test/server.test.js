'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const realSmartfren = require('../smartfren');
const { createServer, encryptSession, decryptSession, ADMIN_ONLY_SKUS } = require('../server');
const { createOrdersStore } = require('../orders');
const { crc16 } = require('../qrisdyn');

/* Payload QRIS statis sintetis khusus tes (bukan merchant asli). */
function tlvTes(tag, value) {
  return tag + String(value.length).padStart(2, '0') + value;
}
function qrisStatisTes(merchantAccount) {
  const body = tlvTes('00', '01') + tlvTes('01', '11') + tlvTes('26', merchantAccount)
    + tlvTes('52', '5411') + tlvTes('53', '360')
    + tlvTes('58', 'ID') + tlvTes('59', 'TOKO TES') + tlvTes('60', 'JAKARTA');
  return body + '6304' + crc16(body + '6304');
}
const QRIS_ENV_TES = {
  QRIS_GOPAY: qrisStatisTes('GO-JEK TES'),
  QRIS_SHOPEE: qrisStatisTes('SHOPEE TES'),
};

const ADMIN_MDN = '088800000001';
const USER_MDN = '088800000002';
const USER2_MDN = '088800000003';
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
    async getPaymentStatus() { return 'paid'; },
    async getPaymentStatusDetail() { return { status: 'paid', raw: { status: 'paid', token: '[disembunyikan]' } }; },
    async getRewardSummary() { return { points: 350, tier: 'Red Member' }; },
    async getHistory() { return { items: [{ id: '1', title: 'Unlimited 5G', subtitle: '28 Hari', date: '2026-12-14', amount: 40000, status: 'success', type: 'paket' }] }; },
    async getRewards() { return { points: 350, tier: 'Red', categories: [{ id: 1, name: 'Paket' }], items: [{ id: 9, name: 'Kuota 4GB', points: 35, category: 'Paket', image: null, available: true }], page: 1, pageSize: 12, total: 1, totalPages: 1 }; },
    async getRewardDetail(session, id) { return { id, name: 'Kuota 4GB', points: 35, category: 'Paket', available: true, eligible: true, reason: null, description: 'Desc', terms: '', instruction: '', pointsBalance: 350 }; },
    async redeemReward() { return { success: true, message: 'Berhasil', pointsRemaining: 315, vouchers: [] }; },
    async getDailyCheckIn() { return { canClaim: true, claimedToday: false, active: true, day: 1, nextPoints: 50, message: 'Belum', days: [{ day: 1, points: 50, checked: false, current: true, rewardName: null }] }; },
    async claimDailyCheckIn() { return { success: true, message: 'Check-in berhasil. +50 poin.', pointsAwarded: 50, pointsRemaining: 400, daily: { canClaim: false, claimedToday: true, days: [] } }; },
  };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkael-paket-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startServer(t, options = {}) {
  const dir = tempDir(t);
  const server = createServer({
    smartfren: stubSmartfren(),
    sessionSecret: SECRET,
    adminMdn: ADMIN_MDN,
    ordersFile: path.join(dir, 'orders.json'),
    qrisAdminImage: path.join(dir, 'qris-admin.png'),
    skuStoreFile: path.join(dir, 'sku-overrides.json'),
    qrisEnv: QRIS_ENV_TES,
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
  assert.match(html, /All SKU/);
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

test('katalog tamu: hot 8, unlimited terurut, SKU admin tersembunyi sampai 21 Des', async (t) => {
  const base = await startServer(t);
  const { status, data } = await api(base, '/api/catalog');
  assert.equal(status, 200);
  assert.equal(data.isAdmin, false);
  assert.equal(data.adminFee, 5000);
  assert.equal(data.hot.length, 8);
  assert.deepEqual(data.hot.map((p) => p.hotRank), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(data.unlimited.length >= 20);
  const prices = data.unlimited.map((p) => p.price);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
  // SKU khusus admin disembunyikan dari tamu sampai tes ulang 21 Des 2026.
  const adminSku = data.unlimited.find((p) => p.code === ADMIN_SKU);
  assert.equal(adminSku, undefined, 'SKU khusus admin harus tersembunyi di katalog tamu');
  // Paket reguler tidak punya biaya admin.
  assert.ok(data.unlimited.filter((p) => !p.adminOnly).every((p) => p.adminFee === null));
});

test('non-admin: SKU admin tersembunyi, beli terkunci biaya admin, SKU manual tetap admin', async (t) => {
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
  assert.equal(detail.status, 200); // deep-link detail terbuka, katalog tetap sembunyi
  assert.equal(detail.data.package.adminOnly, true);
  assert.ok(detail.data.package.adminFee > 0);

  // Paket reguler: potong pulsa tetap khusus admin.
  const pulsa = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: 'NS8GB1D' },
  });
  assert.equal(pulsa.status, 403);
  assert.match(pulsa.data.error, /admin/i);

  // Paket khusus admin tanpa persetujuan biaya admin: 403 pesan jelas.
  const pulsaAdminSku = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(pulsaAdminSku.status, 403);
  assert.match(pulsaAdminSku.data.error, /biaya admin/i);
  assert.match(pulsaAdminSku.data.error, /unlimitedpaket_bot/);

  const manual = await api(base, '/api/admin/sku', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(manual.status, 403);

  // QRIS Smartfren tidak boleh membypass biaya admin.
  const qrisAdminSku = await api(base, '/api/buy/qris', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(qrisAdminSku.status, 403);
  assert.match(qrisAdminSku.data.error, /biaya admin/i);

  // Non-admin bayar digital lewat admin: QRIS paket terkunci sampai
  // order digital disetujui (diuji lengkap di tes bayar digital markup).
  const qris = await api(base, '/api/buy/qris', cookie, {
    method: 'POST',
    body: { code: 'NS8GB1D' },
  });
  assert.equal(qris.status, 403);
  assert.match(qris.data.error, /bayar digital/i);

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
  assert.equal(detail.data.package.adminOnly, true);
  assert.equal(detail.data.package.adminFee, 5000);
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

test('tanpa login: me dan beli ditolak 401, detail paket boleh dibaca tamu', async (t) => {
  const base = await startServer(t);
  assert.equal((await api(base, '/api/me')).status, 401);
  assert.equal(
    (await api(base, '/api/buy/qris', null, { method: 'POST', body: { code: 'NS8GB1D' } })).status,
    401,
  );
  assert.equal(
    (await api(base, '/api/buy/pulsa', null, { method: 'POST', body: { code: 'NS8GB1D' } })).status,
    401,
  );
  assert.equal(
    (await api(base, '/api/admin-fee/order', null, { method: 'POST', body: { code: ADMIN_SKU } })).status,
    401,
  );
  const detail = await api(base, '/api/package/NS8GB1D');
  assert.equal(detail.status, 200);
  assert.equal(detail.data.loggedIn, false);
  assert.equal(detail.data.isAdmin, false);
  assert.equal(detail.data.balance, null);
  assert.equal(detail.data.package.code, 'NS8GB1D');
  // Tamu hanya data katalog: tidak ada sesi Smartfren untuk harga live.
  assert.equal(detail.data.package.priceSource, 'catalog');
});

test('tamu: deep-link detail paket khusus admin terbuka, kode asing 404', async (t) => {
  const base = await startServer(t);
  const detail = await api(base, '/api/package/' + ADMIN_SKU);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.package.adminOnly, true);
  assert.equal((await api(base, '/api/package/KODEASING123')).status, 404);
});

test('homepage dan deep link /?code= memuat hero, logo, dan katalog tamu', async (t) => {
  const base = await startServer(t);
  for (const path of ['/', '/?code=' + ADMIN_SKU]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /\/logo\.png/);
    assert.match(html, /Tembak Paket Smartfren/);
    assert.match(html, /PAKET SMARTFREN/);
    assert.match(html, /id="katalog"/);
    assert.match(html, /id="cara-beli"/);
    assert.match(html, /t\.me\/unlimitedpaket_bot/);
  }
  const logo = await fetch(base + '/logo.png');
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get('content-type') || '', /image\/png/);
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

test('biaya admin: buat order, duplikat tidak dibuat, status hanya pemilik', async (t) => {
  const base = await startServer(t);
  const { cookie } = await login(base, USER_MDN);

  const created = await api(base, '/api/admin-fee/order', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(created.status, 200);
  assert.match(created.data.orderId, /^AP-[A-HJ-KM-NP-Z2-9]{6}$/);
  assert.equal(created.data.sku, ADMIN_SKU);
  assert.equal(created.data.fee, 5000);
  assert.equal(created.data.status, 'pending_proof');
  assert.equal(created.data.qrisImageUrl, '/qris-admin.png');
  assert.equal(created.data.botUsername, '@unlimitedpaket_bot');
  assert.ok(created.data.expiresAt);

  // Order aktif yang sama dikembalikan, tidak buat duplikat.
  const again = await api(base, '/api/admin-fee/order', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.orderId, created.data.orderId);

  const status = await api(base, '/api/admin-fee/order/' + created.data.orderId, cookie);
  assert.equal(status.status, 200);
  assert.equal(status.data.status, 'pending_proof');

  // Pengguna lain tidak bisa melihat order ini.
  const { cookie: otherCookie } = await login(base, USER2_MDN);
  const otherStatus = await api(
    base,
    '/api/admin-fee/order/' + created.data.orderId,
    otherCookie,
  );
  assert.equal(otherStatus.status, 404);

  // Paket reguler dan kode tidak dikenal ditolak.
  const regular = await api(base, '/api/admin-fee/order', cookie, {
    method: 'POST',
    body: { code: 'NS8GB1D' },
  });
  assert.equal(regular.status, 400);
  const unknown = await api(base, '/api/admin-fee/order', cookie, {
    method: 'POST',
    body: { code: 'TIDAKADA123' },
  });
  assert.equal(unknown.status, 404);

  // Admin tidak perlu order biaya admin; tanpa login ditolak.
  const { cookie: adminCookie } = await login(base, ADMIN_MDN);
  const adminOrder = await api(base, '/api/admin-fee/order', adminCookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(adminOrder.status, 400);
  const guest = await api(base, '/api/admin-fee/order', null, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(guest.status, 401);
});

test('biaya admin: approved bisa potong pulsa sekali lalu used; rejected/expired tetap 403', async (t) => {
  const dir = tempDir(t);
  const ordersFile = path.join(dir, 'orders.json');
  const base = await startServer(t, { ordersFile });
  const orders = createOrdersStore({ file: ordersFile });
  const { cookie } = await login(base, USER_MDN);

  // Buat order lewat API, setujui lewat store (seperti bot owner).
  const created = await api(base, '/api/admin-fee/order', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  const orderId = created.data.orderId;
  orders.update(orderId, {
    status: 'approved',
    decidedAt: new Date().toISOString(),
    telegramChatId: 998877,
    telegramUserId: 665544,
  });

  const buy = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(buy.status, 200);
  assert.equal(buy.data.ok, true);
  assert.equal(orders.get(orderId).status, 'used');
  assert.ok(orders.get(orderId).usedAt);

  // Sekali pakai: beli lagi tanpa persetujuan baru ditolak.
  const buyAgain = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(buyAgain.status, 403);
  assert.match(buyAgain.data.error, /biaya admin/i);

  // Order baru yang ditolak owner tetap tidak bisa beli.
  const second = await api(base, '/api/admin-fee/order', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.notEqual(second.data.orderId, orderId);
  orders.update(second.data.orderId, { status: 'rejected' });
  const buyRejected = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(buyRejected.status, 403);

  // Order kedaluwarsa (dibuat 3 jam lalu, belum kirim bukti) tetap 403
  // dan statusnya terbaca expired.
  const pastStore = createOrdersStore({
    file: ordersFile,
    now: () => Date.now() - 3 * 60 * 60 * 1000,
  });
  const stale = pastStore.create({
    mdn: realSmartfren.normalizeMdn(USER_MDN),
    sku: ADMIN_SKU,
    fee: 5000,
  });
  const staleStatus = await api(base, '/api/admin-fee/order/' + stale.id, cookie);
  assert.equal(staleStatus.status, 200);
  assert.equal(staleStatus.data.status, 'expired');
  const buyExpired = await api(base, '/api/buy/pulsa', cookie, {
    method: 'POST',
    body: { code: ADMIN_SKU },
  });
  assert.equal(buyExpired.status, 403);
});

test('qris-admin.png: 404 jelas bila belum dipasang, 200 bila file ada', async (t) => {
  const base = await startServer(t);
  const missing = await api(base, '/qris-admin.png');
  assert.equal(missing.status, 404);
  assert.match(missing.data.error, /belum dipasang/i);

  const dir = tempDir(t);
  const imagePath = path.join(dir, 'qris-admin.png');
  // PNG 1x1 transparan untuk tes (bukan gambar QRIS asli).
  fs.writeFileSync(
    imagePath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const base2 = await startServer(t, { qrisAdminImage: imagePath });
  const res = await fetch(base2 + '/qris-admin.png');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /image\/png/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.ok(bytes.length > 0);
});

test('bayar digital markup: QRIS dinamis nominal unik, terkunci sampai approved bot', async (t) => {
  const dir = tempDir(t);
  const ordersFile = path.join(dir, 'orders.json');
  const base = await startServer(t, { ordersFile });
  const { cookie } = await login(base, USER_MDN);

  // QRIS paket langsung ditolak sebelum order digital disetujui.
  const locked = await api(base, '/api/buy/qris', cookie, {
    method: 'POST', body: { code: 'NS8GB1D' },
  });
  assert.equal(locked.status, 403);

  // Tanpa pilihan merchant padahal dua-duanya aktif: ditolak jelas.
  const noMerchant = await api(base, '/api/digital/order', cookie, {
    method: 'POST', body: { code: 'NS8GB1D' },
  });
  assert.equal(noMerchant.status, 400);
  assert.match(noMerchant.data.error, /Pilih dulu/);

  const created = await api(base, '/api/digital/order', cookie, {
    method: 'POST', body: { code: 'NS8GB1D', merchant: 'gopay' },
  });
  assert.equal(created.status, 200);
  assert.match(created.data.orderId, /^AP-/);
  assert.equal(created.data.markup, 1500);
  assert.equal(created.data.total, created.data.basePrice + 1500);
  assert.equal(created.data.merchant, 'gopay');
  assert.equal(created.data.merchantLabel, 'GoPay');
  assert.ok(created.data.payAmount > created.data.total);
  assert.ok(created.data.payAmount <= created.data.total + 99);
  assert.equal(created.data.uniqueCode, created.data.payAmount - created.data.total);
  assert.equal(created.data.status, 'pending_proof');
  assert.match(created.data.qrImage, /^data:image\/png;base64,/);
  assert.equal(created.data.qrisImageUrl, undefined); // bukan QR statis admin
  const berlakuMs = Date.parse(created.data.expiresAt) - Date.now();
  assert.ok(berlakuMs > 14 * 60 * 1000 && berlakuMs <= 15 * 60 * 1000, 'berlaku 15 menit');

  // Pengguna lain paket sama: nominal unik tidak bentrok.
  const { cookie: otherCookie } = await login(base, USER2_MDN);
  const other = await api(base, '/api/digital/order', otherCookie, {
    method: 'POST', body: { code: 'NS8GB1D', merchant: 'shopee' },
  });
  assert.equal(other.status, 200);
  assert.notEqual(other.data.payAmount, created.data.payAmount);

  // Paket khusus admin tidak ikut markup; alur biaya admin lama.
  const adminOnly = await api(base, '/api/digital/order', cookie, {
    method: 'POST', body: { code: ADMIN_SKU, merchant: 'gopay' },
  });
  assert.equal(adminOnly.status, 400);

  // Tidak ada jalur approve dari web: endpoint approve tidak ada dan
  // status tidak berubah karenanya.
  const orders = createOrdersStore({ file: ordersFile });
  const approveAttempt = await api(
    base, '/api/digital/order/' + created.data.orderId + '/approve', cookie,
    { method: 'POST', body: { status: 'approved' } },
  );
  assert.equal(approveAttempt.status, 404);
  assert.equal(orders.get(created.data.orderId).status, 'pending_proof');
  assert.equal(orders.get(created.data.orderId).payAmount, created.data.payAmount);
  assert.equal(orders.get(created.data.orderId).merchant, 'gopay');

  // Admin menyetujui lewat store bersama (bot memakai file yang sama);
  // polling status web langsung membaca approved tanpa gambar QR.
  orders.update(created.data.orderId, { status: 'approved' });
  const status = await api(base, '/api/digital/order/' + created.data.orderId + '?qr=0', cookie);
  assert.equal(status.data.status, 'approved');
  assert.equal(status.data.qrImage, null);
  assert.equal(status.data.payAmount, created.data.payAmount);

  const qris = await api(base, '/api/buy/qris', cookie, {
    method: 'POST', body: { code: 'NS8GB1D' },
  });
  assert.equal(qris.status, 200);
  assert.equal(orders.get(created.data.orderId).status, 'used');
});

test('bayar digital: env QRIS kosong = belum diaktifkan, tanpa fallback statis', async (t) => {
  const dir = tempDir(t);
  const ordersFile = path.join(dir, 'orders.json');
  const base = await startServer(t, { ordersFile, qrisEnv: {} });
  const { cookie } = await login(base, USER_MDN);
  const created = await api(base, '/api/digital/order', cookie, {
    method: 'POST', body: { code: 'NS8GB1D', merchant: 'gopay' },
  });
  assert.equal(created.status, 503);
  assert.match(created.data.error, /belum diaktifkan/);
  assert.ok(!JSON.stringify(created.data).includes('qris-admin'));
  assert.equal(createOrdersStore({ file: ordersFile }).all().length, 0);
});

test('Tanya AI: belum aktif tanpa key, aktif dengan mock Arkael AI', async (t) => {
  const off = await startServer(t, { arkaelAiApiKey: '' });
  const r1 = await api(off, '/api/ai/chat', null, { method: 'POST', body: { message: 'cara beli XL' } });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.enabled, false);
  let seen = null;
  const on = await startServer(t, {
    arkaelAiApiKey: 'kunci-tes-ai',
    aiFetch: async (url, opts) => {
      seen = { url, body: JSON.parse(opts.body), auth: opts.headers.Authorization };
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Login OTP XL lalu pilih paket.' } }] }) };
    },
  });
  const r2 = await api(on, '/api/ai/chat', null, { method: 'POST', body: { message: 'cara beli XL' } });
  assert.equal(r2.status, 200);
  assert.match(r2.data.reply, /Login OTP XL/);
  assert.equal(seen.url, 'https://arkaelai.us.ci/v1/chat/completions');
  assert.equal(seen.body.model, 'arkael-ai');
  assert.match(seen.body.messages[0].content, /TIDAK boleh menyetujui pembayaran/);
});

test('halaman /mysf khusus admin: tamu dan user biasa tidak menerima deeplink', async (t) => {
  const base = await startServer(t);
  const path = '/mysf/' + ADMIN_SKU;

  const guest = await fetch(base + path);
  assert.equal(guest.status, 401);
  assert.ok(!(await guest.text()).includes('mysf.id'));

  const user = await login(base, USER_MDN);
  const userRes = await fetch(base + path, { headers: { Cookie: user.cookie } });
  assert.equal(userRes.status, 403);
  assert.ok(!(await userRes.text()).includes('mysf.id'));

  const admin = await login(base, ADMIN_MDN);
  const adminRes = await fetch(base + path, { headers: { Cookie: admin.cookie } });
  assert.equal(adminRes.status, 200);
  const html = await adminRes.text();
  assert.ok(html.includes('https://mysf.id/buy:internet:volume:' + ADMIN_SKU));
  assert.match(html, /Buka di mySF/);
});
