'use strict';

/**
 * QRIS dinamis bayar digital markup — pola yang sama dengan Clipper
 * (pay.js): dua merchant GoPay/ShopeePay dari env QRIS_GOPAY /
 * QRIS_SHOPEE (QRIS_STATIC lama tetap dikenali), payload statis
 * di-parse TLV, tag 01 diubah jadi 12 (dinamis), tag 54 nominal
 * disisipkan sebelum tag 58, CRC16 tag 63 dihitung ulang.
 *
 * Payload statis TIDAK pernah di-hardcode di repo dan tidak pernah
 * dikirim sebagai teks ke frontend/log: yang keluar hanya gambar QR
 * (data URI PNG) berisi payload dinamis nominal order itu, sama
 * seperti QR yang memang harus dipindai pembeli.
 *
 * Nominal bayar = total (harga + markup) + kode unik 1..99 yang
 * tidak bentrok dengan order digital aktif lain, berlaku 15 menit.
 * Bukti pembayaran tetap disetujui manual oleh admin di bot;
 * modul ini tidak punya jalur approve apa pun.
 */

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const qrcode = require('./qrcode');

const PAYMENT_TTL_MS = 15 * 60 * 1000;
const MERCHANTS = {
  gopay: { id: 'gopay', label: 'GoPay', envName: 'QRIS_GOPAY' },
  shopee: { id: 'shopee', label: 'ShopeePay', envName: 'QRIS_SHOPEE' },
};

/* ---------------- TLV + CRC16 (pola Clipper) ---------------- */

function parseTlv(payload) {
  const text = String(payload || '').trim();
  if (!text) return null;
  const items = [];
  let i = 0;
  while (i < text.length) {
    if (i + 4 > text.length) return null;
    const tag = text.slice(i, i + 2);
    const lenText = text.slice(i + 2, i + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenText)) return null;
    const len = Number(lenText);
    if (i + 4 + len > text.length) return null;
    items.push([tag, text.slice(i + 4, i + 4 + len)]);
    i += 4 + len;
  }
  return items.length ? items : null;
}

