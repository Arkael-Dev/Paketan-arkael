'use strict';

/* Arkael Paket — frontend vanilla, tanpa build step. */

const $ = (id) => document.getElementById(id);

const state = {
  me: null,
  catalog: null,
  category: null,
  subcategory: null,
  categoryPage: 0,
  categoryPages: 1,
  searchQuery: '',
  searchPage: 0,
  searchPages: 1,
  detail: null,
  qrisTimer: null,
  adminFeeTimer: null,
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRp(value) {
  return 'Rp ' + Number(value || 0).toLocaleString('id-ID');
}

function showAlert(message, type) {
  const el = $('alert');
  el.textContent = message;
  el.className = 'alert' + (type ? ' ' + type : '');
  el.classList.remove('hidden');
  /* picu ulang animasi meluncur masuk */
  el.classList.remove('alert-in');
  void el.offsetWidth;
  el.classList.add('alert-in');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function hideAlert() {
  $('alert').classList.add('hidden');
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || !data || data.ok === false) {
    const message = (data && data.error) || 'Terjadi kesalahan. Coba lagi.';
    const err = new Error(message);
    err.status = res.status;
    err.raw = data && data.raw ? data.raw : null;
    throw err;
  }
  return data;
}

function setBusy(button, busy, busyText) {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = busyText || 'Memproses...';
    button.disabled = true;
    button.classList.add('is-busy');
  } else {
    button.textContent = button.dataset.originalText || button.textContent;
    button.disabled = false;
    button.classList.remove('is-busy');
  }
}

/* ---------------- login ---------------- */

async function requestOtp() {
  const mdn = $('input-mdn').value.trim();
  if (!mdn) throw new Error('Masukkan nomor Smartfren kamu.');
  await api('/api/auth/otp', { method: 'POST', body: { mdn } });
  $('form-verify').classList.remove('hidden');
  $('input-otp').focus();
  showAlert('Kode OTP dikirim lewat SMS ke nomor kamu.', 'success');
}

$('form-otp').addEventListener('submit', async (event) => {
  event.preventDefault();
  hideAlert();
  const btn = $('btn-otp');
  setBusy(btn, true, 'Mengirim...');
  try {
    await requestOtp();
  } catch (err) {
    showAlert(err.message, 'error');
  } finally {
    setBusy(btn, false);
  }
});

$('btn-otp-again').addEventListener('click', async () => {
  hideAlert();
  const btn = $('btn-otp-again');
  setBusy(btn, true, 'Mengirim...');
  try {
    await requestOtp();
  } catch (err) {
    showAlert(err.message, 'error');
  } finally {
    setBusy(btn, false);
  }
});

$('form-verify').addEventListener('submit', async (event) => {
  event.preventDefault();
  hideAlert();
  const btn = $('btn-verify');
  setBusy(btn, true, 'Memeriksa...');
  try {
    await api('/api/auth/verify', {
      method: 'POST',
      body: { mdn: $('input-mdn').value.trim(), otp: $('input-otp').value.trim() },
    });
    await enterApp();
  } catch (err) {
    showAlert(err.message, 'error');
  } finally {
    setBusy(btn, false);
  }
});

$('btn-logout').addEventListener('click', async () => {
  stopQrisPolling();
  stopAdminFeePolling();
  stopDigitalPolling();
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
  } catch {
    /* abaikan */
  }
  state.me = null;
  state.catalog = null;
  $('form-verify').classList.add('hidden');
  $('input-otp').value = '';
  hideAlert();
  showGuest();
  loadCatalog().catch((err) => showAlert(err.message, 'error'));
});

/* ---------------- dashboard ---------------- */

function renderMe() {
  const me = state.me;
  $('acc-mdn').textContent = me.mdn || '-';
  $('acc-admin').classList.toggle('hidden', !me.isAdmin);
  $('tab-admin').classList.toggle('hidden', !me.isAdmin);
  ['tab-poin','tab-riwayat','tab-akun'].forEach((id) => $(id).classList.remove('hidden'));
  $('acc-points').textContent = me.points ? Number(me.points.points).toLocaleString('id-ID') + ' poin' : '-';
  $('acc-tier').textContent = (me.points && me.points.tier) || '-';
  $('acc-offer').textContent = me.offerName || '-';
  renderGrid($('grid-recommended'), me.recommended || []);
  $('acc-activity').innerHTML = (me.recentActivity || []).length ? me.recentActivity.map(historyRow).join('') : 'Belum ada aktivitas.';
  $('account-detail').innerHTML = '<div class="detail-rows">' +
    [['Nomor', me.mdn], ['Status', me.statusLabel], ['Masa aktif sampai', me.validUntil], ['Pulsa', formatRp(me.balance)], ['SmartPoin', me.points ? me.points.points + ' poin' : '-'], ['Level', (me.points && me.points.tier) || '-'], ['Jenis', me.isAdmin ? 'Admin' : 'Pengguna']].map((r) => '<div class="detail-row"><span>' + esc(r[0]) + '</span><span>' + esc(r[1] || '-') + '</span></div>').join('') + '</div>';
  $('acc-balance').textContent = formatRp(me.balance);
  $('acc-valid').textContent = me.validUntil || '-';
  $('acc-status').textContent = me.statusLabel || '-';

  const wrap = $('acc-active');
  const packages = (me.activePlan && me.activePlan.packages) || [];
  const benefits = (me.activePlan && me.activePlan.benefits) || [];
  if (!packages.length && !benefits.length) {
    wrap.innerHTML = '<div class="muted small">Paket aktif</div><div class="muted">Belum ada paket aktif.</div>';
    return;
  }
  let html = '<div class="muted small">Paket aktif</div><ul>';
  let liIndex = 0;
  for (const pkg of packages) {
    html += '<li style="--i:' + Math.min(liIndex++, 11) + '">' + esc(pkg.name) +
      (pkg.expires ? ' — sampai ' + esc(pkg.expires) : '') + '</li>';
  }
  for (const ben of benefits) {
    html += '<li style="--i:' + Math.min(liIndex++, 11) + '">' + esc(ben.label) +
      (ben.amount ? ': ' + esc(ben.amount) : '') +
      (ben.expires ? ' — sampai ' + esc(ben.expires) : '') + '</li>';
  }
  html += '</ul>';
  wrap.innerHTML = html;
}

async function loadMe() {
  state.me = await api('/api/me');
  renderMe();
}

$('btn-refresh').addEventListener('click', async () => {
  const btn = $('btn-refresh');
  setBusy(btn, true, 'Memperbarui...');
  try {
    await loadMe();
    hideAlert();
  } catch (err) {
    showAlert(err.message, 'error');
  } finally {
    setBusy(btn, false);
  }
});

/* ---------------- katalog ---------------- */

function pkgCard(pkg, index) {
  const meta = [];
  const quota =
    pkg.quota ||
    (Array.isArray(pkg.benefits) && pkg.benefits[0] ? pkg.benefits[0].value : '');
  if (quota) meta.push(esc(quota));
  const badges =
    (pkg.validity ? '<span class="pkg-validity">' + esc(pkg.validity) + '</span>' : '') +
    (pkg.adminOnly ? '<span class="pkg-tag">Khusus Admin</span>' : '');
  const isAdmin = Boolean(state.me && state.me.isAdmin);
  const feeNote =
    pkg.adminOnly && !isAdmin
      ? '<div class="pkg-fee-note">Biaya admin ' + formatRp(pkg.adminFee || 5000) + '</div>'
      : '';
  return (
    '<button class="pkg-card' + (pkg.adminOnly ? ' pkg-card-admin' : '') +
    '" type="button" style="--i:' + Math.min(index || 0, 11) +
    '" data-code="' + esc(pkg.code) + '">' +
    '<div class="pkg-name">' + esc(pkg.name) + '</div>' +
    (badges ? '<div class="pkg-badges">' + badges + '</div>' : '') +
    '<div class="pkg-price">' + formatRp(pkg.price) + '</div>' +
    (meta.length ? '<div class="pkg-meta">' + meta.join('<br>') + '</div>' : '') +
    feeNote +
    '<span class="pkg-cta">Lihat Detail</span>' +
    '</button>'
  );
}

function renderGrid(el, packages) {
  el.innerHTML = packages.length
    ? packages.map((pkg, i) => pkgCard(pkg, i)).join('')
    : '<p class="muted">Tidak ada paket di bagian ini.</p>';
  el.querySelectorAll('.pkg-card').forEach((card) => {
    card.addEventListener('click', () => openDetail(card.dataset.code));
  });
}

/* Skeleton shimmer saat daftar paket dimuat */
function skeletonGrid(el, count) {
  if (!el) return;
  let html = '';
  for (let i = 0; i < (count || 6); i += 1) {
    html +=
      '<div class="skeleton-card" aria-hidden="true">' +
      '<div class="sk-line w80"></div><div class="sk-line w60"></div>' +
      '<div class="sk-line w40"></div></div>';
  }
  el.innerHTML = html;
}

const DETAIL_LOADING =
  '<div class="sk-detail" aria-hidden="true">' +
  '<div class="sk-line w80"></div><div class="sk-line w40"></div>' +
  '<div class="sk-line"></div><div class="sk-line w60"></div></div>' +
  '<p class="muted">Memuat detail paket...</p>';

async function loadCatalog() {
  skeletonGrid($('grid-unlimited'), 6);
  skeletonGrid($('grid-hot'), 4);
  state.catalog = await api('/api/catalog');
  renderGrid($('grid-unlimited'), state.catalog.unlimited || []);
  renderGrid($('grid-hot'), state.catalog.hot || []);
  renderCategories();
}

function renderCategories() {
  const wrap = $('chips-category');
  const categories = state.catalog.categories || [];
  wrap.innerHTML = categories
    .map(
      (cat, i) =>
        '<button class="chip' + (state.category === cat.name ? ' active' : '') +
        '" type="button" style="--i:' + Math.min(i, 11) +
        '" data-category="' + esc(cat.name) + '">' +
        esc(cat.name) + ' (' + cat.count + ')</button>',
    )
    .join('');
  wrap.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => selectCategory(chip.dataset.category));
  });
  if (!state.category && categories.length) {
    selectCategory(categories[0].name);
  }
}

function renderSubcategories() {
  const wrap = $('chips-subcategory');
  const cat = (state.catalog.categories || []).find((c) => c.name === state.category);
  const subs = cat ? cat.subcategories : [];
  wrap.innerHTML = subs
    .map(
      (sub, i) =>
        '<button class="chip' + (state.subcategory === sub.name ? ' active' : '') +
        '" type="button" style="--i:' + Math.min(i, 11) +
        '" data-subcategory="' + esc(sub.name) + '">' +
        esc(sub.name || 'Umum') + ' (' + sub.count + ')</button>',
    )
    .join('');
  wrap.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.subcategory = chip.dataset.subcategory;
      renderSubcategories();
      loadCategoryItems(true);
    });
  });
}

