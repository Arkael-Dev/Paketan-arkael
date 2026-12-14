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

## Aturan admin

Admin dikenali dari env `ADMIN_MDN` (nomor Smartfren owner, dibandingkan
setelah normalisasi dengan nomor sesi login). Hanya admin yang boleh:

1. **Bayar potong pulsa** — non-admin `POST /api/buy/pulsa` ditolak 403.
2. **Input kode SKU manual** — `POST /api/admin/sku`, non-admin ditolak 403.
   Non-admin juga tidak bisa membeli kode di luar katalog.
3. **Melihat dan membeli SKU khusus admin** — daftar `ADMIN_ONLY_SKUS` di
   `server.js` (saat ini `UNL40K28D5G_CLM`). Untuk non-admin SKU ini
   disembunyikan dari katalog dan pencarian, dan detailnya menjawab 404.

Non-admin boleh login OTP nomor sendiri, cek pulsa/masa aktif/paket aktif,
jelajah katalog (tanpa SKU khusus admin), dan checkout QRIS Smartfren.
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
# isi .env: PORT=8091, SESSION_SECRET (openssl rand -hex 32), ADMIN_MDN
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
