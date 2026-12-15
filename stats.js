'use strict';
/* Statistik trafik/pemakaian per domain (15 Des 2026).
   - Pengunjung unik per hari: IP di-hash sha256 dengan garam tanggal WIB,
     IP mentah tidak pernah disimpan; hash beda tiap hari.
   - Request per hari per domain, aset statis tidak dihitung.
   - Simpan ringkas data/stats.json, retensi 30 hari, tulis tertunda
     (debounce 5 detik, atomik) supaya ringan di VPS 1 core.
   Dipakai server.js (Clipper+AI satu proses) dan disalin ke
   paketan-arkael (layanan terpisah) dengan domainnya sendiri. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RETENSI_HARI = 30;
const MAKS_HASH_PER_HARI = 20000; // pagar memori/file; di atas ini unik berhenti nambah
const ASET = /\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|mp4|mp3|map|txt|xml)$/i;

const wibDay = (t) => new Date((t == null ? Date.now() : t) + 7 * 36e5).toISOString().slice(0, 10);
const normHost = (h) => String(h || '').toLowerCase().split(':')[0].replace(/^www\./, '').trim();
const ipHash = (ip, day) => crypto.createHash('sha256').update(day + '|' + String(ip || 'x')).digest('hex').slice(0, 16);

function createStats(options = {}) {
  const file = options.file || path.join(__dirname, 'data', 'stats.json');
  const domains = (options.domains || []).map(normHost).filter(Boolean);
  let data = { days: {} };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && typeof j === 'object' && j.days && typeof j.days === 'object') data = j;
  } catch (e) { /* belum ada file: mulai kosong */ }

  let timer = null;
  const prune = () => {
    const batas = wibDay(Date.now() - (RETENSI_HARI - 1) * 864e5);
    for (const d of Object.keys(data.days)) if (d < batas) delete data.days[d];
  };
  const saveNow = () => {
    timer = null;
    try {
      prune();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp.' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    } catch (e) { /* statistik gagal simpan tidak boleh mengganggu layanan */ }
  };
  const saveSoon = () => { if (!timer) { timer = setTimeout(saveNow, 5000); if (timer.unref) timer.unref(); } };
  prune();

  /* Catat satu request. host di luar daftar domain masuk 'lainnya'
     (mis. localhost saat tes) supaya angka domain asli tetap bersih. */
  function hit(host, ip, pathname) {
    const p = String(pathname || '/');
    if (p === '/stats' || p === '/api/admin/stats' || p === '/api/health' || ASET.test(p)) return;
    const day = wibDay();
    const h = domains.includes(normHost(host)) ? normHost(host) : 'lainnya';
    const d = data.days[day] || (data.days[day] = {});
    const s = d[h] || (d[h] = { req: 0, ips: [] });
    s.req++;
    if (s.ips.length < MAKS_HASH_PER_HARI) {
      const hash = ipHash(ip, day);
      if (!s.ips.includes(hash)) s.ips.push(hash);
    }
    saveSoon();
  }

  /* Middleware Express (server.js). IP asli dari Cloudflare. */
  function middleware(q, r, next) {
    try {
      const ip = String(q.headers['cf-connecting-ip'] || String(q.headers['x-forwarded-for'] || '').split(',')[0] || q.ip || 'x').trim();
      hit(q.hostname || q.headers.host, ip, q.path);
    } catch (e) { /* abaikan */ }
    next();
  }

  /* Ringkasan siap tampil: per domain hari ini + tabel 30 hari. */
  function snapshot() {
    prune();
    const hariIni = wibDay();
    const hosts = [...domains, 'lainnya'];
    const perDomain = {};
    for (const h of hosts) {
      const s = (data.days[hariIni] || {})[h];
      perDomain[h] = { pengunjung: s ? s.ips.length : 0, request: s ? s.req : 0 };
    }
    const riwayat = Object.keys(data.days).sort().reverse().map((day) => {
      const row = { tanggal: day };
      for (const h of hosts) {
        const s = data.days[day][h];
        row[h] = { pengunjung: s ? s.ips.length : 0, request: s ? s.req : 0 };
      }
      return row;
    });
    return { tanggal: hariIni, perDomain, riwayat };
  }

  return { hit, middleware, snapshot, saveNow, _data: () => data };
}