function selectCategory(name) {
  state.category = name;
  const cat = (state.catalog.categories || []).find((c) => c.name === name);
  state.subcategory = cat && cat.subcategories.length ? cat.subcategories[0].name : null;
  renderCategories();
  renderSubcategories();
  loadCategoryItems(true);
}

async function loadCategoryItems(reset) {
  if (reset) {
    state.categoryPage = 0;
    skeletonGrid($('grid-category'), 6);
  }
  const params = new URLSearchParams({
    category: state.category || '',
    page: String(state.categoryPage),
    perPage: '24',
  });
  if (state.subcategory !== null && state.subcategory !== undefined) {
    params.set('subcategory', state.subcategory);
  }
  try {
    const data = await api('/api/catalog?' + params.toString());
    state.categoryPages = data.pages;
    const grid = $('grid-category');
    if (reset) {
      renderGrid(grid, data.items);
    } else {
      const temp = document.createElement('div');
      renderGrid(temp, data.items);
      while (temp.firstChild) grid.appendChild(temp.firstChild);
    }
    $('btn-more-category').classList.toggle(
      'hidden',
      state.categoryPage + 1 >= state.categoryPages,
    );
  } catch (err) {
    const grid = $('grid-category');
    if (grid.querySelector('.skeleton-card')) grid.innerHTML = '';
    showAlert(err.message, 'error');
  }
}

$('btn-more-category').addEventListener('click', () => {
  state.categoryPage += 1;
  loadCategoryItems(false);
});

async function loadSearch(reset) {
  if (reset) {
    state.searchPage = 0;
    skeletonGrid($('grid-search'), 6);
  }
  const params = new URLSearchParams({
    q: state.searchQuery,
    page: String(state.searchPage),
    perPage: '24',
  });
  const data = await api('/api/catalog?' + params.toString());
  state.searchPages = data.pages;
  $('search-info').textContent = data.itemsTotal
    ? 'Ditemukan ' + data.itemsTotal + ' paket untuk "' + state.searchQuery + '".'
    : 'Tidak ada paket yang cocok dengan "' + state.searchQuery + '".';
  const grid = $('grid-search');
  if (reset) {
    renderGrid(grid, data.items);
  } else {
    const temp = document.createElement('div');
    renderGrid(temp, data.items);
    while (temp.firstChild) grid.appendChild(temp.firstChild);
  }
  $('btn-more-search').classList.toggle('hidden', state.searchPage + 1 >= state.searchPages);
}

$('form-search').addEventListener('submit', async (event) => {
  event.preventDefault();
  state.searchQuery = $('input-search').value.trim();
  if (!state.searchQuery) return;
  try {
    await loadSearch(true);
  } catch (err) {
    const grid = $('grid-search');
    if (grid.querySelector('.skeleton-card')) grid.innerHTML = '';
    showAlert(err.message, 'error');
  }
});

$('btn-more-search').addEventListener('click', async () => {
  state.searchPage += 1;
  try {
    await loadSearch(false);
  } catch (err) {
    showAlert(err.message, 'error');
  }
});

/* ---------------- tab ---------------- */

/* Indikator pill ungu bergeser mengikuti tab aktif */
function moveTabIndicator() {
  const indicator = $('tab-indicator');
  const active = document.querySelector('.tab.active');
  if (!indicator || !active) return;
  indicator.style.width = active.offsetWidth + 'px';
  indicator.style.height = active.offsetHeight + 'px';
  indicator.style.transform =
    'translate(' + active.offsetLeft + 'px,' + (active.offsetTop - 4) + 'px)';
  indicator.style.opacity = '1';
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    moveTabIndicator();
    tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    ['unlimited', 'hot', 'categories', 'allsku', 'search', 'xl', 'poin', 'riwayat', 'akun', 'admin'].forEach((name) => {
      const panel = $('panel-' + name);
      const show = name === tab.dataset.tab;
      panel.classList.toggle('hidden', !show);
      if (show) {
        if (name === 'allsku') loadAllSku().catch((e) => showAlert(e.message, 'error'));
        if (name === 'poin') loadPoin().catch((e) => showAlert(e.message, 'error'));
        if (name === 'riwayat') loadHistory().catch((e) => showAlert(e.message, 'error'));
        if (name === 'xl') loadXlMe().catch(() => {});
        panel.classList.remove('panel-enter');
        void panel.offsetWidth;
        panel.classList.add('panel-enter');
      }
    });
  });
});

window.addEventListener('resize', moveTabIndicator);

/* ---------------- detail & beli ---------------- */

function openModal(html) {
  const modal = $('modal');
  const wasHidden = modal.classList.contains('hidden');
  const body = $('modal-body');
  body.innerHTML = html;
  modal.classList.remove('hidden');
  if (wasHidden) {
    /* modal masuk: latar blur memudar, kartu slide+fade */
    modal.classList.remove('modal-open');
    void modal.offsetWidth;
    modal.classList.add('modal-open');
  } else {
    /* ganti isi modal (detail/konfirmasi/error/sukses): fade halus */
    body.classList.remove('modal-body-swap');
    void body.offsetWidth;
    body.classList.add('modal-body-swap');
  }
}

function closeModal() {
  stopQrisPolling();
  stopAdminFeePolling();
  stopDigitalPolling();
  $('modal').classList.add('hidden');
  $('modal').classList.remove('modal-open');
  $('modal-body').innerHTML = '';
  state.detail = null;
  try {
    if (new URLSearchParams(window.location.search).get('code')) {
      window.history.replaceState(null, '', '/');
    }
  } catch {
    /* abaikan */
  }
}

$('modal-close').addEventListener('click', closeModal);
$('modal-backdrop').addEventListener('click', closeModal);

async function openDetail(code) {
  try {
    window.history.replaceState(null, '', '/?code=' + encodeURIComponent(code));
  } catch {
    /* abaikan */
  }
  openModal(DETAIL_LOADING);
  try {
    const data = await api('/api/package/' + encodeURIComponent(code));
    renderDetail(data.package, data.balance);
  } catch (err) {
    openModal('<h2 id="modal-title">Gagal Memuat Paket</h2><p class="muted">' + esc(err.message) + '</p>');
  }
}

$('form-admin-sku').addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = $('input-admin-sku').value.trim();
  if (!code) return;
  openModal(DETAIL_LOADING);
  try {
    const data = await api('/api/admin/sku', { method: 'POST', body: { code } });
    renderDetail(data.package, data.balance);
  } catch (err) {
    openModal('<h2 id="modal-title">Gagal Memuat Paket</h2><p class="muted">' + esc(err.message) + '</p>');
  }
});

function renderDetail(pkg, balance) {
  state.detail = pkg;
  const isAdmin = Boolean(state.me && state.me.isAdmin);
  const rows = [];
  rows.push(['Kode paket', esc(pkg.code)]);
  if (pkg.category) {
    rows.push(['Kategori', esc(pkg.category) + (pkg.subcategory ? ' / ' + esc(pkg.subcategory) : '')]);
  }
  if (pkg.validity) rows.push(['Masa berlaku', esc(pkg.validity)]);
  const quota =
    pkg.quota ||
    (Array.isArray(pkg.benefits) && pkg.benefits[0] ? pkg.benefits[0].value : '');
  if (quota) rows.push(['Kuota', esc(quota)]);
  if (balance !== null && balance !== undefined) {
    rows.push(['Pulsa kamu', formatRp(balance)]);
    rows.push(['Pulsa sesudah beli', formatRp(Math.max(0, balance - pkg.price))]);
  }

  const priceNote = pkg.priceSource === 'catalog'
    ? '<p class="pay-note">Harga dari katalog; harga server bisa berbeda saat checkout.</p>'
    : '';

  const benefits = Array.isArray(pkg.benefits)
    ? pkg.benefits.filter((benefit) => benefit && benefit.label && benefit.value)
    : [];
  let packageInfo = '';
  if (pkg.description) {
    packageInfo += '<p class="detail-description">' + esc(pkg.description) + '</p>';
  }
  if (benefits.length) {
    packageInfo +=
      '<div class="detail-benefits"><h3>Benefit Paket</h3><ul>' +
      benefits
        .map(
          (benefit) =>
            '<li><span>' + esc(benefit.label) + '</span><strong>' +
            esc(benefit.value) + '</strong></li>',
        )
        .join('') +
      '</ul></div>';
  }
  if (!pkg.description && !benefits.length) {
    packageInfo +=
      '<p class="detail-info-note">Deskripsi lengkap paket tidak tersedia dari server Smartfren saat ini.</p>';
  }
  if (pkg.recurring) {
    packageInfo +=
      '<p class="detail-recurring">Paket ini berlangganan otomatis. Periksa syaratnya sebelum membeli.</p>';
  }
  if (pkg.tncUrl && /^https?:\/\//i.test(pkg.tncUrl)) {
    packageInfo +=
      '<p class="detail-tnc"><a href="' + esc(pkg.tncUrl) +
      '" target="_blank" rel="noopener">Syarat &amp; Ketentuan</a></p>';
  }

  const isGuest = !state.me;
  const needsAdminFee = Boolean(pkg.adminOnly && !isAdmin && !isGuest);
  let payArea;
  if (isGuest) {
    // Tamu boleh melihat detail; membeli wajib masuk dulu.
    payArea =
      '<div id="pay-area">' +
      (pkg.adminOnly
        ? '<p class="pay-note">Paket khusus admin: ada biaya admin ' +
          formatRp(pkg.adminFee || 5000) +
          ' yang dibayar ke QRIS admin dan disetujui admin sebelum harga paket dipotong dari pulsa kamu.</p>'
        : '') +
       '<button id="btn-login-to-buy" class="btn btn-primary btn-block" type="button">' + (pkg.adminOnly ? 'Masuk untuk Bayar Biaya Admin' : 'Bayar QRIS / E-Wallet') + '</button>' +
      '<p class="pay-note">Masuk pakai nomor Smartfren dan kode OTP dulu. QRIS bisa dibayar pakai DANA, GoPay, OVO, ShopeePay, dan bank.</p>' +
      '</div>';
  } else if (needsAdminFee) {
    // Paket khusus admin untuk non-admin: alur biaya admin, bukan QRIS
    // Smartfren. Tombol potong pulsa muncul setelah order disetujui.
    payArea = '<div id="admin-fee-area">' + adminFeeIntroHtml(pkg) + '</div>';
  } else {
    let pulsaButton;
    if (!isAdmin) {
      pulsaButton =
        '<button class="btn btn-block" type="button" disabled>Bayar Potong Pulsa</button>' +
        '<p class="pay-note">Bayar potong pulsa khusus admin. Silakan bayar pakai QRIS.</p>';
    } else if (!pkg.canPayPulsa) {
      pulsaButton =
        '<button class="btn btn-block" type="button" disabled>Bayar Potong Pulsa</button>' +
        '<p class="pay-note">Paket ini tidak bisa dibayar potong pulsa.</p>';
    } else {
      pulsaButton = '<button id="btn-buy-pulsa" class="btn btn-block" type="button">Bayar Potong Pulsa</button>';
    }
    // Paket khusus admin ditolak QRIS Smartfren (ER 10, terbukti live):
    // jangan tawarkan QRIS, hanya potong pulsa.
    payArea =
      '<div id="pay-area">' +
      pulsaButton +
      (pkg.adminOnly
        ? '<p class="pay-note">Paket ini hanya bisa dibayar potong pulsa, QRIS Smartfren menolaknya.</p>'
        : isAdmin
          ? '<button id="btn-buy-qris" class="btn btn-primary btn-block" type="button">Bayar QRIS / E-Wallet</button>'
          : '<button id="btn-digital" class="btn btn-primary btn-block" type="button">Bayar Digital (Admin) ' +
            formatRp(pkg.digitalTotal || pkg.price + 1500) + '</button>' +
            '<p class="pay-note">Harga paket ' + formatRp(pkg.price) + ' + biaya digital ' +
            formatRp(pkg.digitalMarkup || 1500) + ' + kode unik 1-99. Pilih GoPay atau ShopeePay, bayar tepat nominal unik QRIS dinamisnya (berlaku 15 menit), kirim bukti, admin setujui, lalu paket dibelikan ke nomor kamu. Bayar pulsa tetap harga asli.</p>' +
            '<div id="digital-area"></div>') +
      '</div>';
  }

  openModal(
    '<h2 id="modal-title">' + esc(pkg.name) + '</h2>' +
    (pkg.adminOnly ? '<span class="pkg-tag">Khusus Admin</span>' : '') +
    (pkg.validity
      ? '<div class="detail-validity">Masa berlaku <strong>' + esc(pkg.validity) + '</strong></div>'
      : '') +
    '<div class="detail-price">' + formatRp(pkg.price) + '</div>' +
    priceNote +
    packageInfo +
    '<div class="detail-rows">' +
    rows.map((r) => '<div class="detail-row"><span>' + r[0] + '</span><span>' + r[1] + '</span></div>').join('') +
    '</div>' +
    payArea +
    // Deeplink mySF khusus admin (pkg.mysfUrl hanya dikirim server ke admin):
    // user biasa/tamu tidak menerima tautan ini sama sekali.
    (isAdmin && pkg.mysfUrl
      ? '<a class="btn btn-block" href="' + esc(pkg.mysfUrl) +
        '" target="_blank" rel="noopener">Buka di mySF</a>' +
        '<p class="pay-note">Membuka detail paket ini di aplikasi mySF.</p>'
      : ''),
  );

  const btnLoginToBuy = $('btn-login-to-buy');
  if (btnLoginToBuy) btnLoginToBuy.addEventListener('click', goToLogin);
  const btnPulsa = $('btn-buy-pulsa');
  if (btnPulsa) btnPulsa.addEventListener('click', confirmPulsa);
  const btnQris = $('btn-buy-qris');
  if (btnQris) btnQris.addEventListener('click', buyQris);
  const btnDigital = $('btn-digital');
  if (btnDigital) btnDigital.addEventListener('click', () => startDigitalOrder(pkg));
  if (needsAdminFee) initAdminFee(pkg);
}

