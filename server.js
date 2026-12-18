'use strict';

/**
 * Arkael Paket — web jualan paket Smartfren (arkaelpaket.us.ci).
 * Node >= 18, CommonJS, tanpa dependensi npm.
 *
 * Mekanisme: login OTP nomor Smartfren, katalog 196 SKU, checkout
 * potong pulsa / QRIS Smartfren (Paggr). Inti API di smartfren.js,
 * katalog di catalog.js + skus.json.
 *
 * Aturan admin (owner): admin dikenali dari env ADMIN_MDN.
 * Hanya admin yang boleh potong pulsa bebas dan input kode SKU manual.
 * SKU di ADMIN_ONLY_SKUS terlihat oleh semua dengan label Khusus Admin,
 * tetapi pembeliannya terkunci: pengguna non-admin harus membayar biaya
 * admin (env ADMIN_FEE, default Rp5.000) ke QRIS merchant owner, mengirim
 * screenshot bukti + kode order ke bot Telegram @unlimitedpaket_bot, dan
 * disetujui owner di bot. Setelah disetujui, pengguna boleh beli paket
 * itu satu kali dengan potong pulsa dari nomornya sendiri. Order biaya
 * admin disimpan bersama bot lewat orders.js (env ORDERS_FILE).
 * Penegakan di server; frontend hanya menampilkan alurnya.
 */

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const defaultSmartfren = require('./smartfren');
const catalog = require('./catalog');
const { createOrdersStore } = require('./orders');
const { createSkuStore, applyOverrides, cleanSku } = require('./sku-store');
const { createStats, statsPage, wibDay } = require('./stats');
const { createXlWeb } = require('./xl-web');
const { createQrisDyn, issueDigitalOrder, digitalOrderView } = require('./qrisdyn');

/** SKU khusus admin: terlihat semua, beli terkunci biaya admin. */
const ADMIN_ONLY_SKUS = ['UNL40K28D5G_CLM', 'UNL45K28D5G_CLM', 'UNL50K28D5G_CLM', 'UNL55K28D5G_CLM', 'UNL60K28D5G_CLM', 'UNL65K28D5G_CLM', 'UNL70K28D5G_CLM', 'UNL75K28D5G_CLM', 'UNL80K28D5G_CLM', 'UNL85K28D5G_CLM', 'UNL90K28D5G_CLM'];

/** Biaya admin default untuk paket khusus admin (env ADMIN_FEE). */
const DEFAULT_ADMIN_FEE = 5000;

/** Markup bayar digital (QRIS/e-wallet lewat admin), env DIGITAL_MARKUP. */
const DEFAULT_DIGITAL_MARKUP = 1500;

/** Bot Telegram tempat pengguna mengirim screenshot bukti biaya admin. */
const BOT_USERNAME = '@unlimitedpaket_bot';
const BOT_URL = 'https://t.me/unlimitedpaket_bot';

const COOKIE_NAME = 'arkael_paket_session';
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60; // 7 hari
const BODY_LIMIT = 16 * 1024;
const OTP_LIMIT = 3;
const OTP_WINDOW_MS = 10 * 60 * 1000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/* ---------------- sesi terenkripsi (cookie) ---------------- */

