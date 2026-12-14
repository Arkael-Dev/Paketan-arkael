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
    ['unlimited', 'hot', 'categories', 'search', 'admin'].forEach((name) => {
      const panel = $('panel-' + name);
      const show = name === tab.dataset.tab;
      panel.classList.toggle('hidden', !show);
      if (show) {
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
      '<button id="btn-login-to-buy" class="btn btn-primary btn-block" type="button">Masuk untuk Beli</button>' +
      '<p class="pay-note">Masuk pakai nomor Smartfren kamu dan kode OTP, lalu bayar pakai QRIS.</p>' +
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
        : '<button id="btn-buy-qris" class="btn btn-primary btn-block" type="button">Bayar QRIS</button>') +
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
    payArea,
  );

  const btnLoginToBuy = $('btn-login-to-buy');
  if (btnLoginToBuy) btnLoginToBuy.addEventListener('click', goToLogin);
  const btnPulsa = $('btn-buy-pulsa');
  if (btnPulsa) btnPulsa.addEventListener('click', confirmPulsa);
  const btnQris = $('btn-buy-qris');
  if (btnQris) btnQris.addEventListener('click', buyQris);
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
        '<p>' + esc(data.message || 'Paket berhasil dibeli.') + '</p>' +
        '<button class="btn btn-primary btn-block" type="button" id="btn-done">Selesai</button>',
      );
      $('btn-done').addEventListener('click', closeModal);
      loadMe().catch(() => {});
    } catch (err) {
      openModal(
        '<h2 id="modal-title">Pembelian Gagal</h2>' +
        '<p class="muted">Server Smartfren menolak pembelian paket ' + esc(pkg.name) + '.</p>' +
        '<p><strong>' + esc(err.message) + '</strong></p>' +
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
    '<div id="qr-status" class="qr-status">Menunggu pembayaran...</div>' +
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
  moveTabIndicator();
}

function goToLogin() {
  closeModal();
  showGuest();
  $('view-login').scrollIntoView({ behavior: 'smooth', block: 'center' });
  window.setTimeout(() => $('input-mdn').focus({ preventScroll: true }), 450);
}

$('btn-login-nav').addEventListener('click', goToLogin);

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
})();
