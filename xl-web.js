'use strict';

/* Fitur XL di web Arkael Paket. Mesinnya sama dengan bot Telegram
 * (xl.js, alur fork Ah-Si-Ata): login OTP SMS, sesi terenkripsi
 * per pengguna web, menu Promo/Daftar Family/Paket di Toko/Tukar
 * Bonus/Paket HOT, detail, beli pulsa/QRIS/e-wallet. */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { xlApi: defaultXlApi, createXlSessionsStore } = require('./xl');
const { createQrisDyn, issueDigitalOrder, digitalOrderView } = require('./qrisdyn');

const XL_COOKIE = 'arkael_xl_session';
const XL_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;

function createXlWeb(options = {}) {
  /* Axis memakai mesin XL Axiata yang sama, cookie + sesi terpisah. */
  const operator = options.operator === 'axis' ? 'axis' : 'xl';
  const opLabel = operator === 'axis' ? 'Axis' : 'XL';
  const cookieName = operator === 'axis' ? 'arkael_axis_session' : XL_COOKIE;
  const secret = options.secret || process.env.SESSION_SECRET || '';
  const xlApi = options.xlApi || defaultXlApi;
  const sessions = createXlSessionsStore({
    secret,
    file: options.sessionsFile || path.join(__dirname, 'data', operator + '-sessions.enc'),
  });
  const orders = options.orders || null;
  const digitalMarkup = Number(options.digitalMarkup) > 0 ? Number(options.digitalMarkup) : 1500;
  const botUsername = options.botUsername || '@unlimitedpaket_bot';
  // QRIS dinamis yang sama dengan Smartfren (env QRIS_GOPAY/
  // QRIS_SHOPEE/QRIS_STATIC); server.js meneruskan instance bersama.
  const qrisDyn = options.qrisDyn || createQrisDyn({ env: options.qrisEnv || process.env });
  const botUrl = options.botUrl || 'https://t.me/unlimitedpaket_bot';
  const pendingOtp = new Map(); // xlId -> {phone, msisdn, subscriberId, at}
  const buyLocks = new Set();

  function cookieHeader(req, value, maxAge, helpers) {
    const attrs = [
      `${cookieName}=${encodeURIComponent(value)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAge}`,
    ];
    if (helpers.isHttps(req)) attrs.push('Secure');
    return attrs.join('; ');
  }

  function xlIdOf(req, helpers) {
    const cookies = helpers.parseCookies(req);
    const raw = cookies[cookieName] || '';
    // Cookie berisi id acak + tanda tangan HMAC supaya tidak bisa ditebak.
    const [id, sig] = raw.split('.');
    if (!id || !sig) return null;
    const expected = crypto.createHmac('sha256', String(secret)).update(id).digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    return id;
  }

  function newXlCookie(req, helpers) {
    const id = crypto.randomUUID();
    const sig = crypto.createHmac('sha256', String(secret)).update(id).digest('base64url');
    return { id, header: cookieHeader(req, `${id}.${sig}`, XL_COOKIE_MAX_AGE, helpers) };
  }

  function requireSession(req, helpers) {
    const id = xlIdOf(req, helpers);
    if (!id) return null;
    const session = sessions.get(id);
    return session ? { id, session } : null;
  }

  function detailPayload(pkg, optionCode) {
    const opt = pkg.package_option || {};
    const fam = pkg.package_family || {};
    const variant = pkg.package_detail_variant && typeof pkg.package_detail_variant === 'object'
      ? pkg.package_detail_variant : {};
    const benefits = (Array.isArray(opt.benefits) ? opt.benefits : []).slice(0, 12).map((b) => {
      let extra = '';
      if (b.data_type === 'DATA' && b.total > 0) extra = xlApi.formatQuotaByte(b.total);
      else if (b.data_type === 'VOICE' && b.total > 0) extra = `${b.total / 60} menit`;
      else if (b.data_type === 'TEXT' && b.total > 0) extra = `${b.total} SMS`;
      else if (b.total > 1024) extra = xlApi.formatQuotaByte(b.total);
      else if (b.total) extra = String(b.total);
      if (b.is_unlimited) extra = extra ? `${extra} Unlimited` : 'Unlimited';
      return { name: b.name || '', extra };
    });
    return {
      optionCode,
      title: [fam.name, variant.name, opt.name].filter(Boolean).join(' - ') || 'Paket XL',
      price: Number(opt.price || 0),
      paymentFor: fam.payment_for || 'BUY_PACKAGE',
      validity: opt.validity || '',
      point: opt.point,
      planType: fam.plan_type || '',
      benefits,
      tnc: xlApi.stripHtml(opt.tnc || ''),
    };
  }

  async function menuItems(auth, kind) {
    const { id, session } = auth;
    if (kind === 'store') {
      const packages = await xlApi.getStorePackages(session, sessions, id, 'PREPAID', false);
      return packages.map((pkg) => ({
        title: pkg.title || pkg.package_name || pkg.name || 'Paket XL',
        price: Number(pkg.discounted_price || pkg.original_price || pkg.price || 0),
        actionType: pkg.action_type || (pkg.package_option_code ? 'PDP' : ''),
        actionParam: String(pkg.action_param || pkg.package_option_code || ''),
      })).filter((item) => item.actionParam);
    }
    if (kind === 'segments') {
      const segments = await xlApi.getSegments(session, sessions, id, false);
      const items = [];
      for (const seg of segments) {
        for (const banner of Array.isArray(seg.banners) ? seg.banners : []) {
          if (!banner.action_param) continue;
          items.push({
            title: banner.title || 'Paket XL',
            price: Number(banner.discounted_price || banner.original_price || banner.price || 0),
            actionType: banner.action_type || 'PDP',
            actionParam: String(banner.action_param),
          });
        }
      }
      return items;
    }
    if (kind === 'family') {
      const families = await xlApi.getFamilyList(session, sessions, id, 'PREPAID', false);
      return families.map((f) => ({
        title: f.label || f.id || '',
        price: 0,
        actionType: 'PLP',
        actionParam: String(f.id || ''),
      })).filter((item) => item.actionParam);
    }
    if (kind === 'redeemables') {
      const categories = await xlApi.getRedeemables(session, sessions, id, false);
      const items = [];
      for (const cat of categories) {
        for (const pkg of Array.isArray(cat.redeemables) ? cat.redeemables : []) {
          items.push({
            title: `${cat.category_name || 'Bonus'}: ${pkg.name || 'Paket XL'}`,
            price: 0,
            actionType: pkg.action_type || '',
            actionParam: String(pkg.action_param || ''),
          });
        }
      }
      return items;
    }
    if (kind === 'hot') {
      const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'xl-hot.json'), 'utf8'));
      const items = [];
      for (const item of data.hot || []) {
        items.push({
          title: `${item.family_name} - ${item.variant_name} - ${item.option_name}`,
          price: 0,
          actionType: 'HOT_SINGLE',
          actionParam: JSON.stringify(item),
        });
      }
      for (const bundle of data.bundles || []) {
        items.push({
          title: bundle.name,
          priceLabel: typeof bundle.price === 'string' ? bundle.price : '',
          price: typeof bundle.price === 'number' ? bundle.price : 0,
          actionType: 'HOT_BUNDLE',
          actionParam: JSON.stringify(bundle),
        });
      }
      return items;
    }
    throw Object.assign(new Error('Menu XL tidak dikenal.'), { status: 400 });
  }

  async function resolveDetail(auth, actionType, actionParam) {
    const { id, session } = auth;
    if (actionType === 'PDP') {
      const pkg = await xlApi.getPackage(session, sessions, id, actionParam);
      return { type: 'detail', detail: detailPayload(pkg, actionParam) };
    }
    if (actionType === 'PLP') {
      const data = await xlApi.getFamily(session, sessions, id, actionParam, null);
      if (!data) throw new Error('Gagal memuat data family.');
      const items = [];
      for (const variant of data.package_variants || []) {
        for (const option of variant.package_options || []) {
          items.push({
            title: `${variant.name} - ${option.name}`,
            price: Number(option.price || 0),
            actionType: 'PDP',
            actionParam: option.package_option_code,
          });
        }
      }
      return { type: 'list', title: (data.package_family || {}).name || 'Family', items };
    }
    if (actionType === 'HOT_SINGLE') {
      const selected = JSON.parse(actionParam);
      const familyData = await xlApi.getFamily(session, sessions, id, selected.family_code, selected.is_enterprise);
      if (!familyData) throw new Error('Gagal mengambil data family HOT.');
      for (const variant of familyData.package_variants || []) {
        if (variant.name !== selected.variant_name) continue;
        for (const option of variant.package_options || []) {
          if (option.order === selected.order) {
            const pkg = await xlApi.getPackage(session, sessions, id, option.package_option_code);
            return { type: 'detail', detail: detailPayload(pkg, option.package_option_code) };
          }
        }
      }
      throw new Error('Opsi paket HOT tidak ditemukan.');
    }
    if (actionType === 'HOT_BUNDLE') {
      const selected = JSON.parse(actionParam);
      const items = [];
      let mainDetail = null;
      for (const pkgRef of selected.packages || []) {
        const detail = await xlApi.getPackageDetails(
          session, sessions, id,
          pkgRef.family_code, pkgRef.variant_code, pkgRef.order,
          pkgRef.is_enterprise, pkgRef.migration_type,
        );
        if (!mainDetail) mainDetail = detail;
        items.push({
          item_code: detail.package_option.package_option_code,
          product_type: '',
          item_price: detail.package_option.price,
          item_name: detail.package_option.name,
          tax: 0,
          token_confirmation: detail.token_confirmation,
        });
      }
      if (!items.length || !mainDetail) throw new Error('Paket bundle tidak tersedia.');
      const detail = detailPayload(mainDetail, items[0].item_code);
      detail.title = selected.name;
      detail.bundle = {
        items,
        paymentFor: selected.payment_for || 'BUY_PACKAGE',
        overwriteAmount: selected.overwrite_amount ?? -1,
        tokenConfirmationIdx: selected.token_confirmation_idx ?? 0,
        amountIdx: selected.amount_idx ?? -1,
      };
      detail.price = xlApi.resolveAmount(items, detail.bundle.overwriteAmount, detail.bundle.amountIdx);
      return { type: 'detail', detail };
    }
    throw Object.assign(
      new Error('Menu ini dari server XL belum bisa dibuka dari web. Coba menu lain.'),
      { status: 400 },
    );
  }


  function digitalKey(body) {
    if (body.bundle && Array.isArray(body.bundle.items) && body.bundle.items.length) {
      return 'DIGITAL-' + opLabel.toUpperCase() + '-BUNDLE-' + body.bundle.items.map((i) => String(i.item_code || '')).join('+');
    }
    return 'DIGITAL-' + opLabel.toUpperCase() + '-' + String(body.optionCode || '');
  }

  async function digitalBasePrice(auth, body) {
    const { id, session } = auth;
    if (body.bundle && Array.isArray(body.bundle.items) && body.bundle.items.length) {
      const items = [];
      for (const item of body.bundle.items) {
        const detail = await xlApi.getPackage(session, sessions, id, item.item_code);
        items.push({ item_code: detail.package_option.package_option_code, product_type: '',
          item_price: detail.package_option.price, item_name: detail.package_option.name,
          tax: 0, token_confirmation: detail.token_confirmation });
      }
      return xlApi.resolveAmount(items, body.bundle.overwriteAmount ?? -1, body.bundle.amountIdx ?? -1);
    }
    const optionCode = String(body.optionCode || '');
    if (!optionCode) throw Object.assign(new Error('Paket tidak dipilih.'), { status: 400 });
    const pkg = await xlApi.getPackage(session, sessions, id, optionCode);
    return Number(pkg.package_option.price || 0);
  }

  function digitalView(order, includeQr = true) {
    return digitalOrderView(order, {
      qris: qrisDyn, digitalMarkup, botUsername, botUrl, includeQr,
    });
  }

  async function handle(req, res, pathname, url, helpers) {
    const { sendJson, sendError, readJsonBody } = helpers;
    try {
      if (pathname === '/api/xl/otp' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const norm = xlApi.normalizePhone(String(body.phone || ''));
        if (!norm.valid) return sendError(res, 400, `Nomor ${opLabel} tidak valid. Contoh: ${operator === 'axis' ? '0831xxxxxxx' : '0877xxxxxxx'}.`);
        const otp = await xlApi.requestOtp(norm.national);
        let id = xlIdOf(req, helpers);
        let header = null;
        if (!id) {
          const created = newXlCookie(req, helpers);
          id = created.id;
          header = created.header;
        }
        pendingOtp.set(id, { phone: otp.phone, msisdn: otp.msisdn, subscriberId: otp.subscriberId, at: Date.now() });
        return sendJson(res, 200, { ok: true, message: 'Kode OTP dikirim lewat SMS.' },
          header ? { 'Set-Cookie': header } : {});
      }
      if (pathname === '/api/xl/verify' && req.method === 'POST') {
        const id = xlIdOf(req, helpers);
        const pending = id && pendingOtp.get(id);
        if (!pending || Date.now() - pending.at > 10 * 60 * 1000) {
          return sendError(res, 400, 'Minta OTP dulu, kode lama sudah kedaluwarsa.');
        }
        const body = await readJsonBody(req);
        const code = String(body.otp || '').replace(/\D/g, '');
        if (code.length !== 6) return sendError(res, 400, 'Kode OTP harus 6 digit.');
        const session = await xlApi.loginWithOtp(pending, code);
        sessions.set(id, session);
        pendingOtp.delete(id);
        return sendJson(res, 200, { ok: true, phone: session.phone });
      }
      if (pathname === '/api/xl/logout' && req.method === 'POST') {
        const id = xlIdOf(req, helpers);
        if (id) sessions.delete(id);
        return sendJson(res, 200, { ok: true },
          { 'Set-Cookie': cookieHeader(req, '', 0, helpers) });
      }

      const auth = requireSession(req, helpers);
      if (!auth) return sendError(res, 401, `Belum login ${opLabel}. Masuk pakai OTP dulu.`);
      const { id, session } = auth;

      if (pathname === '/api/xl/me' && req.method === 'GET') {
        const [profile, balance, tier] = await Promise.all([
          xlApi.getProfile(session, sessions, id).catch(() => ({})),
          xlApi.getBalance(session, sessions, id).catch(() => ({})),
          xlApi.getTiering(session, sessions, id).catch(() => ({})),
        ]);
        return sendJson(res, 200, {
          ok: true,
          phone: session.phone,
          name: profile.name || '',
          subscriptionType: profile.subscription_type || session.subscriptionType || '',
          balance: Number(balance.remaining ?? balance.balance ?? 0),
          expiredAt: balance.expired_at ? Number(balance.expired_at) * 1000 : null,
          tier: tier.tier,
          point: tier.current_point,
        });
      }
      if (pathname === '/api/xl/menu' && req.method === 'GET') {
        const kind = url.searchParams.get('kind') || 'store';
        if (kind === 'quota') {
          const quotas = await xlApi.getQuotas(session, sessions, id);
          return sendJson(res, 200, { ok: true, quotas });
        }
        if (kind === 'history') {
          const history = await xlApi.getHistory(session, sessions, id);
          return sendJson(res, 200, { ok: true, history });
        }
        if (kind === 'notif') {
          const notifications = await xlApi.getNotifications(session, sessions, id);
          return sendJson(res, 200, { ok: true, notifications });
        }
        const items = await menuItems(auth, kind);
        return sendJson(res, 200, { ok: true, items });
      }
      if (pathname === '/api/xl/detail' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = await resolveDetail(auth, String(body.actionType || ''), String(body.actionParam || ''));
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (pathname === '/api/xl/digital/order' && req.method === 'POST') {
        if (!orders) return sendError(res, 503, 'Order digital belum siap.');
        const body = await readJsonBody(req);
        const basePrice = await digitalBasePrice(auth, body);
        if (!basePrice) return sendError(res, 400, 'Harga paket belum diketahui.');
        // Nominal unik + merchant pilihan + berlaku 15 menit dari
        // server; persetujuan bukti tetap admin di bot.
        const order = issueDigitalOrder({
          orders, qris: qrisDyn, mdn: session.phone, key: digitalKey(body),
          operator, packageName: String(body.title || ('Paket ' + opLabel)),
          basePrice, markup: digitalMarkup, merchant: body.merchant,
        });
        return sendJson(res, 200, digitalView(order));
      }
      if (pathname.startsWith('/api/xl/digital/order/') && req.method === 'GET') {
        if (!orders) return sendError(res, 503, 'Order digital belum siap.');
        const order = orders.get(decodeURIComponent(pathname.slice('/api/xl/digital/order/'.length)));
        const norm = (v) => String(v || '').replace(/\D/g, '').replace(/^0/, '62');
        if (!order || order.kind !== 'digital' || norm(order.mdn) !== norm(session.phone)) {
          return sendError(res, 404, 'Order tidak ditemukan.');
        }
        return sendJson(res, 200, digitalView(order, url.searchParams.get('qr') !== '0'));
      }
      if (pathname === '/api/xl/buy' && req.method === 'POST') {
        if (buyLocks.has(id)) return sendError(res, 429, 'Pembelian sebelumnya masih diproses.');
        const body = await readJsonBody(req);
        const method = String(body.method || '').toUpperCase();
        if (!['BALANCE', 'QRIS', 'DANA', 'SHOPEEPAY', 'GOPAY', 'OVO'].includes(method)) {
          return sendError(res, 400, 'Metode pembayaran tidak dikenal.');
        }
        const walletNumber = String(body.walletNumber || '').replace(/\D/g, '');
        if ((method === 'DANA' || method === 'OVO')
          && (!walletNumber.startsWith('08') || walletNumber.length < 10 || walletNumber.length > 13)) {
          return sendError(res, 400, 'Nomor e-wallet harus diawali 08 dan 10-13 digit.');
        }
        // Bayar digital (QRIS/e-wallet) lewat admin: wajib order digital
        // disetujui dulu. Pulsa (BALANCE) tetap langsung harga asli.
        let digitalOrder = null;
        if (method !== 'BALANCE') {
          if (!orders) return sendError(res, 503, 'Order digital belum siap.');
          digitalOrder = orders.findApprovedUnused(session.phone, digitalKey(body));
          if (!digitalOrder) {
            return sendError(res, 403,
              'Bayar digital lewat admin dulu: tekan Bayar Digital (Admin), bayar QRIS dinamis nominal uniknya, ' +
              'kirim bukti ke bot, tunggu persetujuan admin. Setelah disetujui pembayaran paket dibuatkan untuk admin.');
          }
        }
        buyLocks.add(id);
        try {
          let items;
          let paymentFor = 'BUY_PACKAGE';
          let overwriteAmount = -1;
          let tokenConfirmationIdx = 0;
          let amountIdx = -1;
          let title = 'Paket XL';
          if (body.bundle && Array.isArray(body.bundle.items) && body.bundle.items.length) {
            // Bundle HOT: ambil ulang detail tiap item supaya token segar.
            items = [];
            for (const item of body.bundle.items) {
              const detail = await xlApi.getPackage(session, sessions, id, item.item_code);
              items.push({
                item_code: detail.package_option.package_option_code,
                product_type: '',
                item_price: detail.package_option.price,
                item_name: detail.package_option.name,
                tax: 0,
                token_confirmation: detail.token_confirmation,
              });
            }
            paymentFor = body.bundle.paymentFor || paymentFor;
            overwriteAmount = body.bundle.overwriteAmount ?? -1;
            tokenConfirmationIdx = body.bundle.tokenConfirmationIdx ?? 0;
            amountIdx = body.bundle.amountIdx ?? -1;
            title = String(body.title || title);
          } else {
            const optionCode = String(body.optionCode || '');
            if (!optionCode) return sendError(res, 400, 'Paket tidak dipilih.');
            const pkg = await xlApi.getPackage(session, sessions, id, optionCode);
            const detail = detailPayload(pkg, optionCode);
            title = detail.title;
            paymentFor = detail.paymentFor;
            items = [{
              item_code: optionCode,
              product_type: '',
              item_price: detail.price,
              item_name: detail.title,
              tax: 0,
              token_confirmation: pkg.token_confirmation || '',
            }];
          }
          const amount = xlApi.resolveAmount(items, overwriteAmount, amountIdx);
          if (method === 'BALANCE' && items.length === 1) {
            const balance = await xlApi.getBalance(session, sessions, id).catch(() => null);
            if (balance && Number(balance.remaining ?? 0) < amount) {
              return sendError(res, 400,
                `Pulsa tidak cukup. Pulsa kamu Rp${Number(balance.remaining || 0).toLocaleString('id-ID')}, paket Rp${amount.toLocaleString('id-ID')}. Isi pulsa dulu atau bayar QRIS/e-wallet.`);
            }
          }
          const resBuy = await xlApi.settle(session, sessions, id, {
            items, paymentFor, method, walletNumber, overwriteAmount, tokenConfirmationIdx, amountIdx,
          });
          if (!resBuy || resBuy.status !== 'SUCCESS') {
            return sendError(res, 502, (resBuy && resBuy.message) || 'Pembelian ditolak server XL.');
          }
          if (digitalOrder) orders.markUsed(digitalOrder.id);
          if (method === 'QRIS') {
            const transactionCode = resBuy.data && resBuy.data.transaction_code;
            if (!transactionCode) return sendError(res, 502, 'Transaksi QRIS dibuat tapi kodenya kosong dari server.');
            const qrCode = await xlApi.getQrisCode(session, sessions, id, transactionCode);
            const png = xlApi.qrPngBuffer(qrCode);
            return sendJson(res, 200, {
              ok: true, method, title, amount,
              qrImage: `data:image/png;base64,${png.toString('base64')}`,
              message: 'Scan QR ini untuk bayar. Kalau sudah bayar, paket aktif otomatis.',
            });
          }
          if (method === 'BALANCE') {
            return sendJson(res, 200, {
              ok: true, method, title, amount,
              message: 'Permintaan pembelian terkirim. Kalau pulsa cukup, paket aktif dan ada SMS konfirmasi dari XL.',
            });
          }
          if (method === 'OVO') {
            return sendJson(res, 200, {
              ok: true, method, title, amount,
              message: 'Transaksi OVO dibuat. Buka aplikasi OVO dan selesaikan pembayaran di sana.',
            });
          }
          const deeplink = resBuy.data && resBuy.data.deeplink;
          return sendJson(res, 200, {
            ok: true, method, title, amount,
            deeplink: deeplink && /^https?:\/\//i.test(deeplink) ? deeplink : null,
            message: 'Transaksi dibuat. Tekan tombol bayar untuk menyelesaikan.',
          });
        } finally {
          buyLocks.delete(id);
        }
      }
      return sendError(res, 404, 'Endpoint XL tidak ditemukan.');
    } catch (err) {
      const status = Number(err && err.status) || 502;
      let message = (err && err.message) || 'Terjadi kesalahan. Coba lagi.';
      if (message.includes('REQUEST_NOT_ALLOWED')) {
        message = 'Paket ini tidak dibuka server XL untuk dibeli dari sini. Biasanya paket bonus atau paket yang sudah aktif.';
      } else if (message.includes('GENERAL_ERROR_HANDLER')) {
        message = 'Server XL lagi error. Coba lagi sebentar lagi.';
      }
      return sendError(res, status, message);
    }
  }

  return { handle };
}

module.exports = { createXlWeb, XL_COOKIE };