/* ---------------- biaya admin paket khusus admin ---------------- */

const ADMIN_FEE_STATUS_TEXT = {
  pending_proof:
    'Menunggu bukti pembayaran. Kirim screenshot bukti + kode order ke bot Telegram.',
  proof_received: 'Bukti diterima. Menunggu persetujuan admin.',
  approved: 'Disetujui admin. Sekarang kamu bisa bayar potong pulsa.',
  rejected: 'Ditolak admin. Periksa bukti pembayaranmu, lalu buat order baru.',
  expired: 'Kode order kedaluwarsa. Buat order baru untuk melanjutkan.',
  used: 'Biaya admin sudah dipakai untuk pembelian paket ini.',
};

function adminFeeStorageKey(code) {
  return 'arkaelAdminFeeOrder:' + code;
}

function loadSavedOrderId(code) {
  try {
    return window.localStorage.getItem(adminFeeStorageKey(code)) || '';
  } catch {
    return '';
  }
}

function saveOrderId(code, orderId) {
  try {
    window.localStorage.setItem(adminFeeStorageKey(code), orderId);
  } catch {
    /* abaikan */
  }
}

function clearSavedOrderId(code) {
  try {
    window.localStorage.removeItem(adminFeeStorageKey(code));
  } catch {
    /* abaikan */
  }
}

function stopAdminFeePolling() {
  if (state.adminFeeTimer) {
    clearInterval(state.adminFeeTimer);
    state.adminFeeTimer = null;
  }
}

function adminFeeIntroHtml(pkg) {
  const fee = pkg.adminFee || 5000;
  return (
    '<div class="admin-fee-box">' +
    '<h3>Paket Khusus Admin</h3>' +
    '<p><strong>Admin tidak memotong pulsa kalian.</strong> Biaya admin <strong>' +
    formatRp(fee) +
    '</strong> dibayar ke QRIS admin sebagai biaya jasa membuka akses paket ini. Harga paket ' +
    formatRp(pkg.price) +
    ' dipotong dari pulsa nomor kamu sendiri saat kamu mengaktifkan paket, bukan oleh admin. Pastikan pulsa kamu cukup sebelum aktivasi. Persetujuan hanya sekali pakai.</p>' +
    '<ol class="admin-fee-steps">' +
    '<li>Tekan tombol di bawah, lalu bayar biaya admin ke QRIS yang tampil.</li>' +
    '<li>Kirim screenshot bukti pembayaran beserta kode order sebagai caption ke bot Telegram ' +
    '<a href="https://t.me/unlimitedpaket_bot" target="_blank" rel="noopener">@unlimitedpaket_bot</a>.</li>' +
    '<li>Setelah admin menyetujui, tombol potong pulsa aktif di sini dan di bot Telegram. Kamu yang menekan tombolnya, pulsa kamu yang terpotong untuk harga paket.</li>' +
    '</ol>' +
    '<div class="admin-fee-error hidden" role="alert"></div>' +
    '<button id="btn-admin-fee" class="btn btn-primary btn-block" type="button">Bayar Biaya Admin ' +
    formatRp(fee) +
    '</button>' +
    '</div>'
  );
}

function renderAdminFeeOrder(pkg, order) {
  const area = $('admin-fee-area');
  if (!area) return;
  state.adminFeeStatus = order.status;
  const statusText = ADMIN_FEE_STATUS_TEXT[order.status] || order.status;
  const showQris = order.status === 'pending_proof' || order.status === 'proof_received';
  const expiry =
    order.status === 'pending_proof' && order.expiresAt
      ? '<p class="muted small">Kirim bukti sebelum ' +
        esc(new Date(order.expiresAt).toLocaleString('id-ID')) +
        '.</p>'
      : '';
  let actions = '';
  if (order.status === 'approved') {
    actions =
      '<button id="btn-buy-pulsa" class="btn btn-primary btn-block" type="button">Bayar Potong Pulsa</button>';
  } else if (
    order.status === 'rejected' ||
    order.status === 'expired' ||
    order.status === 'used'
  ) {
    actions =
      '<button id="btn-admin-fee-new" class="btn btn-primary btn-block" type="button">Buat Order Baru</button>';
  }
  area.innerHTML =
    '<div class="admin-fee-box">' +
    '<h3>Biaya Admin ' + formatRp(order.fee || pkg.adminFee || 5000) + '</h3>' +
    (showQris
      ? '<div class="qr-wrap"><img alt="QRIS biaya admin" src="' +
        esc(order.qrisImageUrl || '/qris-admin.png') +
        '"></div>' +
        '<p class="muted small">Pindai QRIS di atas, bayar tepat ' +
        formatRp(order.fee || pkg.adminFee || 5000) +
        ', lalu kirim screenshot bukti pembayaran beserta kode order di bawah ini sebagai caption ke bot Telegram ' +
        '<a href="' + esc(order.botUrl || 'https://t.me/unlimitedpaket_bot') +
        '" target="_blank" rel="noopener">' + esc(order.botUsername || '@unlimitedpaket_bot') +
        '</a>.</p>'
      : '') +
    '<div class="muted small">Kode order kamu</div>' +
    '<div class="admin-fee-code">' + esc(order.orderId) + '</div>' +
    '<button id="btn-copy-order" class="btn btn-ghost btn-block" type="button">Salin Kode Order</button>' +
    expiry +
    '<div class="admin-fee-status is-' + esc(order.status) + '">' + esc(statusText) + '</div>' +
    '<div class="admin-fee-error hidden" role="alert"></div>' +
    actions +
    '</div>';

  const copyBtn = $('btn-copy-order');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(order.orderId);
        copyBtn.textContent = 'Kode Tersalin';
      } catch {
        copyBtn.textContent = order.orderId;
      }
    });
  }
  const pulsaBtn = $('btn-buy-pulsa');
  if (pulsaBtn) pulsaBtn.addEventListener('click', confirmPulsa);
  const newBtn = $('btn-admin-fee-new');
  if (newBtn) newBtn.addEventListener('click', () => startAdminFeeOrder(pkg));

  if (order.status === 'pending_proof' || order.status === 'proof_received') {
    pollAdminFeeOrder(pkg, order.orderId);
  } else {
    stopAdminFeePolling();
  }
}

function pollAdminFeeOrder(pkg, orderId) {
  stopAdminFeePolling();
  state.adminFeeTimer = setInterval(async () => {
    if (!$('admin-fee-area') || !state.detail || state.detail.code !== pkg.code) {
      stopAdminFeePolling();
      return;
    }
    try {
      const order = await api('/api/admin-fee/order/' + encodeURIComponent(orderId));
      if (!$('admin-fee-area') || !state.detail || state.detail.code !== pkg.code) {
        stopAdminFeePolling();
        return;
      }
      if (order.status !== state.adminFeeStatus) renderAdminFeeOrder(pkg, order);
    } catch {
      /* jaringan sesaat; lanjut polling */
    }
  }, 4000);
}

async function startAdminFeeOrder(pkg) {
  const btn = $('btn-admin-fee') || $('btn-admin-fee-new');
  setBusy(btn, true, 'Membuat order...');
  try {
    const order = await api('/api/admin-fee/order', {
      method: 'POST',
      body: { code: pkg.code },
    });
    saveOrderId(pkg.code, order.orderId);
    renderAdminFeeOrder(pkg, order);
  } catch (err) {
    setBusy(btn, false);
    const errorBox = document.querySelector('.admin-fee-error');
    if (errorBox) {
      errorBox.textContent = err.message;
      errorBox.classList.remove('hidden');
    } else {
      showAlert(err.message, 'error');
    }
  }
}

async function initAdminFee(pkg) {
  const startBtn = $('btn-admin-fee');
  if (startBtn) startBtn.addEventListener('click', () => startAdminFeeOrder(pkg));
  const savedId = loadSavedOrderId(pkg.code);
  if (!savedId) return;
  try {
    const order = await api('/api/admin-fee/order/' + encodeURIComponent(savedId));
    if (state.detail && state.detail.code === pkg.code && $('admin-fee-area')) {
      renderAdminFeeOrder(pkg, order);
    }
  } catch {
    clearSavedOrderId(pkg.code);
  }
}


