# Arkael Paket

Web jualan paket Smartfren untuk domain `arkaelpaket.us.ci`. Node.js >= 18,
CommonJS, tanpa dependensi npm. Frontend HTML/CSS/JS vanilla tanpa build step.

## Fitur

- Login OTP nomor Smartfren (sesi cookie terenkripsi AES-256-GCM, httpOnly;
  token Smartfren tidak pernah dikirim ke browser dan tidak di-log; refresh
  token otomatis).
- Dashboard: pulsa, masa aktif, status nomor, paket aktif.
- Katalog 196 SKU (`skus.json`): Perpanjang Masa Aktif (paket Unlimited
  otomatis, termurah dulu), Hot SKU, Semua Kategori (kategori, subkategori,
  daftar paket dengan muat lebih banyak), Cari Paket.
- Detail paket dengan harga live dari server Smartfren
  (`getPackageDetail`); bila gagal, harga katalog dipakai dengan catatan.
- Checkout QRIS Smartfren (Paggr): gambar QR + polling status sampai
  sukses, gagal, atau kedaluwarsa. Penolakan server seperti ER 10
  ditampilkan dengan pesan yang jelas.
- Rate limit OTP (maks 3x per 10 menit per nomor + IP) dan anti
  double-submit saat membeli.

## Aturan admin dan biaya admin paket khusus admin

Admin dikenali dari env `ADMIN_MDN` (nomor Smartfren owner, dibandingkan
setelah normalisasi dengan nomor sesi login). Hanya admin yang boleh:

1. **Bayar potong pulsa bebas** — untuk paket reguler, non-admin
   `POST /api/buy/pulsa` ditolak 403.
2. **Input kode SKU manual** — `POST /api/admin/sku`, non-admin ditolak 403.
   Non-admin juga tidak bisa membeli kode di luar katalog.

SKU khusus admin (daftar `ADMIN_ONLY_SKUS` di `server.js`, saat ini
`UNL40K28D5G_CLM`) **terlihat oleh semua** di katalog, pencarian, dan
detail dengan label Khusus Admin + info biaya admin. Pembeliannya yang
terkunci untuk non-admin:

1. Pengguna login nomor Smartfren sendiri, membuka detail paket khusus
   admin, lalu menekan **Bayar Biaya Admin** (env `ADMIN_FEE`, default
   Rp5.000). Web membuat order berkode `AP-XXXXXX` (satu order aktif per
   nomor + SKU) dan menampilkan QRIS merchant owner dari file
   `QRIS_ADMIN_IMAGE` (default `data/qris-admin.png`, ditaruh manual di
   VPS, tidak masuk repo).
2. Pengguna membayar biaya admin ke QRIS itu, lalu mengirim screenshot
   bukti + kode order sebagai caption foto ke bot Telegram
   **@unlimitedpaket_bot** (maks 2 jam sejak order dibuat).
3. Owner menyetujui/menolak dari bot. Setelah disetujui, pengguna boleh
   membeli paket khusus admin itu **satu kali** dengan potong pulsa dari
   nomornya sendiri di web; order lalu ditandai `used`.
4. Tanpa persetujuan, potong pulsa paket khusus admin ditolak 403, dan
   QRIS Smartfren untuk paket itu juga ditolak 403 supaya tidak bypass.

Order disimpan bersama bot di file JSON `ORDERS_FILE` (default
`data/orders.json` di folder web ini; bot diarahkan ke file yang sama
lewat `ORDERS_FILE` di `.env` bot). Modulnya `orders.js`, salinan identik
di folder web dan bot.

Non-admin boleh login OTP nomor sendiri, cek pulsa/masa aktif/paket aktif,
jelajah katalog lengkap, dan checkout QRIS Smartfren untuk paket reguler.
`GET /api/me` menyertakan `isAdmin` untuk menampilkan menu admin di
frontend, tetapi penegakan aturan selalu di server.

## Menjalankan lokal

```sh
cp .env.example .env   # isi SESSION_SECRET dan ADMIN_MDN
node server.js         # http://127.0.0.1:8091
npm test               # tes dengan Smartfren di-stub, tanpa API asli
```

## Deploy di VPS (di belakang Cloudflare tunnel + Caddy)

```sh
git clone https://github.com/Arkael-Dev/Paketan-arkael /opt/paketan-arkael
cd /opt/paketan-arkael
cp .env.example .env
# isi .env: PORT=8091, SESSION_SECRET (openssl rand -hex 32), ADMIN_MDN,
# ADMIN_FEE (default 5000), ORDERS_FILE, QRIS_ADMIN_IMAGE
mkdir -p data
# taruh gambar QRIS merchant owner manual di data/qris-admin.png
# (jangan commit gambar QRIS ke repo)
chmod 600 .env
chown -R clip:clip /opt/paketan-arkael
cp paketan-arkael.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now paketan-arkael
curl -s http://127.0.0.1:8091/api/health
```

Tambahkan blok ini ke Caddyfile (tunnel Cloudflare mengarah ke
`http://localhost:8080`, sama seperti domain Arkael lainnya):

```
http://arkaelpaket.us.ci:8080 {
	reverse_proxy 127.0.0.1:8091
}
```

Lalu reload Caddy: `systemctl reload caddy`.

Update berikutnya cukup `git pull` di `/opt/paketan-arkael` lalu
`systemctl restart paketan-arkael`. File `.env` tidak ikut tertimpa
(ada di `.gitignore`).
