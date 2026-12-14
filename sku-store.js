'use strict';
/** Penyimpanan perubahan katalog oleh admin (file JSON persisten). */
const fs = require('node:fs');
const path = require('node:path');

function cleanSku(input, existing = {}) {
  const src = { ...existing, ...(input || {}) };
  const code = String(src.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,63}$/.test(code)) throw Object.assign(new Error('Kode SKU tidak valid.'), { status: 400 });
  const name = String(src.name || '').trim().slice(0, 160);
  if (!name) throw Object.assign(new Error('Nama paket wajib diisi.'), { status: 400 });
  const price = Math.round(Number(src.price));
  if (!Number.isFinite(price) || price <= 0 || price > 10000000) throw Object.assign(new Error('Harga tidak valid.'), { status: 400 });
  const hotRank = Math.max(0, Math.min(99, Math.floor(Number(src.hotRank) || 0)));
  return {
    code, name,
    category: String(src.category || 'Lainnya').trim().slice(0, 80) || 'Lainnya',
    subcategory: String(src.subcategory || '').trim().slice(0, 80),
    price,
    validity: String(src.validity || '').trim().slice(0, 60),
    quota: String(src.quota || '').trim().slice(0, 120),
    packType: String(src.packType || '0').slice(0, 20),
    addon: Boolean(src.addon), recurring: Boolean(src.recurring),
    purchaseModes: String(src.purchaseModes || 'balance|pulsa').slice(0, 60),
    hotRank,
  };
}

function applyOverrides(base, data) {
  const map = new Map();
  for (const sku of base || []) map.set(String(sku.code).toUpperCase(), { ...sku });
  for (const code of (data && data.deleted) || []) map.delete(String(code).toUpperCase());
  for (const sku of (data && data.upserts) || []) {
    const clean = cleanSku(sku, map.get(String(sku.code || '').toUpperCase()) || {});
    map.set(clean.code, { ...(map.get(clean.code) || {}), ...clean });
  }
  const hot = ((data && data.hotOrder) || []).map((c) => String(c).toUpperCase()).filter((c) => map.has(c));
  if (hot.length) {
    for (const sku of map.values()) sku.hotRank = 0;
    hot.forEach((code, i) => { map.get(code).hotRank = i + 1; });
  }
  return [...map.values()];
}

function createSkuStore(options = {}) {
  const file = options.file || process.env.SKU_STORE_FILE || path.join(__dirname, 'data', 'sku-overrides.json');
  let data = { upserts: [], deleted: [], hotOrder: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') data = { upserts: parsed.upserts || [], deleted: parsed.deleted || [], hotOrder: parsed.hotOrder || [] };
  } catch { /* belum ada / rusak: mulai kosong */ }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }
  return {
    file,
    data: () => JSON.parse(JSON.stringify(data)),
    upsert(sku) {
      const clean = cleanSku(sku);
      data.upserts = data.upserts.filter((s) => String(s.code).toUpperCase() !== clean.code);
      data.upserts.push(clean);
      data.deleted = data.deleted.filter((c) => String(c).toUpperCase() !== clean.code);
      save(); return clean;
    },
    remove(code) {
      const wanted = String(code || '').trim().toUpperCase();
      data.upserts = data.upserts.filter((s) => String(s.code).toUpperCase() !== wanted);
      if (!data.deleted.includes(wanted)) data.deleted.push(wanted);
      data.hotOrder = data.hotOrder.filter((c) => String(c).toUpperCase() !== wanted);
      save();
    },
    setHotOrder(codes) {
      const seen = new Set(); const out = [];
      for (const c of codes || []) { const code = String(c || '').trim().toUpperCase(); if (code && !seen.has(code)) { seen.add(code); out.push(code); } }
      data.hotOrder = out.slice(0, 24); save(); return data.hotOrder.slice();
    },
  };
}
module.exports = { createSkuStore, applyOverrides, cleanSku };