/* ---------------- bayar digital markup admin ----------------
   QRIS dinamis GoPay/ShopeePay nominal unik (total + 1..99),
   berlaku 15 menit. Bukti tetap disetujui admin di bot; web hanya
   memantau status order (polling) dan menampilkan tombol lanjut
   beli paket begitu status berubah approved. Tidak ada jalur
   approve dari web. */

const DIGITAL_STATUS_TEXT = {
  pending_proof: 'Menunggu bukti pembayaran. Kirim screenshot bukti + kode order ke bot Telegram.',
  proof_received: 'Bukti diterima. Menunggu persetujuan admin.',
  approved: 'Disetujui admin. Lanjut beli paket di bawah ini.',
  rejected: 'Ditolak admin. Periksa bukti pembayaranmu, lalu buat order baru.',
  expired: 'Waktu bayar 15 menit habis. Buat order baru untuk melanjutkan.',
  used: 'Order digital sudah dipakai untuk pembelian paket ini.',
};

const DIGITAL_MERCHANTS = [
  { id: 'gopay', label: 'GoPay' },
  { id: 'shopee', label: 'ShopeePay' },
];

let digitalTimer = null;
let digitalCountdownTimer = null;
function stopDigitalPolling() {
  if (digitalTimer) { clearInterval(digitalTimer); digitalTimer = null; }
  if (digitalCountdownTimer) { clearInterval(digitalCountdownTimer); digitalCountdownTimer = null; }
}

/** Nominal persis dengan dua digit terakhir ditebalkan. */
function exactAmountHtml(amount) {
  const text = Number(amount || 0).toLocaleString('id-ID');
  const digits = text.replace(/\D/g, '');
  if (digits.length < 3) return 'Rp' + esc(text);
  let seen = 0;
  let html = '';
  for (const ch of text) {
    if (/\d/.test(ch)) {
      seen += 1;
      html += seen > digits.length - 2 ? '<strong>' + ch + '</strong>' : ch;
    } else {
      html += ch;
    }
  }
  return 'Rp' + html;
}

function renderDigitalChoice(onPick, errorMessage) {
  const area = $('digital-area');
  if (!area) return;
  stopDigitalPolling();
  area.innerHTML =
    '<div class="admin-fee-box"><h3>Pilih Cara Bayar Digital</h3>' +
    '<p class="muted small">Bayar pakai QRIS dinamis GoPay atau ShopeePay. Nominalnya harga paket + biaya digital + kode unik 1-99, berlaku 15 menit. Bayar tepat sampai digit terakhir, jangan dibulatkan.</p>' +
    (errorMessage ? '<div class="admin-fee-error" role="alert">' + esc(errorMessage) + '</div>' : '') +
    '<div style="display:grid;gap:8px">' +
    DIGITAL_MERCHANTS.map((merchant) =>
      '<button class="btn btn-primary btn-block" type="button" data-digital-merchant="' + merchant.id + '">Bayar pakai ' + merchant.label + '</button>').join('') +
    '</div></div>';
  area.querySelectorAll('[data-digital-merchant]').forEach((btn) => {
    btn.addEventListener('click', () => onPick(btn.dataset.digitalMerchant));
  });
}

function startDigitalCountdown(order) {
  if (digitalCountdownTimer) { clearInterval(digitalCountdownTimer); digitalCountdownTimer = null; }
  const el = $('digital-countdown');
  if (!el || !order.expiresAt) return;
  const deadline = Date.parse(order.expiresAt);
  const offset = order.serverNow ? Date.parse(order.serverNow) - Date.now() : 0;
  const tick = () => {
    const target = $('digital-countdown');
    if (!target) {
      if (digitalCountdownTimer) { clearInterval(digitalCountdownTimer); digitalCountdownTimer = null; }
      return;
    }
    const remaining = deadline - (Date.now() + offset);
    if (remaining <= 0) {
      target.textContent = 'Waktu bayar habis. Memeriksa status order...';
      if (digitalCountdownTimer) { clearInterval(digitalCountdownTimer); digitalCountdownTimer = null; }
      return;
    }
    const seconds = Math.ceil(remaining / 1000);
    const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
    const ss = String(seconds % 60).padStart(2, '0');
    target.textContent = 'Berlaku 15 menit, sisa waktu ' + mm + ':' + ss + '.';
  };
  tick();
  digitalCountdownTimer = setInterval(tick, 1000);
}

function renderDigitalOrder(order, handlers) {
  const area = $('digital-area');
  if (!area) return;
  const onApproved = typeof handlers === 'function' ? handlers : handlers && handlers.onApproved;
  const onMerchant = handlers && handlers.onMerchant;
  const onRetry = handlers && handlers.onRetry;
  const payAmount = Number(order.payAmount) > 0 ? Number(order.payAmount) : null;
  const showQris = order.status === 'pending_proof' && payAmount && order.qrImage;
  const merchantLabel = order.merchantLabel
    || (DIGITAL_MERCHANTS.find((m) => m.id === order.merchant) || {}).label
    || '';
  const otherMerchant = DIGITAL_MERCHANTS.find((m) => m.id !== order.merchant);
  area.innerHTML =
    '<div class="admin-fee-box"><h3>Bayar Digital ' + formatRp(payAmount || order.total) + '</h3>' +
    '<p class="muted small">Harga paket ' + formatRp(order.basePrice) + ' + biaya digital ' +
    formatRp(order.markup) + ' = ' + formatRp(order.total) +
    (payAmount ? ' + kode unik ' + formatRp(order.uniqueCode || payAmount - order.total) +
      ' = <b>' + formatRp(payAmount) + '</b>.' : '.') + '</p>' +
    (showQris
      ? '<div class="qr-wrap"><img alt="QRIS dinamis ' + esc(merchantLabel) + '" src="' + esc(order.qrImage) + '"></div>' +
        '<p class="muted small">Pindai QRIS dinamis ' + esc(merchantLabel) + ' di atas. Bayar tepat ' +
        exactAmountHtml(payAmount) + ' — nominal harus pas sampai digit terakhir, jangan dibulatkan dan jangan diubah.</p>' +
        '<p class="muted small" id="digital-countdown">Berlaku 15 menit.</p>' +
        '<p class="muted small">Setelah bayar, kirim screenshot bukti + kode order sebagai caption ke bot Telegram ' +
        '<a href="' + esc(order.botUrl || 'https://t.me/unlimitedpaket_bot') + '" target="_blank" rel="noopener">' +
        esc(order.botUsername || '@unlimitedpaket_bot') + '</a>. Admin memeriksa bukti di bot; halaman ini otomatis berubah begitu disetujui. Pulsa kamu tidak dipotong untuk bayar digital ini.</p>' +
        (onMerchant && otherMerchant
          ? '<button id="btn-digital-switch" class="btn btn-ghost btn-block" type="button">Ganti bayar pakai ' + otherMerchant.label + '</button>' +
            '<p class="pay-note">Mengganti merchant membuat QR dan nominal unik baru; QR lama jangan dibayar lagi.</p>'
          : '')
      : order.status === 'pending_proof'
        ? '<div class="admin-fee-error" role="alert">QRIS dinamis belum bisa ditampilkan. Pembayaran belum diaktifkan admin atau order lama sudah tidak berlaku; buat order baru atau hubungi admin lewat bot.</div>' +
          (onRetry ? '<button id="btn-digital-retry" class="btn btn-primary btn-block" type="button">Buat Order Baru</button>' : '')
        : '') +
    '<div class="muted small">Kode order kamu</div><div class="admin-fee-code">' + esc(order.orderId) + '</div>' +
    (payAmount && order.status !== 'pending_proof'
      ? '<p class="muted small">Nominal yang dibayar: bayar tepat ' + exactAmountHtml(payAmount) +
        (merchantLabel ? ' via ' + esc(merchantLabel) : '') + '.</p>'
      : '') +
    '<div class="admin-fee-status is-' + esc(order.status) + '">' +
    esc(DIGITAL_STATUS_TEXT[order.status] || order.status) + '</div>' +
    (order.status === 'approved' && onApproved
      ? '<button id="btn-digital-exec" class="btn btn-primary btn-block" type="button">Lanjut Beli Paket</button>' +
        '<p class="pay-note">Tombol ini membuat pembayaran paket harga asli dari akun kamu. Yang membayarnya admin dari uang yang sudah kamu kirim, bukan kamu bayar dua kali. Kirim hasil pembayaran ini ke admin lewat bot.</p>'
      : '') +
    ((order.status === 'rejected' || order.status === 'expired') && onRetry
      ? '<button id="btn-digital-retry" class="btn btn-primary btn-block" type="button">Buat Order Baru</button>'
      : '') +
    '</div>';
  const exec = $('btn-digital-exec');
  if (exec && onApproved) exec.addEventListener('click', onApproved);
  const switchBtn = $('btn-digital-switch');
  if (switchBtn && onMerchant && otherMerchant) {
    switchBtn.addEventListener('click', () => onMerchant(otherMerchant.id));
  }
  const retryBtn = $('btn-digital-retry');
  if (retryBtn && onRetry) retryBtn.addEventListener('click', onRetry);
  if (showQris) startDigitalCountdown(order);
}

function pollDigitalOrder(url, lastOrder, handlers) {
  stopDigitalPolling();
  let signature = [lastOrder.status, lastOrder.payAmount || '', lastOrder.merchant || ''].join('|');
  digitalTimer = setInterval(async () => {
    if (!$('digital-area')) { stopDigitalPolling(); return; }
    try {
      // Polling tanpa gambar QR; status approved dari bot tetap terbaca.
      const order = await api(url + (url.includes('?') ? '&' : '?') + 'qr=0');
      const next = [order.status, order.payAmount || '', order.merchant || ''].join('|');
      if (next !== signature) {
        signature = next;
        if (order.status === 'pending_proof') {
          // Nominal/merchant berubah (diterbitkan ulang): ambil QR barunya.
          renderDigitalOrder(await api(url), handlers);
        } else {
          // approved/rejected/expired/used dari bot langsung tampil,
          // termasuk tombol Lanjut Beli Paket saat approved.
          renderDigitalOrder(order, handlers);
        }
      }
      if (order.status !== 'pending_proof' && order.status !== 'proof_received') {
        stopDigitalPolling();
      }
    } catch { /* jaringan sesaat; lanjut polling */ }
  }, 4000);
}

async function createDigitalOrder(pkg, merchant) {
  const handlers = {
    onApproved: () => { stopDigitalPolling(); buyQris(); },
    onMerchant: (next) => createDigitalOrder(pkg, next),
    onRetry: () => renderDigitalChoice((next) => createDigitalOrder(pkg, next)),
  };
  try {
    const order = await api('/api/digital/order', {
      method: 'POST', body: { code: pkg.code, merchant },
    });
    renderDigitalOrder(order, handlers);
    if (order.status === 'pending_proof' || order.status === 'proof_received') {
      pollDigitalOrder('/api/digital/order/' + encodeURIComponent(order.orderId), order, handlers);
    }
  } catch (err) {
    // Contoh: env merchant kosong -> server menjawab belum
    // diaktifkan; pilihan merchant tetap ditampilkan, tidak ada
    // QR statis pengganti yang diam-diam dipakai.
    renderDigitalChoice((next) => createDigitalOrder(pkg, next), err.message);
  }
}