/* Halaman /stats sederhana tanpa emoji. Data diambil dari
   /api/admin/stats memakai cookie sesi login yang sudah ada
   (admin Paket / developer Clipper-AI); tidak ada token yang
   diminta, disimpan, atau dikirim halaman ini. Bila sesi belum
   ada/bukan admin, arahkan ke halaman login web. */
function statsPage(judul, loginHref, loginLabel) {
  const href = String(loginHref || '/').replace(/"/g, '&quot;');
  const label = String(loginLabel || 'Login').replace(/[<>&"]/g, '');
  return '<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Statistik ' + judul + '</title><style>' +
    'body{font-family:system-ui,sans-serif;margin:0;background:#0f172a;color:#e2e8f0;padding:20px}' +
    'h1{font-size:20px;margin:0 0 4px}.sub{color:#94a3b8;font-size:13px;margin-bottom:16px}' +
    '.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:20px}' +
    '.card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:14px}' +
    '.card .n{font-size:26px;font-weight:700}.card .l{color:#94a3b8;font-size:12px}' +
    '.card .d{font-weight:600;font-size:13px;word-break:break-all;margin-bottom:6px}' +
    'table{border-collapse:collapse;width:100%;font-size:13px;background:#1e293b;border-radius:12px;overflow:hidden}' +
    'th,td{padding:8px 10px;text-align:right;border-bottom:1px solid #334155}th:first-child,td:first-child{text-align:left}' +
    'a.btn{display:inline-block;padding:10px 16px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#fff;text-decoration:none}' +
    '.err{color:#f87171}' +
    '</style></head><body><h1>Statistik ' + judul + '</h1>' +
    '<div class="sub" id="sub">Memuat...</div><div id="app"></div>' +
    '<script>' +
    'var esc=function(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",\'"\':"&quot;"}[c]})};' +
    'try{sessionStorage.removeItem("statsKey")}catch(e){}' +
    'function muat(){fetch("/api/admin/stats",{credentials:"same-origin"}).then(function(r){' +
    'if(r.status===401||r.status===403){document.getElementById("sub").textContent=r.status===403?"Akun yang sedang login bukan admin/developer.":"Belum login. Login dulu, lalu buka lagi halaman ini.";' +
    'document.getElementById("app").innerHTML=\'<a class="btn" href="' + href + '">' + label + '</a>\';return null}' +
    'return r.json()}).then(function(j){if(!j)return;render(j)}).catch(function(){' +
    'document.getElementById("sub").innerHTML=\'<span class="err">Gagal memuat statistik.</span>\'})}' +
    'function render(j){document.getElementById("sub").textContent="Hari ini ("+j.tanggal+" WIB) per domain. Pengunjung unik dari hash IP, IP asli tidak disimpan.";' +
    'var h=\'<div class="grid">\';Object.keys(j.perDomain).forEach(function(d){var s=j.perDomain[d];' +
    'h+=\'<div class="card"><div class="d">\'+esc(d)+\'</div><div class="n">\'+s.pengunjung+\'</div><div class="l">pengunjung unik hari ini</div>\'+' +
    '\'<div class="n" style="font-size:18px;margin-top:8px">\'+s.request+\'</div><div class="l">request hari ini</div></div>\'});' +
    'if(j.pemakaian){Object.keys(j.pemakaian).forEach(function(k){' +
    'h+=\'<div class="card"><div class="n">\'+esc(j.pemakaian[k])+\'</div><div class="l">\'+esc(k)+\'</div></div>\'})}' +
    'h+="</div>";if(j.catatan)h+=\'<div class="sub">\'+esc(j.catatan)+"</div>";' +
    'var ds=Object.keys(j.perDomain);h+="<table><tr><th>Tanggal</th>"+ds.map(function(d){return"<th>"+esc(d)+"<br>pengunjung / request</th>"}).join("")+"</tr>";' +
    'j.riwayat.forEach(function(r){h+="<tr><td>"+esc(r.tanggal)+"</td>"+ds.map(function(d){var s=r[d]||{pengunjung:0,request:0};return"<td>"+s.pengunjung+" / "+s.request+"</td>"}).join("")+"</tr>"});' +
    'h+="</table>";document.getElementById("app").innerHTML=h}' +
    'muat();setInterval(muat,60000);' +
    '</' + 'script></body></html>';
}

module.exports = { createStats, statsPage, wibDay, normHost, ipHash };