function crc16(text) {
  let crc = 0xffff;
  for (let i = 0; i < text.length; i += 1) {
    crc ^= text.charCodeAt(i) << 8;
    for (let k = 0; k < 8; k += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function tagValue(items, tag) {
  const found = items.find((item) => item[0] === tag);
  return found ? found[1] : null;
}

/**
 * Payload statis dianggap valid hanya bila struktur EMV/QRIS-nya
 * utuh dan CRC tag 63 cocok. Payload rusak/salah tempel diperlakukan
 * sama seperti env kosong: pembayaran belum diaktifkan, bukan
 * diam-diam jatuh ke QR statis.
 */
function isValidStaticPayload(payload) {
  const items = parseTlv(payload);
  if (!items) return false;
  if (tagValue(items, '00') !== '01') return false;
  const pointOfInitiation = tagValue(items, '01');
  if (pointOfInitiation !== '11' && pointOfInitiation !== '12') return false;
  // Merchant account information: salah satu tag 26..51 wajib ada.
  if (!items.some(([tag]) => Number(tag) >= 26 && Number(tag) <= 51)) return false;
  if (!tagValue(items, '52')) return false;
  if (tagValue(items, '53') !== '360') return false; // mata uang IDR
  if (!tagValue(items, '58')) return false;
  if (!tagValue(items, '59')) return false;
  const crcTag = items[items.length - 1];
  if (!crcTag || crcTag[0] !== '63' || crcTag[1].length !== 4) return false;
  const text = String(payload).trim();
  return crc16(text.slice(0, -4)) === crcTag[1].toUpperCase();
}

/** Deteksi merchant dari tag 26, sama seperti prov() di Clipper. */
function detectMerchant(payload) {
  const items = parseTlv(payload) || [];
  const merchantAccount = String(tagValue(items, '26') || '').toUpperCase();
  if (merchantAccount.includes('SHOPEE')) return 'shopee';
  if (merchantAccount.includes('GO-JEK') || merchantAccount.includes('GOPAY')) return 'gopay';
  return '';
}

/**
 * Ubah payload statis jadi dinamis bernominal: buang tag 54/63 lama,
 * tag 01 jadi 12, sisipkan tag 54 sebelum tag 58, hitung ulang CRC.
 */
function dynamicPayload(staticPayload, amount) {
  const payAmount = Math.trunc(Number(amount));
  if (!Number.isFinite(payAmount) || payAmount <= 0) {
    throw Object.assign(new Error('Nominal pembayaran tidak valid.'), { status: 400 });
  }
  const items = (parseTlv(staticPayload) || [])
    .filter(([tag]) => tag !== '54' && tag !== '63')
    .map(([tag, value]) => (tag === '01' ? ['01', '12'] : [tag, value]));
  if (!items.some(([tag]) => tag === '01')) {
    const at = items.findIndex(([tag]) => tag === '00');
    items.splice(at < 0 ? 0 : at + 1, 0, ['01', '12']);
  }
  const amountText = String(payAmount);
  const countryAt = items.findIndex(([tag]) => tag === '58');
  items.splice(countryAt < 0 ? items.length : countryAt, 0, ['54', amountText]);
  const body = items
    .map(([tag, value]) => tag + String(value.length).padStart(2, '0') + value)
    .join('') + '6304';
  return body + crc16(body);
}

/* ---------------- gambar QR PNG server-side ---------------- */

const CRC32_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/**
 * qrcode.js di repo ini hanya bisa data URI GIF, jadi PNG dibuat
 * sendiri dari modul QR-nya (isDark) + zlib bawaan Node: grayscale
 * 8-bit, skala 8px per modul, margin 4 modul (quiet zone).
 */
function qrPngDataUri(payload) {
  const qr = qrcode(0, 'M'); // typeNumber 0 = ukuran otomatis
  qr.addData(String(payload));
  qr.make();
  const modules = qr.getModuleCount();
  const scale = 8;
  const margin = 4;
  const size = (modules + margin * 2) * scale;
  const raw = Buffer.alloc(size * (size + 1));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size + 1);
    raw[rowStart] = 0; // filter: none
    const moduleRow = Math.floor(y / scale) - margin;
    for (let x = 0; x < size; x += 1) {
      const moduleCol = Math.floor(x / scale) - margin;
      const dark = moduleRow >= 0 && moduleRow < modules
        && moduleCol >= 0 && moduleCol < modules
        && qr.isDark(moduleRow, moduleCol);
      raw[rowStart + 1 + x] = dark ? 0 : 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // color type: grayscale
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + png.toString('base64');
}

/* ---------------- merchant dari env ---------------- */

function createQrisDyn(options = {}) {
  const env = options.env || process.env;
  const staticPayloads = { gopay: '', shopee: '' };
  if (env.QRIS_GOPAY) staticPayloads.gopay = String(env.QRIS_GOPAY).trim();
  if (env.QRIS_SHOPEE) staticPayloads.shopee = String(env.QRIS_SHOPEE).trim();
  if (env.QRIS_STATIC) {
    // Env lama: kenali merchant-nya; payload spesifik merchant menang.
    const detected = detectMerchant(env.QRIS_STATIC) || 'gopay';
    if (!staticPayloads[detected]) staticPayloads[detected] = String(env.QRIS_STATIC).trim();
  }
  for (const id of Object.keys(staticPayloads)) {
    if (staticPayloads[id] && !isValidStaticPayload(staticPayloads[id])) {
      staticPayloads[id] = ''; // rusak = belum diaktifkan, jangan dipakai
    }
  }

  const imageCache = new Map(); // "merchant:nominal" -> data URI PNG

  function isAvailable(merchant) {
    return Boolean(MERCHANTS[merchant] && staticPayloads[merchant]);
  }

  function availableMerchants() {
    return Object.values(MERCHANTS)
      .filter((merchant) => isAvailable(merchant.id))
      .map(({ id, label }) => ({ id, label }));
  }

  function merchantLabel(merchant) {
    return MERCHANTS[merchant] ? MERCHANTS[merchant].label : '';
  }

  /**
   * Merchant pilihan pembeli. Kosong hanya diterima bila tepat satu
   * merchant aktif; env kosong/rusak = error jujur belum diaktifkan,
   * tidak ada fallback QR statis diam-diam.
   */
  function resolveMerchant(requested) {
    const wanted = String(requested || '').trim().toLowerCase();
    if (wanted) {
      if (!MERCHANTS[wanted]) {
        throw Object.assign(
          new Error('Pilihan pembayaran tidak dikenal. Pilih GoPay atau ShopeePay.'),
          { status: 400 },
        );
      }
      if (!isAvailable(wanted)) {
        throw Object.assign(
          new Error(
            'Pembayaran QRIS dinamis ' + MERCHANTS[wanted].label
            + ' belum diaktifkan admin. Hubungi admin lewat bot Telegram.',
          ),
          { status: 503 },
        );
      }
      return wanted;
    }
    const available = availableMerchants();
    if (!available.length) {
      throw Object.assign(
        new Error('Pembayaran QRIS dinamis belum diaktifkan admin. Hubungi admin lewat bot Telegram.'),
        { status: 503 },
      );
    }
    if (available.length > 1) {
      throw Object.assign(
        new Error('Pilih dulu mau bayar pakai GoPay atau ShopeePay.'),
        { status: 400 },
      );
    }
    return available[0].id;
  }

  function qrImage(merchant, payAmount) {
    if (!isAvailable(merchant)) return null;
    const key = merchant + ':' + payAmount;
    if (!imageCache.has(key)) {
      if (imageCache.size >= 200) imageCache.clear();
      imageCache.set(key, qrPngDataUri(dynamicPayload(staticPayloads[merchant], payAmount)));
    }
    return imageCache.get(key);
  }

  return { isAvailable, availableMerchants, merchantLabel, resolveMerchant, qrImage };
}

/* ---------------- order digital bernominal unik ---------------- */

/** Status yang nominal uniknya masih terkunci (belum selesai). */
const RESERVED_STATUSES = ['pending_proof', 'proof_received', 'approved'];

/**
 * Nominal unik total+1..99 yang tidak dipakai order digital aktif
 * lain (semua merchant, supaya admin tidak bingung mencocokkan
 * mutasi). Mulai dari titik acak supaya tidak selalu +1.
 */
function allocatePayAmount(total, reservedAmounts) {
  const reserved = reservedAmounts instanceof Set ? reservedAmounts : new Set(reservedAmounts || []);
  const start = crypto.randomInt(1, 100);
  for (let step = 0; step < 99; step += 1) {
    const uniqueCode = ((start - 1 + step) % 99) + 1;
    const payAmount = total + uniqueCode;
    if (!reserved.has(payAmount)) return { payAmount, uniqueCode };
  }
  throw Object.assign(
    new Error('Nominal unik pembayaran sedang penuh. Coba lagi beberapa menit.'),
    { status: 503 },
  );
}

/**
 * Buat/ambil order digital untuk mdn+key. Satu order aktif per
 * nomor+paket seperti sebelumnya:
 * - proof_received/approved: dikembalikan apa adanya (keputusan
 *   admin di bot yang menentukan, web tidak bisa mengubahnya);
 * - pending_proof merchant & total sama: QR yang sama, tidak
 *   memperpanjang masa berlaku diam-diam;
 * - pending_proof ganti merchant / order lama tanpa nominal unik /
 *   harga berubah: diterbitkan ulang di order yang sama dengan
 *   nominal unik + masa berlaku 15 menit baru (QR lama jangan
 *   dibayar lagi).
 * Seluruh fungsi sinkron: cek bentrok + simpan tidak disela await,
 * jadi dua request bersamaan di proses yang sama tidak bisa
 * mengambil nominal yang sama.
 */
function issueDigitalOrder({ orders, qris, mdn, key, operator, packageName, basePrice, markup, merchant: requestedMerchant, now = Date.now }) {
  const total = Number(basePrice) + Number(markup);
  const existing = orders.findActive(mdn, key);
  if (existing && existing.status !== 'pending_proof') return existing;

  const merchant = qris.resolveMerchant(requestedMerchant);
  if (existing
    && existing.merchant === merchant
    && Number(existing.payAmount) > Number(existing.total || 0)
    && Number(existing.total) === total) {
    return existing;
  }

  const reserved = new Set(
    orders.all()
      .filter((order) => order.kind === 'digital'
        && RESERVED_STATUSES.includes(order.status)
        && (!existing || order.id !== existing.id)
        && Number(order.payAmount) > 0)
      .map((order) => Number(order.payAmount)),
  );
  const { payAmount, uniqueCode } = allocatePayAmount(total, reserved);
  const expiresAt = new Date(now() + PAYMENT_TTL_MS).toISOString();
  const fields = {
    fee: payAmount, // nominal yang benar-benar harus masuk, untuk admin di bot
    basePrice: Number(basePrice),
    markup: Number(markup),
    total,
    payAmount,
    uniqueCode,
    merchant,
    expiresAt,
  };
  if (existing) {
    return orders.update(
      existing.id,
      { ...fields, reissuedAt: new Date(now()).toISOString() },
      { ifStatus: 'pending_proof' },
    );
  }
  return orders.create({
    mdn,
    sku: key,
    kind: 'digital',
    operator,
    packageName,
    ttlMs: PAYMENT_TTL_MS,
    ...fields,
  });
}

/**
 * Tampilan order untuk frontend. QR dinamis hanya saat menunggu
 * bukti; setelah bukti masuk/disetujui QR tidak ditampilkan lagi.
 * Payload tidak pernah ikut sebagai teks.
 */
function digitalOrderView(order, { qris, digitalMarkup, botUsername, botUrl, includeQr = true, now = Date.now } = {}) {
  const payAmount = Number(order.payAmount) > 0 ? Number(order.payAmount) : null;
  const showQr = includeQr && order.status === 'pending_proof' && payAmount && order.merchant;
  return {
    ok: true,
    orderId: order.id,
    operator: order.operator || '',
    packageName: order.packageName || '',
    basePrice: order.basePrice || 0,
    markup: order.markup || digitalMarkup,
    total: order.total || order.fee || 0,
    fee: order.fee,
    payAmount,
    uniqueCode: Number(order.uniqueCode) || (payAmount ? payAmount - (order.total || 0) : null),
    merchant: order.merchant || null,
    merchantLabel: order.merchant ? qris.merchantLabel(order.merchant) : null,
    availableMerchants: qris.availableMerchants(),
    qrImage: showQr ? qris.qrImage(order.merchant, payAmount) : null,
    status: order.status,
    botUsername,
    botUrl,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    serverNow: new Date(now()).toISOString(),
  };
}

module.exports = {
  PAYMENT_TTL_MS,
  MERCHANTS,
  parseTlv,
  crc16,
  isValidStaticPayload,
  detectMerchant,
  dynamicPayload,
  qrPngDataUri,
  createQrisDyn,
  allocatePayAmount,
  issueDigitalOrder,
  digitalOrderView,
};