function startDigitalOrder(pkg) {
  renderDigitalChoice((merchant) => createDigitalOrder(pkg, merchant));
}

function confirmPulsa() {
  const pkg = state.detail;
  if (!pkg) return;
  stopAdminFeePolling();
  const area = $('pay-area') || $('admin-fee-area');
  if (!area) return;
  area.innerHTML =
    '<div class="confirm-box">' +
    '<div class="confirm-summary">' +
    '<div class="confirm-name">' + esc(pkg.name) + '</div>' +
    (pkg.validity ? '<div class="confirm-validity">' + esc(pkg.validity) + '</div>' : '') +
    '<div class="confirm-price">' + formatRp(pkg.price) + '</div>' +
    '</div>' +
    '<p>Pulsa kamu akan dipotong <strong>' + formatRp(pkg.price) + '</strong> untuk paket <strong>' +
    esc(pkg.name) + '</strong>. Lanjutkan?</p>' +
    '<button id="btn-confirm-pulsa" class="btn btn-primary btn-block" type="button">Ya, Potong Pulsa ' +
    formatRp(pkg.price) + (pkg.validity ? ' (' + esc(pkg.validity) + ')' : '') + '</button>' +
    '<button id="btn-cancel-pulsa" class="btn btn-ghost btn-block" type="button">Batal</button>' +
    '</div>';
  $('btn-cancel-pulsa').addEventListener('click', () => openDetail(pkg.code));
  $('btn-confirm-pulsa').addEventListener('click', async () => {
    const btn = $('btn-confirm-pulsa');
    setBusy(btn, true, 'Memproses...');
    try {
      const data = await api('/api/buy/pulsa', { method: 'POST', body: { code: pkg.code } });
      clearSavedOrderId(pkg.code);
      openModal(
        '<div class="success-check" aria-hidden="true">' +
        '<svg viewBox="0 0 52 52"><circle class="check-circle" cx="26" cy="26" r="24"></circle>' +
        '<path class="check-mark" d="M14 27l8 8 16-17"></path></svg></div>' +
        '<h2 id="modal-title">Pembelian Berhasil</h2>' +
        '<p>' + esc(data.message || 'Paket berhasil dibeli.') + '</p>' + rawPanel(data.raw) +
        '<button class="btn btn-primary btn-block" type="button" id="btn-done">Selesai</button>',
      );
      $('btn-done').addEventListener('click', closeModal);
      loadMe().catch(() => {});
    } catch (err) {
      openModal(
        '<h2 id="modal-title">Pembelian Gagal</h2>' +
        '<p class="muted">Server Smartfren menolak pembelian paket ' + esc(pkg.name) + '.</p>' +
        '<p><strong>' + esc(err.message) + '</strong></p>' + rawPanel(err.raw) +
        '<button class="btn btn-primary btn-block" type="button" id="btn-back-detail">Kembali ke Detail</button>' +
        '<button class="btn btn-ghost btn-block" type="button" id="btn-close-err">Tutup</button>',
      );
      $('btn-back-detail').addEventListener('click', () => openDetail(pkg.code));
      $('btn-close-err').addEventListener('click', closeModal);
    }
  });
}

async function buyQris() {
  const pkg = state.detail;
  if (!pkg) return;
  const btn = $('btn-buy-qris');
  setBusy(btn, true, 'Membuat QRIS...');
  try {
    const order = await api('/api/buy/qris', { method: 'POST', body: { code: pkg.code } });
    renderQris(order, pkg);
  } catch (err) {
    openModal(
      '<h2 id="modal-title">QRIS Gagal Dibuat</h2>' +
      '<p class="muted">Server Smartfren menolak QRIS untuk paket ' + esc(pkg.name) + '.</p>' +
      '<p><strong>' + esc(err.message) + '</strong></p>' +
      '<button class="btn btn-primary btn-block" type="button" id="btn-back-detail">Kembali ke Detail</button>' +
      '<button class="btn btn-ghost btn-block" type="button" id="btn-close-err">Tutup</button>',
    );
    $('btn-back-detail').addEventListener('click', () => openDetail(pkg.code));
    $('btn-close-err').addEventListener('click', closeModal);
  }
}

function stopQrisPolling() {
  if (state.qrisTimer) {
    clearInterval(state.qrisTimer);
    state.qrisTimer = null;
  }
}

function renderQris(order, pkg) {
  const expiry = order.expiresAt
    ? '<p class="muted">Bayar sebelum ' + esc(new Date(order.expiresAt).toLocaleString('id-ID')) + '.</p>'
    : '';
  const qr = order.qrImage
    ? '<img alt="Kode QRIS pembayaran" src="' + esc(order.qrImage) + '">'
    : '<p class="muted">Gambar QR tidak tersedia dari server. Coba buat QRIS lagi.</p>';
  openModal(
    '<h2 id="modal-title">Bayar QRIS</h2>' +
    '<p>' + esc(pkg.name) + '</p>' +
    '<div class="detail-price">' + formatRp(order.total) + '</div>' +
    '<div class="qr-wrap">' + qr +
    '<div id="qr-status" class="qr-status">Menunggu pembayaran...</div>' + rawPanel(order.raw) + '<div id="qr-raw"></div>' +
    expiry +
    '<p class="muted small">Pindai kode QR di atas dengan aplikasi pembayaran apa pun. Halaman ini memeriksa status otomatis.</p>' +
    '<button class="btn btn-ghost btn-block" type="button" id="btn-qr-close">Tutup</button>' +
    '</div>',
  );
  $('btn-qr-close').addEventListener('click', closeModal);

  stopQrisPolling();
  let attempts = 0;
  state.qrisTimer = setInterval(async () => {
    attempts += 1;
    if (attempts > 90) {
      stopQrisPolling();
      const el = $('qr-status');
      if (el) el.textContent = 'Pemeriksaan status berhenti. Periksa paket aktif kamu, atau buat QRIS baru bila belum bayar.';
      return;
    }
    try {
      const data = await api('/api/buy/qris/status?reference=' + encodeURIComponent(order.reference));
      const rawEl = $('qr-raw'); if (rawEl && data.raw) rawEl.innerHTML = rawPanel(data.raw);
      const el = $('qr-status');
      if (!el) {
        stopQrisPolling();
        return;
      }
      if (data.status === 'paid') {
        stopQrisPolling();
        el.classList.add('qr-done');
        el.textContent = 'Pembayaran berhasil. Paket sedang diaktifkan.';
        showAlert('Pembayaran QRIS berhasil. Paket ' + pkg.name + ' sedang diaktifkan.', 'success');
        loadMe().catch(() => {});
      } else if (data.status === 'failed' || data.status === 'expired') {
        stopQrisPolling();
        el.textContent = data.status === 'expired'
          ? 'QRIS kedaluwarsa. Tutup lalu buat QRIS baru.'
          : 'Pembayaran gagal. Tutup lalu coba lagi.';
      }
    } catch {
      /* jaringan sesaat; lanjut polling */
    }
  }, 4000);
}

/* ---------------- masuk aplikasi / mode tamu ---------------- */

function hideLoading() {
  const loading = $('view-loading');
  if (loading) loading.classList.add('hidden');
}

function showGuest() {
  hideLoading();
  $('view-hero').classList.remove('hidden');
  $('view-login').classList.remove('hidden');
  $('cara-beli').classList.remove('hidden');
  $('view-app').classList.add('hidden');
  $('btn-logout').classList.add('hidden');
  $('btn-login-nav').classList.remove('hidden');
  $('tab-admin').classList.add('hidden');
  ['tab-poin','tab-riwayat','tab-akun'].forEach((id) => $(id).classList.add('hidden'));
  moveTabIndicator();
}

function goToLogin() {
  closeModal();
  showGuest();
  $('view-login').scrollIntoView({ behavior: 'smooth', block: 'center' });
  window.setTimeout(() => $('input-mdn').focus({ preventScroll: true }), 450);
}

$('btn-login-nav').addEventListener('click', goToLogin);