function sessionKey(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function encryptSession(session, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sessionKey(secret), iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(session), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join('.');
}

function decryptSession(value, secret) {
  try {
    const parts = String(value || '').split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const data = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', sessionKey(secret), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    const session = JSON.parse(plain);
    if (!session || typeof session !== 'object' || !session.sessionId || !session.mdn) return null;
    return session;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

function isHttps(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https' || Boolean(req.socket && req.socket.encrypted);
}

function sessionCookieHeader(req, value, maxAge) {
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps(req)) attrs.push('Secure');
  return attrs.join('; ');
}

/* ---------------- katalog + aturan admin ---------------- */

function isAdminOnlyCode(code) {
  const wanted = String(code || '').trim().toUpperCase();
  return ADMIN_ONLY_SKUS.some((sku) => sku.toUpperCase() === wanted);
}

function isAdminMdn(mdn, adminMdn, smartfren) {
  if (!adminMdn || !mdn) return false;
  if (!smartfren.validateMdn(adminMdn)) return false;
  return smartfren.normalizeMdn(mdn) === smartfren.normalizeMdn(adminMdn);
}

function publicSku(sku, adminFee) {
  const adminOnly = isAdminOnlyCode(sku.code);
  return {
    code: sku.code,
    name: sku.name,
    category: sku.category || '',
    subcategory: sku.subcategory || '',
    price: Number(sku.price) || 0,
    validity: sku.validity || '',
    quota: sku.quota || '',
    recurring: Boolean(sku.recurring),
    hotRank: Number(sku.hotRank) || 0,
    canPayPulsa: catalog.canPayPulsa(sku),
    adminOnly,
    adminFee: adminOnly
      ? Number(adminFee) > 0
        ? Number(adminFee)
        : DEFAULT_ADMIN_FEE
      : null,
    // Bayar digital lewat admin: harga asli + markup. Paket khusus admin
    // (Unlimited) TIDAK ikut markup ini; biayanya tetap adminFee di atas.
    digitalMarkup: adminOnly ? null : DEFAULT_DIGITAL_MARKUP,
    digitalTotal: adminOnly ? null : (Number(sku.price) || 0) + DEFAULT_DIGITAL_MARKUP,
  };
}

/**
 * Semua paket yang bisa dibeli terlihat oleh semua (tamu + pengguna),
 * termasuk SKU khusus admin yang berlabel adminOnly + info biaya admin.
 * Yang terkunci adalah pembeliannya, bukan visibilitasnya.
 */
const HIDDEN_UNTIL = Date.parse('2026-12-21T00:00:00+07:00');
const HIDDEN_SKUS = ['UNL40K28D5G_CLM'];
function isHiddenCode(code) {
  return Date.now() < HIDDEN_UNTIL && HIDDEN_SKUS.includes(String(code || '').trim().toUpperCase());
}
function visibleSkus(isAdmin, all = catalog.all()) {
  return isAdmin ? all : all.filter((sku) => !isHiddenCode(sku.code));
}

function hotFrom(visible) {
  return visible
    .filter((sku) => Number(sku.hotRank) > 0)
    .sort((a, b) => Number(a.hotRank) - Number(b.hotRank));
}

function unlimitedFrom(visible) {
  // visible sudah urut harga naik dari catalog.all()
  return visible.filter(
    (sku) =>
      String(sku.name || '').toLowerCase().includes('unlimited') ||
      String(sku.subcategory || '').toLowerCase() === 'unlimited',
  );
}

function categoriesFrom(visible) {
  const byCategory = new Map();
  for (const sku of visible) {
    const cat = sku.category || '';
    if (!byCategory.has(cat)) byCategory.set(cat, new Map());
    const subs = byCategory.get(cat);
    const sub = sku.subcategory || '';
    subs.set(sub, (subs.get(sub) || 0) + 1);
  }
  return [...byCategory.entries()]
    .map(([name, subs]) => ({
      name,
      count: [...subs.values()].reduce((a, b) => a + b, 0),
      subcategories: [...subs.entries()]
        .map(([subName, count]) => ({ name: subName, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'id')),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'id'));
}

function searchVisible(visible, keyword) {
  const needle = String(keyword || '').trim().toLowerCase();
  if (!needle) return [];
  return visible.filter((sku) =>
    [sku.name, sku.code, sku.category, sku.subcategory].some((field) =>
      String(field || '').toLowerCase().includes(needle),
    ),
  );
}

/* ---------------- server ---------------- */

function createServer(options = {}) {
  const smartfren = options.smartfren || defaultSmartfren;
  const adminMdn = options.adminMdn !== undefined ? options.adminMdn : process.env.ADMIN_MDN || '';
  const adminFee =
    Number(options.adminFee ?? process.env.ADMIN_FEE) > 0
      ? Number(options.adminFee ?? process.env.ADMIN_FEE)
      : DEFAULT_ADMIN_FEE;
  const digitalMarkup =
    Number(options.digitalMarkup ?? process.env.DIGITAL_MARKUP) > 0
      ? Number(options.digitalMarkup ?? process.env.DIGITAL_MARKUP)
      : DEFAULT_DIGITAL_MARKUP;
  const orders = options.orders || createOrdersStore({ file: options.ordersFile });
  const skuStore = options.skuStore || createSkuStore({ file: options.skuStoreFile });
  /* Statistik trafik domain ini saja (layanan terpisah dari Clipper+AI). */
  const webStats = createStats({
    domains: ['arkaelpaket.us.ci'],
    file: options.statsFile || process.env.STATS_FILE || undefined,
  });
  function effectiveSkus() {
    return applyOverrides(catalog.all(), skuStore.data())
      .filter((sku) => catalog.isBuyable(sku))
      .sort((a, b) => a.price - b.price || String(a.name).localeCompare(String(b.name), 'id'));
  }
  function effectiveByCode(code) {
    const wanted = String(code || '').trim().toUpperCase();
    return effectiveSkus().find((sku) => String(sku.code).toUpperCase() === wanted) || null;
  }
  const rawQrisImage =
    options.qrisAdminImage ||
    process.env.QRIS_ADMIN_IMAGE ||
    path.join(__dirname, 'data', 'qris-admin.png');
  const qrisAdminImagePath = path.isAbsolute(rawQrisImage)
    ? rawQrisImage
    : path.join(__dirname, rawQrisImage);
  let sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || '';
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(32).toString('hex');
    console.warn('SESSION_SECRET belum diisi; memakai kunci sementara (sesi hilang saat restart).');
  }

  // QRIS dinamis bayar digital: merchant GoPay/ShopeePay dari env
  // QRIS_GOPAY/QRIS_SHOPEE (QRIS_STATIC lama dikenali). Env kosong =
  // bayar digital belum diaktifkan, tanpa fallback QR statis.
  const qrisDyn = options.qrisDyn || createQrisDyn({ env: options.qrisEnv || process.env });
  const xlWeb = createXlWeb({ secret: sessionSecret, orders, digitalMarkup, qrisDyn, botUsername: BOT_USERNAME, botUrl: BOT_URL });
  const otpHits = new Map(); // "mdn|ip" -> [timestamp]
  const aiHits = new Map(); // ip -> [timestamp] rate limit Tanya AI
  const buyLocks = new Set(); // mdn yang sedang proses beli

  function clientIp(req) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return forwarded || (req.socket && req.socket.remoteAddress) || '';
  }

  function sendJson(res, status, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    });
    res.end(body);
  }

  function sendError(res, status, message, extraHeaders, extra) {
    sendJson(res, status, { ok: false, error: message, ...(extra || {}) }, extraHeaders);
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > BODY_LIMIT) {
          reject(Object.assign(new Error('Data terlalu besar.'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) return resolve({});
        try {
          const parsed = JSON.parse(text);
          resolve(parsed && typeof parsed === 'object' ? parsed : {});
        } catch {
          reject(Object.assign(new Error('Format data tidak valid.'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  function readSession(req) {
    const cookies = parseCookies(req);
    return decryptSession(cookies[COOKIE_NAME], sessionSecret);
  }

  /**
   * Ambil sesi login + refresh otomatis bila hampir kedaluwarsa.
   * Mengembalikan { session, isAdmin, cookieHeader|null } atau null.
   */
  async function requireAuth(req) {
    const session = readSession(req);
    if (!session) return null;
    let current = session;
    let cookieHeader = null;
    const nowSec = Math.floor(Date.now() / 1000);
    const exp = Number(session.sessionExp) || 0;
    if (session.refreshToken && exp - nowSec < 120) {
      try {
        const refreshed = await smartfren.refreshAuth(session.refreshToken, session.mdn);
        current = {
          mdn: refreshed.mdn || session.mdn,
          refreshToken: refreshed.refreshToken || session.refreshToken,
          sessionId: refreshed.sessionId,
          sessionExp: refreshed.sessionExp,
        };
        cookieHeader = sessionCookieHeader(
          req,
          encryptSession(current, sessionSecret),
          COOKIE_MAX_AGE,
        );
      } catch {
        return null; // sesi benar-benar berakhir
      }
    }
    return {
      session: current,
      isAdmin: isAdminMdn(current.mdn, adminMdn, smartfren),
      cookieHeader,
    };
  }

  function authHeaders(auth) {
    return auth && auth.cookieHeader ? { 'Set-Cookie': auth.cookieHeader } : {};
  }

  /**
   * Selesaikan paket katalog yang akan ditampilkan. SKU khusus admin
   * sekarang terlihat oleh semua; pembelian tetap terkunci biaya admin
   * (ditegakkan di handler beli). Kode di luar katalog hanya boleh lewat
   * jalur manual admin.
   */
  function resolveCatalogSku(code) { return effectiveByCode(code); }

  /**
   * Detail paket: harga live dari server, fallback harga katalog + flag.
   * auth boleh null (tamu): detail live butuh sesi Smartfren, jadi tamu
   * hanya mendapat data katalog. Beli/order tetap wajib login.
   */
  async function packageDetail(auth, code, catalogSku) {
    let live = null;
    try {
      if (auth) live = await smartfren.getPackageDetail(auth.session.sessionId, code);
    } catch (err) {
      console.log(`[package-detail] code=${code} live gagal: ${(err && err.message) || err}`);
      live = null;
    }
    if (!live && !catalogSku) {
      throw Object.assign(new Error(`Paket dengan kode ${code} tidak ditemukan.`), { status: 404 });
    }
    const base = catalogSku ? publicSku(catalogSku, adminFee) : null;
    const price = live ? Number(live.price) || 0 : base.price;
    const detailCode = (live && live.code) || (base && base.code) || code;
    const detailName = (live && live.name) || (base && base.name) || code;
    const detailSubcategory = (base && base.subcategory) || (live && live.subcategory) || '';
    const isUnlimited =
      /unlimited/i.test(String(detailName)) ||
      String(detailSubcategory).toLowerCase() === 'unlimited';
    return {
      code: detailCode,
      name: detailName,
      category: (base && base.category) || (live && live.category) || '',
      subcategory: detailSubcategory,
      // Deeplink mySF KHUSUS ADMIN: user biasa/tamu tidak menerima tautan
      // ini sama sekali karena bisa bypass biaya admin.
      mysfUrl:
        auth && auth.isAdmin && isUnlimited
          ? 'https://mysf.id/buy:internet:volume:' + encodeURIComponent(detailCode)
          : null,
      price,
      catalogPrice: base ? base.price : price,
      priceSource: live ? 'live' : 'catalog',
      validity: (live && live.validity) || (base && base.validity) || '',
      quota: (live && live.quota) || (base && base.quota) || '',
      description: live && typeof live.description === 'string' ? live.description : '',
      benefits:
        live && Array.isArray(live.benefits)
          ? live.benefits
              .filter(
                (benefit) =>
                  benefit &&
                  typeof benefit.label === 'string' &&
                  typeof benefit.value === 'string' &&
                  benefit.label &&
                  benefit.value,
              )
              .slice(0, 6)
              .map((benefit) => ({ label: benefit.label, value: benefit.value }))
          : [],
      tncUrl:
        live && typeof live.tncUrl === 'string' && /^https?:\/\//i.test(live.tncUrl)
          ? live.tncUrl
          : null,
      recurring: Boolean((live && live.recurring) || (catalogSku && catalogSku.recurring)),
      canPayPulsa: base ? base.canPayPulsa : true,
      adminOnly: isAdminOnlyCode(code),
      adminFee: isAdminOnlyCode(code) ? adminFee : null,
      productType: (live && live.productType) || 'PACKAGE',
    };
  }

  /**
   * Halaman perantara Buka di mySF untuk tombol bot Telegram.
   * Deeplink mysf.id adalah App Link Android: server mysf.id membalas
   * 404 untuk jalur web-nya, jadi tombol URL Telegram (browser bawaan
   * Telegram) kena 404, sedangkan klik anchor dari web ini memicu App
   * Link ke aplikasi mySF. Halaman ini menyajikan anchor yang sama
   * persis seperti detail paket web.
   * KHUSUS ADMIN: tamu/user biasa tidak menerima deeplink sama sekali
   * (bisa bypass biaya admin), hanya pesan login/penolakan.
   */
  async function handleMysfPage(req, res, code) {
    const page = (status, title, inner) => {
      const body =
        '<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>' + title + ' — Arkael Paket</title></head>' +
        '<body style="font-family:system-ui,sans-serif;margin:0;padding:24px;text-align:center">' +
        inner +
        '</body></html>';
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const auth = await requireAuth(req).catch(() => null);
    if (!auth) {
      return page(401, 'Masuk dulu',
        '<p>Masuk dulu sebagai admin di Arkael Paket, lalu tekan tombol Buka di mySF dari bot lagi.</p>' +
        '<p><a href="/">Buka Arkael Paket</a></p>');
    }
    if (!auth.isAdmin) {
      return page(403, 'Khusus admin', '<p>Halaman ini khusus admin.</p>');
    }
    const sku = effectiveByCode(code);
    const isUnlimited = Boolean(sku) && (
      /unlimited/i.test(String(sku.name || '')) ||
      String(sku.subcategory || '').toLowerCase() === 'unlimited'
    );
    if (!isUnlimited) {
      return page(404, 'Paket tidak ditemukan', '<p>Paket tidak ditemukan.</p>');
    }
    const deeplink = 'https://mysf.id/buy:internet:volume:' + encodeURIComponent(sku.code);
    return page(200, 'Buka di mySF',
      '<p>Tekan tombol di bawah untuk membuka detail paket ini di aplikasi mySF.</p>' +
      '<p><a href="' + deeplink + '" target="_blank" rel="noopener" ' +
      'style="display:inline-block;padding:14px 28px;border-radius:999px;background:#6d28d9;color:#fff;text-decoration:none;font-weight:700">Buka di mySF</a></p>');
  }

  async function accountOf(auth) {
    return smartfren.getAccount(auth.session.sessionId, auth.session.mdn);
  }

  function friendlyBuyError(err, isAdmin) {
    const message = (err && err.message) || 'Pembelian gagal.';
    if (/ER\s*10|tidak tersedia/i.test(message)) {
      return isAdmin
        ? 'QRIS Smartfren menolak paket ini (ER 10), kemungkinan paket ini tidak bisa dibayar QRIS. Coba bayar potong pulsa.'
        : 'QRIS Smartfren menolak paket ini (ER 10), kemungkinan paket ini tidak bisa dibayar QRIS.';
    }
    return message;
  }

  /* -------- handler API -------- */

  async function handleOtp(req, res) {
    const body = await readJsonBody(req);
    const mdnRaw = String(body.mdn || '');
    if (!smartfren.validateMdn(mdnRaw)) {
      return sendError(res, 400, 'Nomor Smartfren tidak valid. Contoh: 0888xxxxxxx.');
    }
    const mdn = smartfren.normalizeMdn(mdnRaw);
    const key = `${mdn}|${clientIp(req)}`;
    const now = Date.now();
    const hits = (otpHits.get(key) || []).filter((t) => now - t < OTP_WINDOW_MS);
    if (hits.length >= OTP_LIMIT) {
      return sendError(res, 429, 'Terlalu sering minta OTP. Coba lagi dalam 10 menit.');
    }
    hits.push(now);
    otpHits.set(key, hits);
    await smartfren.requestOtp(mdn);
    sendJson(res, 200, { ok: true, message: 'Kode OTP dikirim ke nomor kamu.' });
  }

  async function handleVerify(req, res) {
    const body = await readJsonBody(req);
    const mdnRaw = String(body.mdn || '');
    const otp = String(body.otp || '').trim();
    if (!smartfren.validateMdn(mdnRaw)) {
      return sendError(res, 400, 'Nomor Smartfren tidak valid.');
    }
    if (!/^\d{4,8}$/.test(otp)) {
      return sendError(res, 400, 'Kode OTP harus 4-8 digit angka.');
    }
    const login = await smartfren.verifyOtp(mdnRaw, otp);
    const session = {
      mdn: smartfren.normalizeMdn(login.mdn || mdnRaw),
      refreshToken: login.refreshToken,
      sessionId: login.sessionId,
      sessionExp: login.sessionExp,
    };
    const cookie = sessionCookieHeader(
      req,
      encryptSession(session, sessionSecret),
      COOKIE_MAX_AGE,
    );
    sendJson(
      res,
      200,
      { ok: true, mdn: session.mdn, isAdmin: isAdminMdn(session.mdn, adminMdn, smartfren) },
      { 'Set-Cookie': cookie },
    );
  }

  function handleLogout(req, res) {
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookieHeader(req, '', 0) });
  }

  async function handleMe(req, res) {
    const auth = await requireAuth(req);
    if (!auth) {
      return sendError(res, 401, 'Sesi berakhir. Masuk lagi dengan OTP.', {
        'Set-Cookie': sessionCookieHeader(req, '', 0),
      });
    }
    const [account, activePlan, points, history] = await Promise.all([
      accountOf(auth),
      smartfren.getActivePlan(auth.session.sessionId).catch(() => ({ packages: [], benefits: [] })),
      smartfren.getRewardSummary ? smartfren.getRewardSummary(auth.session.sessionId).catch(() => null) : null,
      smartfren.getHistory ? smartfren.getHistory(auth.session.sessionId).catch(() => null) : null,
    ]);
    const visible = visibleSkus(auth.isAdmin, effectiveSkus());
    const recommended = [...hotFrom(visible), ...unlimitedFrom(visible)]
      .filter((sku, i, arr) => arr.findIndex((x) => x.code === sku.code) === i).slice(0, 6)
      .map((sku) => publicSku(sku, adminFee));
    sendJson(
      res,
      200,
      {
        ok: true,
        mdn: smartfren.normalizeMdn(auth.session.mdn),
        isAdmin: auth.isAdmin,
        balance: account.balance,
        validUntil: account.validUntil,
        expDate: account.validUntil,
        statusLabel: account.statusLabel,
        offerName: account.offerName,
        activePlan,
        points,
        recommended,
        recentActivity: history ? history.items.slice(0, 5) : [],
      },
      authHeaders(auth),
    );
  }

  async function handleCatalog(req, res, url) {
    // Katalog boleh dilihat tanpa login. SKU khusus admin terlihat oleh
    // semua dengan label adminOnly + info biaya admin; pembeliannya yang
    // terkunci (lihat handler beli dan order biaya admin).
    const auth = await requireAuth(req).catch(() => null);
    const isAdmin = Boolean(auth && auth.isAdmin);
    const visible = visibleSkus(isAdmin, effectiveSkus());

    const q = url.searchParams.get('q') || '';
    const category = url.searchParams.get('category') || '';
    const subcategory = url.searchParams.get('subcategory');
    const page = Number(url.searchParams.get('page')) || 0;
    const perPage = Math.min(60, Math.max(1, Number(url.searchParams.get('perPage')) || 24));

    let items = visible;
    if (q.trim()) items = searchVisible(visible, q);
    else if (category) {
      items = visible.filter(
        (sku) =>
          sku.category === category &&
          (subcategory === null || (sku.subcategory || '') === subcategory),
      );
    }
    const paged = catalog.paginate(items, page, perPage);

    sendJson(
      res,
      200,
      {
        ok: true,
        isAdmin,
        adminFee,
        total: visible.length,
        hot: hotFrom(visible).map((sku) => publicSku(sku, adminFee)),
        unlimited: unlimitedFrom(visible).map((sku) => publicSku(sku, adminFee)),
        categories: categoriesFrom(visible),
        items: paged.items.map((sku) => publicSku(sku, adminFee)),
        page: paged.page,
        pages: paged.pages,
        itemsTotal: paged.total,
      },
      authHeaders(auth),
    );
  }

  async function handlePackageDetail(req, res, code) {
    // Detail boleh dibaca tamu (data katalog). Yang wajib login adalah
    // beli dan order biaya admin, bukan melihat paketnya.
    const auth = await requireAuth(req).catch(() => null);
    const sku = resolveCatalogSku(code);
    if (!sku) return sendError(res, 404, 'Paket tidak ditemukan.'); // deep-link ?code= tetap membuka detail paket tersembunyi dari katalog (mis. Unlimited 40rb khusus admin)
    const detail = await packageDetail(auth, sku.code, sku);
    let balance = null;
    if (auth) {
      try {
        balance = (await accountOf(auth)).balance;
      } catch {
        balance = null;
      }
    }
    const { productType, ...publicDetail } = detail;
    sendJson(
      res,
      200,
      {
        ok: true,
        package: publicDetail,
        balance,
        isAdmin: Boolean(auth && auth.isAdmin),
        loggedIn: Boolean(auth),
      },
      authHeaders(auth),
    );
  }

  /** Input kode SKU manual — khusus admin. */
  async function handleAdminSku(req, res) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    if (!auth.isAdmin) {
      return sendError(res, 403, 'Input kode SKU manual hanya untuk admin.');
    }
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!code || code.length > 64) {
      return sendError(res, 400, 'Kode SKU tidak valid.');
    }
    const sku = effectiveByCode(code);
    const detail = await packageDetail(auth, code, sku);
    let balance = null;
    try {
      balance = (await accountOf(auth)).balance;
    } catch {
      balance = null;
    }
    const { productType, ...publicDetail } = detail;
    sendJson(res, 200, { ok: true, package: publicDetail, balance, isAdmin: true }, authHeaders(auth));
  }

  /**
   * Siapkan pembelian: tentukan SKU katalog yang sah. Kode di luar
   * katalog hanya boleh untuk admin (jalur manual). Pembelian SKU khusus
   * admin oleh non-admin digating order biaya admin di handler beli.
   */
  function resolveBuyTarget(code, isAdmin) {
    const sku = effectiveByCode(code);
    if (sku) return { catalogSku: sku, code: sku.code };
    if (isAdmin && code) return { catalogSku: null, code };
    return { errorStatus: 404 };
  }

  function adminFeeRequiredMessage() {
    return (
      `Paket ini khusus admin. Untuk membeli, bayar biaya admin ` +
      `${smartfren.formatRp(adminFee)} ke QRIS admin di detail paket, kirim ` +
      `screenshot bukti + kode order ke bot Telegram ${BOT_USERNAME}, lalu ` +
      `tunggu persetujuan admin. Setelah disetujui kamu bisa bayar potong ` +
      `pulsa dari nomor kamu sendiri.`
    );
  }

  async function handleBuyPulsa(req, res) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!code) return sendError(res, 400, 'Kode paket kosong.');
    const target = resolveBuyTarget(code, auth.isAdmin);
    if (target.errorStatus) return sendError(res, target.errorStatus, 'Paket tidak ditemukan.');

    // Non-admin: potong pulsa hanya untuk paket khusus admin yang biaya
    // adminnya sudah disetujui (order approved, satu kali pakai). Paket
    // reguler tetap khusus admin seperti sebelumnya.
    let approvedOrder = null;
    if (!auth.isAdmin) {
      if (!isAdminOnlyCode(target.code)) {
        return sendError(
          res,
          403,
          'Bayar potong pulsa hanya untuk admin. Silakan bayar pakai QRIS.',
        );
      }
      approvedOrder = orders.findApprovedUnused(
        smartfren.normalizeMdn(auth.session.mdn),
        target.code,
      );
      if (!approvedOrder) {
        return sendError(res, 403, adminFeeRequiredMessage());
      }
    }

    const lockKey = smartfren.normalizeMdn(auth.session.mdn);
    if (buyLocks.has(lockKey)) {
      return sendError(res, 409, 'Pembelian sebelumnya masih diproses. Tunggu sebentar.');
    }
    buyLocks.add(lockKey);
    try {
      const detail = await packageDetail(auth, target.code, target.catalogSku);
      if (!detail.canPayPulsa) {
        return sendError(res, 400, 'Paket ini tidak bisa dibayar potong pulsa.');
      }
      const account = await accountOf(auth);
      if (account.balance < detail.price) {
        return sendError(
          res,
          400,
          `Pulsa tidak cukup. Harga paket ${smartfren.formatRp(detail.price)}, pulsa kamu ${smartfren.formatRp(account.balance)}.`,
        );
      }
      const result = await smartfren.buyWithBalance(
        auth.session.sessionId,
        { code: detail.code, name: detail.name, price: detail.price, productType: detail.productType },
        account.locationName,
      );
      console.log(
        `[buy-pulsa] code=${detail.code} price=${detail.price} priceSource=${detail.priceSource} ` +
          `success=${result.success} upstreamStatus=${result.status || '-'} message=${result.message || '-'}`,
      );
      if (!result.success) {
        return sendError(res, 502, result.message || 'Pembelian tidak berhasil.', {}, result.raw ? { raw: result.raw } : null);
      }
      if (approvedOrder) {
        // Biaya admin satu kali pakai: order ditandai used hanya setelah
        // pembelian benar-benar berhasil, supaya gagal di server Smartfren
        // tidak menghanguskan persetujuan pengguna.
        orders.markUsed(approvedOrder.id);
        console.log(`[admin-fee] order=${approvedOrder.id} code=${detail.code} used`);
      }
      sendJson(
        res,
        200,
        {
          ok: true,
          message: result.message || 'Paket berhasil dibeli.',
          package: { code: detail.code, name: detail.name, price: detail.price },
          raw: result.raw || null,
        },
        authHeaders(auth),
      );
    } finally {
      buyLocks.delete(lockKey);
    }
  }

  async function handleBuyQris(req, res) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!code) return sendError(res, 400, 'Kode paket kosong.');
    const target = resolveBuyTarget(code, auth.isAdmin);
    if (target.errorStatus) return sendError(res, target.errorStatus, 'Paket tidak ditemukan.');
    if (!auth.isAdmin && isAdminOnlyCode(target.code)) {
      // Paket khusus admin tidak boleh dibypass lewat QRIS Smartfren:
      // jalurnya biaya admin + persetujuan + potong pulsa.
      return sendError(res, 403, adminFeeRequiredMessage());
    }
    // Bayar digital non-admin: QRIS paket hanya dibuat setelah order
    // digital (harga + markup ke QRIS admin) disetujui admin. QRIS paket
    // ini yang dibayar admin dari uang pembeli, bukan pembeli bayar dua kali.
    let digitalOrder = null;
    if (!auth.isAdmin) {
      digitalOrder = orders.findApprovedUnused(
        smartfren.normalizeMdn(auth.session.mdn),
        'DIGITAL-SF-' + target.code,
      );
      if (!digitalOrder) {
        return sendError(res, 403,
          'Bayar digital lewat admin dulu: buat order Bayar Digital di detail paket, ' +
          'bayar QRIS dinamis nominal uniknya, kirim bukti ke bot, tunggu persetujuan admin.');
      }
    }

    const lockKey = smartfren.normalizeMdn(auth.session.mdn);
    if (buyLocks.has(lockKey)) {
      return sendError(res, 409, 'Pembelian sebelumnya masih diproses. Tunggu sebentar.');
    }
    buyLocks.add(lockKey);
    try {
      const detail = await packageDetail(auth, target.code, target.catalogSku);
      const account = await accountOf(auth).catch(() => ({ locationName: '' }));
      let order;
      try {
        order = await smartfren.createQrisOrder(
          auth.session.sessionId,
          { code: detail.code, name: detail.name, price: detail.price, productType: detail.productType },
          smartfren.normalizeMdn(auth.session.mdn),
          account.locationName,
        );
      } catch (err) {
        console.log(
          `[buy-qris] code=${detail.code} price=${detail.price} priceSource=${detail.priceSource} ` +
            `error=${(err && err.message) || err}`,
        );
        return sendError(res, 502, friendlyBuyError(err, auth.isAdmin), {}, err.raw ? { raw: err.raw } : null);
      }
      if (digitalOrder) orders.markUsed(digitalOrder.id);
      sendJson(
        res,
        200,
        {
          ok: true,
          reference: order.reference,
          total: order.total,
          qrImage: order.qrImage,
          expiresAt: order.expiresAt,
          package: { code: detail.code, name: detail.name, price: detail.price },
          raw: order.raw || null,
        },
        authHeaders(auth),
      );
    } finally {
      buyLocks.delete(lockKey);
    }
  }

  async function handleQrisStatus(req, res, url) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    const reference = String(url.searchParams.get('reference') || '').trim();
    if (!reference || reference.length > 128) {
      return sendError(res, 400, 'Referensi pembayaran tidak valid.');
    }
    let status; let raw = null;
    if (smartfren.getPaymentStatusDetail) {
      const detailStatus = await smartfren.getPaymentStatusDetail(auth.session.sessionId, reference);
      status = detailStatus.status; raw = detailStatus.raw || null;
    } else status = await smartfren.getPaymentStatus(auth.session.sessionId, reference);
    sendJson(res, 200, { ok: true, status, raw }, authHeaders(auth));
  }

  /* -------- biaya admin paket khusus admin -------- */

  function adminFeeOrderView(order) {
    return {
      ok: true,
      orderId: order.id,
      sku: order.sku,
      fee: order.fee,
      status: order.status,
      qrisImageUrl: '/qris-admin.png',
      botUsername: BOT_USERNAME,
      botUrl: BOT_URL,
      createdAt: order.createdAt,
      expiresAt: order.expiresAt,
    };
  }

  /**
   * Buat (atau ambil yang masih aktif) order biaya admin untuk paket
   * khusus admin. Satu order aktif per nomor + SKU, tidak ada duplikat.
   */
  async function handleAdminFeeOrderCreate(req, res) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    if (auth.isAdmin) {
      return sendError(res, 400, 'Admin tidak perlu membayar biaya admin.');
    }
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!code) return sendError(res, 400, 'Kode paket kosong.');
    const sku = effectiveByCode(code);
    if (!sku) {
      return sendError(res, 404, 'Paket tidak ditemukan.');
    }
    if (!isAdminOnlyCode(sku.code)) {
      return sendError(res, 400, 'Biaya admin hanya untuk paket khusus admin.');
    }
    const mdn = smartfren.normalizeMdn(auth.session.mdn);
    const existing = orders.findActive(mdn, sku.code);
    const order = existing || orders.create({ mdn, sku: sku.code, fee: adminFee });
    if (!existing) {
      console.log(`[admin-fee] order=${order.id} code=${sku.code} dibuat`);
    }
    sendJson(res, 200, adminFeeOrderView(order), authHeaders(auth));
  }

  /** Status order biaya admin, hanya untuk pemilik nomor sesi ini. */
  async function handleAdminFeeOrderGet(req, res, id) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    const order = orders.get(id);
    const mdn = smartfren.normalizeMdn(auth.session.mdn);
    if (!order || smartfren.normalizeMdn(order.mdn) !== mdn) {
      return sendError(res, 404, 'Order tidak ditemukan.');
    }
    sendJson(res, 200, adminFeeOrderView(order), authHeaders(auth));
  }


  /* -------- bayar digital markup admin (Smartfren non-adminOnly) -------- */

  function digitalView(order, includeQr = true) {
    return digitalOrderView(order, {
      qris: qrisDyn, digitalMarkup, botUsername: BOT_USERNAME, botUrl: BOT_URL, includeQr,
    });
  }

  async function handleDigitalOrderCreate(req, res) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!code) return sendError(res, 400, 'Kode paket kosong.');
    const sku = effectiveByCode(code);
    if (!sku) return sendError(res, 404, 'Paket tidak ditemukan.');
    if (isAdminOnlyCode(sku.code)) {
      // Unlimited khusus admin: biaya admin beda, alur lama, bukan markup.
      return sendError(res, 400, 'Paket khusus admin memakai biaya admin, bukan bayar digital markup.');
    }
    const basePrice = Number(sku.price) || 0;
    if (!basePrice) return sendError(res, 400, 'Harga paket belum diketahui.');
    const mdn = smartfren.normalizeMdn(auth.session.mdn);
    // Nominal unik + merchant + masa berlaku 15 menit diterbitkan
    // server; body hanya boleh memilih merchant (gopay/shopee).
    // Persetujuan tetap admin di bot, tidak ada approve dari web.
    const order = issueDigitalOrder({
      orders, qris: qrisDyn, mdn, key: 'DIGITAL-SF-' + sku.code,
      operator: 'smartfren', packageName: sku.name || sku.code,
      basePrice, markup: digitalMarkup, merchant: body.merchant,
    });
    console.log(`[digital] order=${order.id} code=${sku.code} merchant=${order.merchant || '-'} payAmount=${order.payAmount || order.total || 0} status=${order.status}`);
    sendJson(res, 200, digitalView(order), authHeaders(auth));
  }

  async function handleDigitalOrderGet(req, res, id, url) {
    const auth = await requireAuth(req);
    if (!auth) return sendError(res, 401, 'Masuk dulu dengan OTP.');
    const order = orders.get(id);
    const mdn = smartfren.normalizeMdn(auth.session.mdn);
    if (!order || order.kind !== 'digital' || smartfren.normalizeMdn(order.mdn) !== mdn) {
      return sendError(res, 404, 'Order tidak ditemukan.');
    }
    // Polling status tidak perlu mengunduh ulang gambar QR (?qr=0);
    // status approved dari bot tetap terbaca apa adanya.
    const includeQr = !(url && url.searchParams.get('qr') === '0');
    sendJson(res, 200, digitalView(order, includeQr), authHeaders(auth));
  }

  /* -------- Tanya AI Arkael -------- */
  async function handleAiChat(req, res) {
    const ip = clientIp(req) || 'unknown';
    const now = Date.now();
    const hits = (aiHits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (hits.length >= 10) return sendError(res, 429, 'Terlalu banyak pertanyaan. Coba lagi beberapa menit.');
    hits.push(now); aiHits.set(ip, hits);
    const body = await readJsonBody(req);
    const message = String(body.message || '').trim().slice(0, 1000);
    if (!message) return sendError(res, 400, 'Pertanyaan kosong.');
    const apiKey = options.arkaelAiApiKey !== undefined ? options.arkaelAiApiKey : process.env.ARKAEL_AI_API_KEY || '';
    if (!apiKey) return sendJson(res, 200, { ok: true, enabled: false, reply: 'Tanya AI belum diaktifkan admin. Silakan tanya lewat bot Telegram ' + BOT_USERNAME + '.' });
    const baseUrl = String(options.arkaelAiBaseUrl || process.env.ARKAEL_AI_BASE_URL || 'https://arkaelai.us.ci/v1').replace(/\/+$/, '');
    const model = String(options.arkaelAiModel || process.env.ARKAEL_AI_MODEL || 'arkael-ai');
    let adminContext = '';
    try {
      const auth = await requireAuth(req);
      if (auth && auth.isAdmin) {
        const pending = orders.all().filter((o) => o.kind === 'digital' && ['pending_proof','proof_received'].includes(o.status));
        adminContext = '\n\nKonteks admin (pantau order digital menunggu persetujuan, total ' + pending.length + '): ' +
          (pending.slice(0, 20).map((o) => o.id + ' ' + (o.operator || '') + ' ' + (o.packageName || o.sku || '') + ' bayar tepat Rp' + (o.payAmount || o.total || o.fee || 0) + ' via ' + (o.merchant || '-') + ' status ' + o.status + ' nomor ***' + String(o.mdn || '').slice(-4)).join('; ') || 'tidak ada') +
          '. AI hanya merangkum, TIDAK boleh menyetujui/menolak pembayaran; persetujuan hanya admin di bot.';
      }
    } catch {}
    const system = 'Kamu asisten Arkael Paket. Bantu pembeli cara beli paket Smartfren dan XL, login OTP, bayar pulsa harga asli langsung operator, bayar digital QRIS dinamis lewat admin (harga asli + markup Rp' + digitalMarkup + ' + kode unik 1-99, pilih GoPay/ShopeePay, berlaku 15 menit, kirim bukti + kode order ke bot ' + BOT_USERNAME + ', tunggu persetujuan admin), paket Unlimited khusus admin biaya adminnya beda. Jawab Bahasa Indonesia singkat jelas. Kamu TIDAK boleh menyetujui pembayaran, menjanjikan paket aktif, atau meminta OTP/password/bukti berisi data sensitif.' + adminContext;
    const doFetch = options.aiFetch || fetch;
    let upstream;
    try {
      upstream = await doFetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: message }] }),
        signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined,
      });
    } catch { return sendError(res, 502, 'AI sedang tidak bisa dihubungi. Coba lagi.'); }
    const data = await upstream.json().catch(() => ({}));
    const reply = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!upstream.ok || !reply) return sendError(res, 502, 'AI sedang tidak bisa menjawab. Coba lagi.');
    sendJson(res, 200, { ok: true, enabled: true, reply: String(reply).slice(0, 4000) });
  }

  /**
   * Gambar QRIS merchant owner untuk biaya admin. File ditaruh manual di
   * VPS (env QRIS_ADMIN_IMAGE, default data/qris-admin.png) dan tidak
   * masuk repo. Path tetap dari konfigurasi server, bukan dari request.
   */
  function handleQrisAdminImage(req, res) {
    const ext = path.extname(qrisAdminImagePath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
      return sendError(res, 404, 'Gambar QRIS biaya admin belum dipasang di server. Hubungi admin.');
    }
    fs.readFile(qrisAdminImagePath, (err, data) => {
      if (err) {
        return sendError(
          res,
          404,
          'Gambar QRIS biaya admin belum dipasang di server. Hubungi admin.',
        );
      }
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }


  /* -------- poin, riwayat, admin katalog -------- */
  async function requireLogin(req, res) {
    const auth = await requireAuth(req);
    if (!auth) { sendError(res, 401, 'Masuk dulu dengan OTP.'); return null; }
    return auth;
  }
  async function handleRewards(req, res, url) {
    const auth = await requireLogin(req, res); if (!auth) return;
    const data = await smartfren.getRewards(auth.session.sessionId, {
      page: url.searchParams.get('page'), pageSize: url.searchParams.get('pageSize'),
      categoryId: url.searchParams.get('categoryId'),
    });
    sendJson(res, 200, { ok: true, ...data }, authHeaders(auth));
  }
  async function handleRewardDetail(req, res, id) {
    const auth = await requireLogin(req, res); if (!auth) return;
    if (!/^\d{1,12}$/.test(id)) return sendError(res, 400, 'Hadiah tidak valid.');
    const detail = await smartfren.getRewardDetail(auth.session.sessionId, Number(id));
    sendJson(res, 200, { ok: true, reward: detail }, authHeaders(auth));
  }
  async function handleRewardRedeem(req, res, id) {
    const auth = await requireLogin(req, res); if (!auth) return;
    const body = await readJsonBody(req);
    if (body.confirm !== true) return sendError(res, 400, 'Konfirmasi penukaran poin wajib.');
    if (!/^\d{1,12}$/.test(id)) return sendError(res, 400, 'Hadiah tidak valid.');
    const result = await smartfren.redeemReward(auth.session.sessionId, Number(id));
    sendJson(res, 200, { ok: true, ...result }, authHeaders(auth));
  }
  async function handleDaily(req, res) {
    const auth = await requireLogin(req, res); if (!auth) return;
    const daily = await smartfren.getDailyCheckIn(auth.session.sessionId);
    sendJson(res, 200, { ok: true, daily }, authHeaders(auth));
  }
  async function handleDailyClaim(req, res) {
    const auth = await requireLogin(req, res); if (!auth) return;
    const body = await readJsonBody(req);
    if (body.confirm !== true) return sendError(res, 400, 'Konfirmasi klaim wajib.');
    const result = await smartfren.claimDailyCheckIn(auth.session.sessionId);
    sendJson(res, 200, { ok: true, ...result }, authHeaders(auth));
  }
  async function handleHistory(req, res, url) {
    const auth = await requireLogin(req, res); if (!auth) return;
    const data = await smartfren.getHistory(auth.session.sessionId);
    const filter = String(url.searchParams.get('filter') || 'semua').toLowerCase();
    const match = (item) => {
      const hay = `${item.title} ${item.subtitle} ${item.type}`.toLowerCase();
      if (filter === 'paket') return /paket|unlimited|kuota/.test(hay);
      if (filter === 'pulsa') return /pulsa|saldo|top.?up/.test(hay);
      if (filter === 'poin') return /poin|point|reward|hadiah/.test(hay);
      if (filter === 'lainnya') return !/paket|unlimited|kuota|pulsa|saldo|poin|point|reward/.test(hay);
      return true;
    };
    sendJson(res, 200, { ok: true, items: data.items.filter(match) }, authHeaders(auth));
  }
  async function requireAdmin(req, res) {
    const auth = await requireLogin(req, res); if (!auth) return null;
    if (!auth.isAdmin) { sendError(res, 403, 'Hanya admin.'); return null; }
    return auth;
  }
  async function handleAdminSkus(req, res) {
    const auth = await requireAdmin(req, res); if (!auth) return;
    sendJson(res, 200, { ok: true, items: effectiveSkus().map((sku) => ({ ...publicSku(sku, adminFee), purchaseModes: sku.purchaseModes || '' })) }, authHeaders(auth));
  }
  async function handleAdminSkuUpsert(req, res, codeParam) {
    const auth = await requireAdmin(req, res); if (!auth) return;
    const body = await readJsonBody(req);
    const existing = effectiveByCode(codeParam || body.code) || {};
    const clean = cleanSku({ ...body, code: codeParam || body.code }, existing);
    if (isAdminOnlyCode(clean.code) && Number(existing.price) && clean.price !== Number(existing.price)) {
      // Harga paket khusus admin mengikuti katalog/server; admin tetap boleh ubah tampilan lain.
    }
    skuStore.upsert(clean);
    sendJson(res, 200, { ok: true, item: publicSku(effectiveByCode(clean.code), adminFee) }, authHeaders(auth));
  }
  async function handleAdminSkuDelete(req, res, code) {
    const auth = await requireAdmin(req, res); if (!auth) return;
    if (isAdminOnlyCode(code)) return sendError(res, 400, 'Paket khusus admin tidak boleh dihapus.');
    skuStore.remove(code);
    sendJson(res, 200, { ok: true }, authHeaders(auth));
  }
  async function handleAdminHot(req, res) {
    const auth = await requireAdmin(req, res); if (!auth) return;
    const body = await readJsonBody(req);
    const codes = Array.isArray(body.codes) ? body.codes : [];
    const valid = codes.filter((c) => effectiveByCode(c));
    const saved = skuStore.setHotOrder(valid);
    sendJson(res, 200, { ok: true, hotOrder: saved }, authHeaders(auth));
  }

  /* -------- static -------- */

  function serveStatic(req, res, url) {
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendError(res, 400, 'Alamat tidak valid.');
    }
    if (pathname === '/') pathname = '/index.html';
    const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      return sendError(res, 404, 'Tidak ditemukan.');
    }
    fs.readFile(filePath, (err, data) => {
      if (err) return sendError(res, 404, 'Tidak ditemukan.');
      const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      if (pathname === '/index.html') {
        // Versi aset dari mtime file: browser/CDN yang men-cache CSS/JS lama
        // langsung mengambil yang baru begitu file berubah di server.
        let html = data.toString('utf8');
        for (const asset of ['style.css', 'app.js']) {
          let version = '';
          try {
            version = String(Math.floor(fs.statSync(path.join(PUBLIC_DIR, asset)).mtimeMs));
          } catch {
            version = '';
          }
          if (version) html = html.split(`/${asset}`).join(`/${asset}?v=${version}`);
        }
        data = Buffer.from(html, 'utf8');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': ['.html', '.css', '.js'].includes(ext) ? 'no-cache' : 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' data: https:; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }

  /* -------- router -------- */

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    try {
      webStats.hit(req.headers['x-forwarded-host'] || req.headers.host, String(req.headers['cf-connecting-ip'] || '').trim() || clientIp(req), pathname);
      if (pathname === '/stats' && req.method === 'GET') {
        const body = statsPage('Arkael Paket', '/', 'Login admin');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        });
        return res.end(body);
      }
      if (pathname === '/api/admin/stats' && req.method === 'GET') {
        // Tanpa token: hanya sesi login admin (cookie OTP) yang diterima.
        const auth = await requireAuth(req);
        if (!auth) return sendError(res, 401, 'unauthorized');
        if (!auth.isAdmin) return sendError(res, 403, 'forbidden');
        const hariIni = wibDay();
        const semua = orders.all();
        const hari = semua.filter((o) => wibDay(Date.parse(o.createdAt || '')) === hariIni);
        return sendJson(res, 200, {
          ok: true,
          ...webStats.snapshot(),
          pemakaian: {
            'Order biaya admin hari ini': hari.length,
            'Order disetujui hari ini': hari.filter((o) => o.status === 'approved' || o.status === 'used').length,
            'Order menunggu bukti': semua.filter((o) => o.status === 'pending_proof').length,
            'Order menunggu keputusan': semua.filter((o) => o.status === 'proof_received').length,
          },
          catatan: 'Clipper + AI: statistiknya di https://arkaelcliper.us.ci/stats (login developer).',
        }, authHeaders(auth));
      }
      if (pathname.startsWith('/api/xl/')) {
        return await xlWeb.handle(req, res, pathname, url, {
          sendJson, sendError, readJsonBody, parseCookies, isHttps,
        });
      }
      if (pathname.startsWith('/mysf/') && (req.method === 'GET' || req.method === 'HEAD')) {
        return await handleMysfPage(req, res, decodeURIComponent(pathname.slice('/mysf/'.length)));
      }
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'arkael-paket' });
      }
      if (pathname === '/api/auth/otp' && req.method === 'POST') return await handleOtp(req, res);
      if (pathname === '/api/auth/verify' && req.method === 'POST') return await handleVerify(req, res);
      if (pathname === '/api/auth/logout' && req.method === 'POST') return handleLogout(req, res);
      if (pathname === '/api/me' && req.method === 'GET') return await handleMe(req, res);
      if (pathname === '/api/catalog' && req.method === 'GET') return await handleCatalog(req, res, url);
      if (pathname.startsWith('/api/package/') && req.method === 'GET') {
        const code = decodeURIComponent(pathname.slice('/api/package/'.length));
        return await handlePackageDetail(req, res, code);
      }
      if (pathname === '/api/admin/sku' && req.method === 'POST') return await handleAdminSku(req, res);
      if (pathname === '/api/rewards' && req.method === 'GET') return await handleRewards(req, res, url);
      if (pathname === '/api/rewards/daily' && req.method === 'GET') return await handleDaily(req, res);
      if (pathname === '/api/rewards/daily/claim' && req.method === 'POST') return await handleDailyClaim(req, res);
      if (pathname.startsWith('/api/rewards/') && pathname.endsWith('/redeem') && req.method === 'POST') {
        return await handleRewardRedeem(req, res, decodeURIComponent(pathname.slice('/api/rewards/'.length, -'/redeem'.length)));
      }
      if (pathname.startsWith('/api/rewards/') && req.method === 'GET') {
        return await handleRewardDetail(req, res, decodeURIComponent(pathname.slice('/api/rewards/'.length)));
      }
      if (pathname === '/api/history' && req.method === 'GET') return await handleHistory(req, res, url);
      if (pathname === '/api/admin/skus' && req.method === 'GET') return await handleAdminSkus(req, res);
      if (pathname === '/api/admin/skus' && req.method === 'POST') return await handleAdminSkuUpsert(req, res, null);
      if (pathname === '/api/admin/hot' && req.method === 'PUT') return await handleAdminHot(req, res);
      if (pathname.startsWith('/api/admin/skus/') && req.method === 'PUT') {
        return await handleAdminSkuUpsert(req, res, decodeURIComponent(pathname.slice('/api/admin/skus/'.length)));
      }
      if (pathname.startsWith('/api/admin/skus/') && req.method === 'DELETE') {
        return await handleAdminSkuDelete(req, res, decodeURIComponent(pathname.slice('/api/admin/skus/'.length)));
      }
      if (pathname === '/api/buy/pulsa' && req.method === 'POST') return await handleBuyPulsa(req, res);
      if (pathname === '/api/buy/qris' && req.method === 'POST') return await handleBuyQris(req, res);
      if (pathname === '/api/buy/qris/status' && req.method === 'GET') {
        return await handleQrisStatus(req, res, url);
      }
      if (pathname === '/api/admin-fee/order' && req.method === 'POST') {
        return await handleAdminFeeOrderCreate(req, res);
      }
      if (pathname.startsWith('/api/admin-fee/order/') && req.method === 'GET') {
        const id = decodeURIComponent(pathname.slice('/api/admin-fee/order/'.length));
        return await handleAdminFeeOrderGet(req, res, id);
      }
      if (pathname === '/api/digital/order' && req.method === 'POST') {
        return await handleDigitalOrderCreate(req, res);
      }
      if (pathname.startsWith('/api/digital/order/') && req.method === 'GET') {
        const id = decodeURIComponent(pathname.slice('/api/digital/order/'.length));
        return await handleDigitalOrderGet(req, res, id, url);
      }
      if (pathname === '/api/ai/chat' && req.method === 'POST') return await handleAiChat(req, res);
      if (pathname === '/qris-admin.png' && (req.method === 'GET' || req.method === 'HEAD')) {
        return handleQrisAdminImage(req, res);
      }
      if (pathname.startsWith('/api/')) return sendError(res, 404, 'Endpoint tidak ditemukan.');
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url);
      return sendError(res, 405, 'Metode tidak diizinkan.');
    } catch (err) {
      const status = Number(err && err.status) || 502;
      const message = (err && err.message) || 'Terjadi kesalahan. Coba lagi.';
      if (!res.headersSent) sendError(res, status, message);
      else res.end();
    }
  });

  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 8091;
  createServer().listen(port, '127.0.0.1', () => {
    console.log(`Arkael Paket berjalan di http://127.0.0.1:${port}`);
  });
}

module.exports = {
  createServer,
  encryptSession,
  decryptSession,
  isAdminMdn,
  isAdminOnlyCode,
  visibleSkus,
  isHiddenCode,
  ADMIN_ONLY_SKUS,
  DEFAULT_ADMIN_FEE,
  DEFAULT_DIGITAL_MARKUP,
  BOT_USERNAME,
  COOKIE_NAME,
};