function openCaraBeli(e) {
  if (e) e.preventDefault();
  const section = $('cara-beli');
  section.classList.remove('hidden');
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
document.querySelectorAll('a[href="#cara-beli"]').forEach((link) => link.addEventListener('click', openCaraBeli));
function openCaraBeliFromHash() {
  if (window.location.hash === '#cara-beli') openCaraBeli();
}
window.addEventListener('hashchange', openCaraBeliFromHash);

async function enterApp() {
  await loadMe();
  hideLoading();
  $('view-hero').classList.add('hidden');
  $('view-login').classList.add('hidden');
  $('cara-beli').classList.add('hidden');
  const viewApp = $('view-app');
  viewApp.classList.remove('hidden');
  viewApp.classList.remove('view-enter');
  void viewApp.offsetWidth;
  viewApp.classList.add('view-enter');
  $('btn-logout').classList.remove('hidden');
  $('btn-login-nav').classList.add('hidden');
  hideAlert();
  moveTabIndicator();
  await loadCatalog();
  moveTabIndicator();
}


/* ---------------- tema, panel respons, fitur panel ---------------- */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('arkaelPaketTheme', theme); } catch {}
  $('btn-theme').textContent = theme === 'light' ? '☾' : '☀';
}
function toggleTheme() { applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'); }
$('btn-theme').addEventListener('click', toggleTheme);
$('btn-theme-2').addEventListener('click', toggleTheme);
try { applyTheme(localStorage.getItem('arkaelPaketTheme') === 'dark' ? 'dark' : 'light'); } catch { applyTheme('light'); }

function rawPanel(raw) {
  if (!raw) return '';
  let text; try { text = JSON.stringify(raw, null, 2); } catch { return ''; }
  return '<details class="raw-panel"><summary>Respons Smartfren</summary><pre>' + esc(text.slice(0, 6000)) + '</pre></details>';
}
function historyRow(item) {
  const statusText = { success: 'Berhasil', failed: 'Gagal', pending: 'Diproses', unknown: 'Tanpa status' }[item.status] || 'Tanpa status';
  return '<div class="history-row"><div><strong>' + esc(item.title) + '</strong><div class="muted small">' + esc(item.subtitle || '') + (item.date ? ' · ' + esc(item.date) : '') + '</div></div><div class="history-side">' + (item.amount !== null && item.amount !== undefined ? '<div>' + formatRp(item.amount) + '</div>' : '') + '<span class="status-chip is-' + esc(item.status) + '">' + statusText + '</span></div></div>';
}
const panelState = { allSkuPage: 0, allSkuPages: 1, allSkuQ: '', rewardPage: 1, rewardPages: 1, rewardCategory: '', rewardQ: '', rewards: [], historyFilter: 'semua' };
async function loadAllSku() {
  skeletonGrid($('grid-allsku'), 6);
  const params = new URLSearchParams({ page: String(panelState.allSkuPage), perPage: '12' });
  if (panelState.allSkuQ) params.set('q', panelState.allSkuQ);
  const data = await api('/api/catalog?' + params);
  panelState.allSkuPages = data.pages;
  renderGrid($('grid-allsku'), data.items);
  $('allsku-page').textContent = 'Halaman ' + (data.page + 1) + ' dari ' + data.pages + ' · ' + data.itemsTotal + ' paket';
  $('btn-allsku-prev').disabled = data.page <= 0;
  $('btn-allsku-next').disabled = data.page + 1 >= data.pages;
}
$('form-allsku-search').addEventListener('submit', (e) => { e.preventDefault(); panelState.allSkuQ = $('input-allsku').value.trim(); panelState.allSkuPage = 0; loadAllSku().catch((err) => showAlert(err.message, 'error')); });
$('btn-allsku-prev').addEventListener('click', () => { panelState.allSkuPage = Math.max(0, panelState.allSkuPage - 1); loadAllSku(); });
$('btn-allsku-next').addEventListener('click', () => { panelState.allSkuPage += 1; loadAllSku(); });

async function loadDaily() {
  try {
    const data = await api('/api/rewards/daily');
    const d = data.daily;
    $('daily-message').textContent = d.message;
    $('daily-days').innerHTML = (d.days || []).map((day) => '<div class="daily-day' + (day.checked ? ' checked' : '') + (day.current ? ' current' : '') + '"><strong>Hari ' + day.day + '</strong><span>' + day.points + ' poin</span>' + (day.rewardName ? '<span>' + esc(day.rewardName) + '</span>' : '') + (day.checked ? '<span>Sudah diklaim</span>' : '') + '</div>').join('');
    $('btn-daily-claim').classList.toggle('hidden', !d.canClaim);
  } catch (err) { $('daily-message').textContent = err.message; }
}
$('btn-daily-claim').addEventListener('click', () => {
  openModal('<h2 id="modal-title">Klaim Poin Harian</h2><p>Klaim poin check-in hari ini?</p><button id="btn-confirm-daily" class="btn btn-primary btn-block" type="button">Ya, Klaim</button><button id="btn-cancel-daily" class="btn btn-ghost btn-block" type="button">Batal</button>');
  $('btn-cancel-daily').addEventListener('click', closeModal);
  $('btn-confirm-daily').addEventListener('click', async () => {
    const btn = $('btn-confirm-daily'); setBusy(btn, true, 'Mengklaim...');
    try {
      const data = await api('/api/rewards/daily/claim', { method: 'POST', body: { confirm: true } });
      openModal('<h2 id="modal-title">Klaim Berhasil</h2><p>' + esc(data.message) + '</p>' + rawPanel(data.raw) + '<button class="btn btn-primary btn-block" type="button" id="btn-done">Selesai</button>');
      $('btn-done').addEventListener('click', closeModal);
      loadPoin().catch(() => {}); loadMe().catch(() => {});
    } catch (err) { showAlert(err.message, 'error'); closeModal(); }
  });
});
function rewardCard(item, i) {
  return '<button class="pkg-card reward-card" type="button" style="--i:' + Math.min(i, 11) + '" data-reward="' + item.id + '">' +
    (item.image ? '<img class="reward-img" alt="" src="' + esc(item.image) + '" loading="lazy">' : '') +
    '<div class="pkg-name">' + esc(item.name) + '</div><div class="pkg-badges"><span class="pkg-validity">' + esc(item.category) + '</span></div>' +
    '<div class="pkg-price">' + Number(item.points).toLocaleString('id-ID') + ' poin</div>' +
    '<span class="pkg-cta">' + (item.available ? 'Lihat Hadiah' : 'Tidak Tersedia') + '</span></button>';
}
async function loadPoin() {
  loadDaily();
  skeletonGrid($('grid-rewards'), 6);
  const params = new URLSearchParams({ page: String(panelState.rewardPage), pageSize: '12' });
  if (panelState.rewardCategory) params.set('categoryId', panelState.rewardCategory);
  const data = await api('/api/rewards?' + params);
  $('poin-balance').textContent = Number(data.points).toLocaleString('id-ID') + ' poin';
  $('poin-tier').textContent = data.tier || '-';
  let items = data.items || [];
  if (panelState.rewardQ) items = items.filter((x) => x.name.toLowerCase().includes(panelState.rewardQ.toLowerCase()));
  panelState.rewards = items; panelState.rewardPages = data.totalPages;
  $('grid-rewards').innerHTML = items.length ? items.map(rewardCard).join('') : '<p class="muted">Tidak ada hadiah.</p>';
  $('grid-rewards').querySelectorAll('[data-reward]').forEach((el) => el.addEventListener('click', () => openReward(el.dataset.reward)));
  $('reward-page').textContent = 'Halaman ' + data.page + ' dari ' + data.totalPages + ' · ' + data.total + ' hadiah';
  $('btn-reward-prev').disabled = data.page <= 1;
  $('btn-reward-next').disabled = data.page >= data.totalPages;
  const chips = [{ id: '', name: 'Semua' }, ...(data.categories || [])];
  $('chips-reward').innerHTML = chips.map((c) => '<button class="chip' + (String(panelState.rewardCategory) === String(c.id) ? ' active' : '') + '" type="button" data-cat="' + c.id + '">' + esc(c.name) + '</button>').join('');
  $('chips-reward').querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => { panelState.rewardCategory = chip.dataset.cat; panelState.rewardPage = 1; loadPoin(); }));
}
$('form-reward-search').addEventListener('submit', (e) => { e.preventDefault(); panelState.rewardQ = $('input-reward').value.trim(); loadPoin().catch((err) => showAlert(err.message, 'error')); });
$('btn-reward-prev').addEventListener('click', () => { panelState.rewardPage = Math.max(1, panelState.rewardPage - 1); loadPoin(); });
$('btn-reward-next').addEventListener('click', () => { panelState.rewardPage += 1; loadPoin(); });
async function openReward(id) {
  openModal(DETAIL_LOADING);
  try {
    const data = await api('/api/rewards/' + encodeURIComponent(id));
    const r = data.reward;
    openModal('<h2 id="modal-title">' + esc(r.name) + '</h2>' + (r.image ? '<img class="reward-img-large" alt="" src="' + esc(r.image) + '">' : '') +
      '<div class="detail-price">' + Number(r.points).toLocaleString('id-ID') + ' poin</div>' +
      '<p class="muted">Poin kamu: ' + Number(r.pointsBalance || 0).toLocaleString('id-ID') + '</p>' +
      (r.description ? '<p>' + esc(r.description) + '</p>' : '') +
      (r.instruction ? '<h3>Cara Pakai</h3><p class="muted">' + esc(r.instruction) + '</p>' : '') +
      (r.terms ? '<h3>Syarat dan Ketentuan</h3><p class="muted">' + esc(r.terms) + '</p>' : '') +
      (r.eligible ? '<button id="btn-redeem" class="btn btn-primary btn-block" type="button">Tukar ' + Number(r.points).toLocaleString('id-ID') + ' Poin</button>'
        : '<p class="pay-note">' + esc(r.reason || 'Hadiah belum bisa ditukar.') + '</p>'));
    const btn = $('btn-redeem');
    if (btn) btn.addEventListener('click', () => confirmRedeem(r));
  } catch (err) { openModal('<h2 id="modal-title">Gagal Memuat Hadiah</h2><p class="muted">' + esc(err.message) + '</p>'); }
}
function confirmRedeem(r) {
  openModal('<h2 id="modal-title">Konfirmasi Tukar Poin</h2><p>Poin kamu akan berkurang <strong>' + Number(r.points).toLocaleString('id-ID') + ' poin</strong> untuk <strong>' + esc(r.name) + '</strong>. Penukaran tidak bisa dibatalkan. Lanjutkan?</p>' +
    '<button id="btn-confirm-redeem" class="btn btn-primary btn-block" type="button">Ya, Tukar Poin</button><button id="btn-cancel-redeem" class="btn btn-ghost btn-block" type="button">Batal</button>');
  $('btn-cancel-redeem').addEventListener('click', () => openReward(r.id));
  $('btn-confirm-redeem').addEventListener('click', async () => {
    const btn = $('btn-confirm-redeem'); setBusy(btn, true, 'Menukar...');
    try {
      const data = await api('/api/rewards/' + r.id + '/redeem', { method: 'POST', body: { confirm: true } });
      const vouchers = (data.vouchers || []).map((v) => '<div class="admin-fee-code">' + esc(v.code || v.label) + '</div>').join('');
      openModal('<h2 id="modal-title">Penukaran Berhasil</h2><p>' + esc(data.message) + '</p>' + vouchers +
        (data.pointsRemaining !== null && data.pointsRemaining !== undefined ? '<p class="muted">Sisa poin: ' + Number(data.pointsRemaining).toLocaleString('id-ID') + '</p>' : '') +
        rawPanel(data.raw) + '<button class="btn btn-primary btn-block" type="button" id="btn-done">Selesai</button>');
      $('btn-done').addEventListener('click', closeModal);
      loadPoin().catch(() => {}); loadMe().catch(() => {});
    } catch (err) { openModal('<h2 id="modal-title">Penukaran Gagal</h2><p><strong>' + esc(err.message) + '</strong></p>' + rawPanel(err.raw)); }
  });
}
async function loadHistory() {
  $('history-list').textContent = 'Memuat riwayat...';
  const data = await api('/api/history?filter=' + encodeURIComponent(panelState.historyFilter));
  $('history-list').innerHTML = data.items.length ? data.items.map(historyRow).join('') : 'Tidak ada transaksi pada filter ini.';
}
document.querySelectorAll('#chips-history .chip').forEach((chip) => chip.addEventListener('click', () => {
  document.querySelectorAll('#chips-history .chip').forEach((c) => c.classList.remove('active'));
  chip.classList.add('active'); panelState.historyFilter = chip.dataset.filter;
  loadHistory().catch((e) => showAlert(e.message, 'error'));
}));
/* admin katalog */
$('form-sku-edit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { code: $('sku-code').value.trim(), name: $('sku-name').value.trim(), price: Number($('sku-price').value),
    category: $('sku-category').value.trim(), subcategory: $('sku-subcategory').value.trim(),
    validity: $('sku-validity').value.trim(), quota: $('sku-quota').value.trim(), hotRank: Number($('sku-hot').value) || 0 };
  try { await api('/api/admin/skus', { method: 'POST', body }); showAlert('SKU tersimpan dan langsung tampil di katalog.', 'success'); loadCatalog(); }
  catch (err) { showAlert(err.message, 'error'); }
});
$('form-hot').addEventListener('submit', async (e) => {
  e.preventDefault();
  const codes = $('input-hot').value.split(',').map((x) => x.trim()).filter(Boolean);
  try { await api('/api/admin/hot', { method: 'PUT', body: { codes } }); showAlert('Urutan Hot SKU tersimpan.', 'success'); loadCatalog(); }
  catch (err) { showAlert(err.message, 'error'); }
});
$('btn-admin-list').addEventListener('click', async () => {
  try {
    const data = await api('/api/admin/skus');
    const q = $('input-admin-list').value.trim().toLowerCase();
    const items = data.items.filter((x) => !q || (x.name + ' ' + x.code).toLowerCase().includes(q)).slice(0, 50);
    $('admin-sku-list').innerHTML = items.map((x) => '<div class="history-row"><div><strong>' + esc(x.name) + '</strong><div class="muted small">' + esc(x.code) + ' · ' + formatRp(x.price) + (x.hotRank ? ' · Hot ' + x.hotRank : '') + '</div></div><div><button class="btn btn-ghost btn-pill" type="button" data-edit="' + esc(x.code) + '">Ubah</button> <button class="btn btn-ghost btn-pill" type="button" data-del="' + esc(x.code) + '">Hapus</button></div></div>').join('') || 'Tidak ada SKU.';
    $('admin-sku-list').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
      const x = items.find((i) => i.code === b.dataset.edit);
      $('sku-code').value = x.code; $('sku-name').value = x.name; $('sku-price').value = x.price;
      $('sku-category').value = x.category || ''; $('sku-subcategory').value = x.subcategory || '';
      $('sku-validity').value = x.validity || ''; $('sku-quota').value = x.quota || ''; $('sku-hot').value = x.hotRank || 0;
      $('sku-code').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    $('admin-sku-list').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!window.confirm('Hapus SKU ' + b.dataset.del + ' dari katalog?')) return;
      try { await api('/api/admin/skus/' + encodeURIComponent(b.dataset.del), { method: 'DELETE' }); showAlert('SKU dihapus dari katalog.', 'success'); $('btn-admin-list').click(); loadCatalog(); }
      catch (err) { showAlert(err.message, 'error'); }
    }));
  } catch (err) { showAlert(err.message, 'error'); }
});

/* Deep link /?code=<SKU> dari bot Telegram: langsung buka detail paket. */
let deepLinkHandled = false;
function handleDeepLink() {
  if (deepLinkHandled) return;
  deepLinkHandled = true;
  let code = '';
  try {
    code = new URLSearchParams(window.location.search).get('code') || '';
  } catch {
    code = '';
  }
  code = code.trim();
  if (code && code.length <= 64) openDetail(code);
}

(async function init() {
  try {
    await enterApp();
  } catch {
    state.me = null;
    showGuest();
    try {
      await loadCatalog();
    } catch (err) {
      showAlert(err.message, 'error');
    }
    moveTabIndicator();
  } finally {
    hideLoading();
  }
  handleDeepLink();
  openCaraBeliFromHash();
})();

/* ---------------- XL ---------------- */

let xlOperator = 'xl';
const xlStates = {
  xl: { me: null, items: [], page: 0, detail: null },
  axis: { me: null, items: [], page: 0, detail: null },
};
const xlState = new Proxy({}, {
  get: (_, k) => xlStates[xlOperator][k],
  set: (_, k, v) => { xlStates[xlOperator][k] = v; return true; },
});
const xlApiBase = () => '/api/' + xlOperator;
const xlEl = (name) => $(xlOperator + '-' + name);
const xlLabel = () => (xlOperator === 'axis' ? 'Axis' : 'XL');
const XL_PAGE_SIZE = 15;

async function loadXlMe() {
  try {
    const me = await api(xlApiBase() + '/me');
    xlState.me = me;
    xlEl('login').classList.add('hidden');
    xlEl('app').classList.remove('hidden');
    xlEl('phone').textContent = me.phone || '-';
    xlEl('balance').textContent = formatRp(me.balance);
    xlEl('expired').textContent = me.expiredAt ? new Date(me.expiredAt).toISOString().slice(0, 10) : '-';
    xlEl('point').textContent = me.point === undefined ? '-' : String(me.point);
  } catch {
    xlState.me = null;
    xlEl('login').classList.remove('hidden');
    xlEl('app').classList.add('hidden');
  }
}

function renderXlItems() {
  const totalPages = Math.max(1, Math.ceil(xlState.items.length / XL_PAGE_SIZE));
  xlState.page = Math.min(Math.max(0, xlState.page), totalPages - 1);
  const items = xlState.items.slice(xlState.page * XL_PAGE_SIZE, (xlState.page + 1) * XL_PAGE_SIZE);
  xlEl('list').innerHTML = items.map((item, i) => {
    const idx = xlState.page * XL_PAGE_SIZE + i;
    const price = item.priceLabel || (item.price ? formatRp(item.price) : '');
    return '<button class="card xl-item" type="button" data-xl-idx="' + idx + '" style="text-align:left;cursor:pointer">'
      + '<b>' + esc(item.title) + '</b>'
      + (price ? '<div class="muted">' + esc(price) + '</div>' : '')
      + '</button>';
  }).join('') || '<p class="muted">Tidak ada paket.</p>';
  xlEl('page').textContent = xlState.items.length ? 'Halaman ' + (xlState.page + 1) + '/' + totalPages : '';
  $('btn-' + xlOperator + '-prev').classList.toggle('hidden', totalPages <= 1);
  $('btn-' + xlOperator + '-next').classList.toggle('hidden', totalPages <= 1);
  document.querySelectorAll('[data-xl-idx]').forEach((el) => {
    el.addEventListener('click', () => openXlItem(xlState.items[Number(el.dataset.xlIdx)]));
  });
}

async function loadXlMenu(kind) {
  xlEl('info').textContent = 'Memuat...';
  xlEl('list').innerHTML = '';
  try {
    const data = await api(xlApiBase() + '/menu?kind=' + encodeURIComponent(kind));
    if (kind === 'quota') {
      xlEl('info').textContent = 'Paket Saya';
      xlEl('list').innerHTML = (data.quotas || []).map((q) => {
        const benefits = (q.benefits || []).map((b) => esc(b.name || '')).filter(Boolean).join(', ');
        return '<div class="card"><b>' + esc(q.name || 'Paket') + '</b><div class="muted">' + benefits + '</div></div>';
      }).join('') || '<p class="muted">Tidak ada paket aktif.</p>';
      xlEl('page').textContent = '';
      return;
    }
    if (kind === 'history') {
      xlEl('info').textContent = 'Riwayat Transaksi';
      xlEl('list').innerHTML = (data.history || []).slice(0, 30).map((h) =>
        '<div class="card"><b>' + esc(h.title || 'Transaksi') + '</b><div class="muted">'
        + esc(formatRp(h.price || 0)) + ' - ' + esc(h.payment_method_label || '') + ' - ' + esc(h.payment_status || '')
        + '</div></div>').join('') || '<p class="muted">Belum ada riwayat.</p>';
      xlEl('page').textContent = '';
      return;
    }
    if (kind === 'notif') {
      xlEl('info').textContent = 'Notifikasi';
      xlEl('list').innerHTML = (data.notifications || []).slice(0, 30).map((n) =>
        '<div class="card"><b>' + esc(n.title || 'Notifikasi') + '</b><div class="muted">'
        + esc(n.brief_message || '') + '</div></div>').join('') || '<p class="muted">Tidak ada notifikasi.</p>';
      xlEl('page').textContent = '';
      return;
    }
    xlState.items = data.items || [];
    xlState.page = 0;
    xlEl('info').textContent = xlState.items.length + ' paket. Ketuk paket untuk detail dan beli.';
    renderXlItems();
  } catch (err) {
    xlEl('info').textContent = '';
    showAlert(err.message, 'error');
  }
}

async function openXlItem(item) {
  if (!item) return;
  try {
    const data = await api(xlApiBase() + '/detail', {
      method: 'POST',
      body: { actionType: item.actionType, actionParam: item.actionParam },
    });
    if (data.type === 'list') {
      xlState.items = data.items || [];
      xlState.page = 0;
      xlEl('info').textContent = data.title || 'Daftar paket';
      renderXlItems();
      return;
    }
    xlState.detail = data.detail;
    const d = data.detail;
    const benefits = (d.benefits || []).map((b) =>
      '<li>' + esc(b.name) + (b.extra ? ' - ' + esc(b.extra) : '') + '</li>').join('');
    openModal(
      '<h3>' + esc(d.title) + '</h3>'
      + '<p><b>Harga: ' + esc(formatRp(d.price)) + '</b></p>'
      + (d.validity ? '<p class="muted">Masa aktif: ' + esc(d.validity) + '</p>' : '')
      + (benefits ? '<ul>' + benefits + '</ul>' : '')
      + '<p class="muted">Pilih cara bayar:</p>'
      + '<div style="display:grid;gap:8px">'
      + '<button class="btn btn-primary btn-block" type="button" data-xl-buy="BALANCE">Beli Pulsa ' + esc(formatRp(d.price)) + '</button>'
      + '<button class="btn btn-primary btn-block" type="button" id="btn-xl-digital">Bayar Digital (Admin) ' + esc(formatRp(d.price + 1500)) + '</button>'
      + '<p class="muted small">Bayar pulsa harga asli langsung ke XL. Bayar digital: harga paket + biaya digital Rp1.500 + kode unik 1-99, pilih GoPay atau ShopeePay, bayar tepat nominal unik QRIS dinamisnya (berlaku 15 menit), kirim bukti, admin setujui, lalu paket dibelikan ke nomor kamu.</p>'
      + '<div id="digital-area"></div>'
      + '</div>'
      + (d.tnc ? '<details style="margin-top:12px"><summary>Syarat &amp; Ketentuan</summary><pre style="white-space:pre-wrap">' + esc(d.tnc) + '</pre></details>' : ''),
    );
    document.querySelectorAll('[data-xl-buy]').forEach((el) => {
      el.addEventListener('click', () => buyXl(el.dataset.xlBuy));
    });
    const btnXlDigital = $('btn-xl-digital');
    if (btnXlDigital) btnXlDigital.addEventListener('click', startXlDigitalOrder);
  } catch (err) {
    showAlert(err.message, 'error');
  }
}


async function createXlDigitalOrder(merchant) {
  const d = xlState.detail;
  if (!d) return;
  const handlers = {
    onApproved: () => {
      stopDigitalPolling();
      const area = $('digital-area');
      if (area && !area.querySelector('[data-xl-buy]')) {
        area.innerHTML += '<div style="display:grid;gap:8px;margin-top:8px">' +
          ['QRIS', 'DANA', 'SHOPEEPAY', 'GOPAY', 'OVO'].map((m) =>
            '<button class="btn btn-ghost btn-block" type="button" data-xl-buy="' + m + '">Buat Pembayaran ' + m + ' untuk Admin</button>').join('') +
          '</div>';
        area.querySelectorAll('[data-xl-buy]').forEach((el) => {
          el.addEventListener('click', () => buyXl(el.dataset.xlBuy));
        });
      }
    },
    onMerchant: (next) => createXlDigitalOrder(next),
    onRetry: () => renderDigitalChoice((next) => createXlDigitalOrder(next)),
  };
  try {
    const order = await api(xlApiBase() + '/digital/order', {
      method: 'POST',
      body: { optionCode: d.optionCode, bundle: d.bundle || null, title: d.title, merchant },
    });
    renderDigitalOrder(order, handlers);
    if (order.status === 'pending_proof' || order.status === 'proof_received') {
      pollDigitalOrder(xlApiBase() + '/digital/order/' + encodeURIComponent(order.orderId), order, handlers);
    }
  } catch (err) {
    renderDigitalChoice((next) => createXlDigitalOrder(next), err.message);
  }
}

function startXlDigitalOrder() {
  renderDigitalChoice((merchant) => createXlDigitalOrder(merchant));
}

async function buyXl(method) {
  const d = xlState.detail;
  if (!d) return;
  let walletNumber = '';
  if (method === 'DANA' || method === 'OVO') {
    walletNumber = window.prompt('Nomor ' + method + ' kamu (08...):', '') || '';
    if (!walletNumber) return;
  }
  if (!window.confirm('Beli ' + d.title + ' seharga ' + formatRp(d.price) + ' pakai ' + method + '?')) return;
  try {
    const data = await api(xlApiBase() + '/buy', {
      method: 'POST',
      body: {
        optionCode: d.optionCode,
        bundle: d.bundle || null,
        title: d.title,
        method,
        walletNumber,
      },
    });
    let html = '<h3>' + esc(data.title || d.title) + '</h3>'
      + '<p><b>Total: ' + esc(formatRp(data.amount)) + '</b></p>'
      + '<p>' + esc(data.message || '') + '</p>';
    if (data.qrImage) html += '<img src="' + data.qrImage + '" alt="QRIS" style="max-width:280px;width:100%">';
    if (data.deeplink) html += '<p><a class="btn btn-primary btn-block" href="' + esc(data.deeplink) + '">Bayar Sekarang</a></p>';
    openModal(html);
    loadXlMe().catch(() => {});
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

function bindXlPanel(op) {
  const label = op === 'axis' ? 'Axis' : 'XL';
  $('form-' + op + '-otp').addEventListener('submit', async (e) => {
    e.preventDefault();
    xlOperator = op;
    const btn = $('btn-' + op + '-otp');
    setBusy(btn, true, 'Mengirim OTP...');
    try {
      await api('/api/' + op + '/otp', { method: 'POST', body: { phone: $('input-' + op + '-phone').value } });
      $('form-' + op + '-verify').classList.remove('hidden');
      showAlert('Kode OTP dikirim lewat SMS ke nomor ' + label + '.', 'success');
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      setBusy(btn, false);
    }
  });
  $('form-' + op + '-verify').addEventListener('submit', async (e) => {
    e.preventDefault();
    xlOperator = op;
    const btn = $('btn-' + op + '-verify');
    setBusy(btn, true, 'Memproses...');
    try {
      await api('/api/' + op + '/verify', { method: 'POST', body: { otp: $('input-' + op + '-otp').value } });
      showAlert('Login ' + label + ' berhasil.', 'success');
      await loadXlMe();
      loadXlMenu('store');
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      setBusy(btn, false);
    }
  });
  $('btn-' + op + '-logout').addEventListener('click', async () => {
    xlOperator = op;
    await api('/api/' + op + '/logout', { method: 'POST', body: {} }).catch(() => {});
    xlState.me = null;
    loadXlMe().catch(() => {});
  });
  document.querySelectorAll('[data-' + op + '-kind]').forEach((el) => {
    el.addEventListener('click', () => { xlOperator = op; loadXlMenu(el.dataset[op + 'Kind']); });
  });
  $('btn-' + op + '-prev').addEventListener('click', () => { xlOperator = op; xlState.page -= 1; renderXlItems(); });
  $('btn-' + op + '-next').addEventListener('click', () => { xlOperator = op; xlState.page += 1; renderXlItems(); });
}

/* Jendela operator: Smartfren, XL, dan Axis terpisah, tidak campur.
 * Panel Axis kloning panel XL (mesin sama), id dan teks diganti. */
const xlWindow = document.createElement('section');
xlWindow.id = 'xl-window';
xlWindow.className = 'catalog hidden';
const axisWindow = document.createElement('section');
axisWindow.id = 'axis-window';
axisWindow.className = 'catalog hidden';
const xlPanel = $('panel-xl');
if (xlPanel) {
  xlPanel.classList.remove('hidden');
  const axisPanel = xlPanel.cloneNode(true);
  axisPanel.id = 'panel-axis';
  axisPanel.querySelectorAll('[id]').forEach((el) => { el.id = el.id.replace(/xl/g, 'axis'); });
  axisPanel.querySelectorAll('[data-xl-kind]').forEach((el) => {
    el.dataset.axisKind = el.dataset.xlKind;
    el.removeAttribute('data-xl-kind');
  });
  axisPanel.querySelectorAll('label[for]').forEach((el) => {
    el.htmlFor = el.htmlFor.replace(/xl/g, 'axis');
  });
  const walk = document.createTreeWalker(axisPanel, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walk.nextNode()) texts.push(walk.currentNode);
  texts.forEach((node) => { node.textContent = node.textContent.replace(/\bXL\b/g, 'Axis'); });
  const axisPhone = axisPanel.querySelector('#input-axis-phone');
  if (axisPhone) axisPhone.placeholder = '0831xxxxxxx';
  xlWindow.appendChild(xlPanel);
  axisWindow.appendChild(axisPanel);
  const katalog = $('katalog');
  if (katalog && katalog.parentNode) {
    katalog.parentNode.insertBefore(axisWindow, katalog.nextSibling);
    katalog.parentNode.insertBefore(xlWindow, katalog.nextSibling);
  }
}
bindXlPanel('xl');
bindXlPanel('axis');

function setOperator(op) {
  const isXlLike = op === 'xl' || op === 'axis';
  if (isXlLike) xlOperator = op;
  try { localStorage.setItem('arkael-operator', op); } catch {}
  $('op-smartfren').classList.toggle('active', op === 'smartfren');
  $('op-xl').classList.toggle('active', op === 'xl');
  const opAxis = $('op-axis');
  if (opAxis) opAxis.classList.toggle('active', op === 'axis');
  $('op-info').textContent = op === 'axis'
    ? 'Jendela Axis: login OTP nomor Axis, paket, poin, dan riwayat Axis. Operator lain disembunyikan.'
    : op === 'xl'
      ? 'Jendela XL: login, paket, poin, dan riwayat XL. Smartfren disembunyikan.'
      : 'Jendela Smartfren: login, katalog, poin, dan riwayat Smartfren.';
  ['view-login', 'view-app', 'katalog', 'cara-beli'].forEach((id) => {
    const el = $(id);
    if (el) el.style.display = isXlLike ? 'none' : '';
  });
  const laris = $('xl-laris');
  if (laris) laris.classList.toggle('hidden', op !== 'xl');
  xlWindow.classList.toggle('hidden', op !== 'xl');
  axisWindow.classList.toggle('hidden', op !== 'axis');
  if (isXlLike) loadXlMe().catch(() => {});
}

$('op-smartfren').addEventListener('click', () => setOperator('smartfren'));
$('op-xl').addEventListener('click', () => setOperator('xl'));
if ($('op-axis')) $('op-axis').addEventListener('click', () => setOperator('axis'));

document.querySelectorAll('[data-open-xl]').forEach((el) => {
  el.addEventListener('click', () => {
    setOperator('xl');
    setTimeout(() => xlWindow.scrollIntoView({ behavior: 'smooth' }), 50);
  });
});
document.querySelectorAll('[data-open-smartfren]').forEach((el) => {
  el.addEventListener('click', () => setOperator('smartfren'));
});

try {
  const savedOp = localStorage.getItem('arkael-operator');
  if (savedOp === 'xl' || savedOp === 'axis') setOperator(savedOp);
} catch {}


document.querySelectorAll('[data-bottom]').forEach((el) => {
  el.addEventListener('click', () => {
    document.querySelectorAll('[data-bottom]').forEach((b) => b.classList.remove('active'));
    el.classList.add('active');
    const target = el.dataset.bottom;
    if (target === 'xl' || target === 'axis') {
      setOperator(target);
      const win = target === 'axis' ? axisWindow : xlWindow;
      setTimeout(() => win.scrollIntoView({ behavior: 'smooth' }), 50);
    } else if (target === 'smartfren') {
      setOperator('smartfren');
      const katalog = $('katalog');
      if (katalog) katalog.scrollIntoView({ behavior: 'smooth' });
    } else if (target === 'bantuan') {
      setOperator('smartfren');
      const cara = $('cara-beli');
      if (cara) {
        cara.classList.remove('hidden');
        cara.scrollIntoView({ behavior: 'smooth' });
      }
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
});


/* Kartu Paket XL Paling Laris: klik langsung buka detail XL. */
document.querySelectorAll('[data-xl-laris]').forEach((el) => {
  el.addEventListener('click', async (event) => {
    event.preventDefault();
    setOperator('xl');
    setTimeout(() => xlWindow.scrollIntoView({ behavior: 'smooth' }), 50);
    const idx = Number(el.dataset.xlLaris);
    try {
      const data = await api(xlApiBase() + '/menu?kind=hot');
      const items = data.items || [];
      /* Urutan beranda: 6 bundle dulu, lalu 3 HOT single.
         Urutan menu HOT: 3 single dulu, lalu 6 bundle. */
      const mapped = idx < 6 ? items[3 + idx] : items[idx - 6];
      if (!mapped) throw new Error('Paket XL tidak ditemukan.');
      await openXlItem(mapped);
    } catch (err) {
      showAlert(err.message || 'Login XL dulu untuk lihat detail paket.', 'error');
    }
  });
});

/* Tanya AI Arkael */
(function(){
  const fab=$('ai-fab'),panel=$('ai-panel'),msgs=$('ai-messages'),input=$('ai-input'),send=$('ai-send');
  if(!fab||!panel) return;
  fab.addEventListener('click',()=>{panel.classList.toggle('hidden');input.focus();});
  $('ai-close').addEventListener('click',()=>panel.classList.add('hidden'));
  function add(text,cls){const p=document.createElement('p');p.className='ai-msg '+cls;p.textContent=text;msgs.appendChild(p);msgs.scrollTop=msgs.scrollHeight;}
  async function ask(){
    const q=input.value.trim(); if(!q) return;
    add(q,'ai-user'); input.value=''; send.disabled=true;
    try{ const d=await api('/api/ai/chat',{method:'POST',body:{message:q}}); add(d.reply||'AI belum bisa menjawab.','ai-bot'); }
    catch(e){ add(e.message||'AI sedang tidak bisa dihubungi.','ai-bot'); }
    send.disabled=false; input.focus();
  }
  send.addEventListener('click',ask);
  input.addEventListener('keydown',(e)=>{if(e.key==='Enter')ask();});
})();
