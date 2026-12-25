# Deployer

Web UI untuk menyiapkan environment server dan deploy project dari Git.

## Instalasi di server

Jalankan sebagai user biasa yang punya akses sudo (atau sebagai root):

```bash
curl -fsSL <url-installer>/installer.sh | bash
```

Installer akan:

1. Menginstall git, Podman, PostgreSQL, Go, dan pgroll (Bun/Docker hanya kalau dipilih, lihat di bawah).
2. Membuat user PostgreSQL `supersuper` (superuser) dan mengaktifkan login password via TCP.
3. Mengizinkan `sudo` tanpa password untuk user tersebut (`/etc/sudoers.d/deployer-<user>`),
   karena service berjalan tanpa terminal dan perlu menginstall paket, menulis config nginx, dll.
4. Mengunduh project ini ke `~/deployer`. Kalau sudah ada instalasi sebelumnya, `deployments/` dan `.env` dipertahankan.
5. Membuat `.env` berisi `DEPLOYER_TOKEN` acak.
6. Build image `localhost/deployer:latest` lalu memasang dan menjalankan service systemd `deployer` (port 3000).

Pilihan (environment variable saat menjalankan installer):

| Variabel | Nilai | Keterangan |
|---|---|---|
| `DEPLOYER_MODE` | `podman` (default) | Deployer jalan di container Podman rootful. |
| | `host` | Deployer jalan langsung di host (bun + systemd), seperti versi lama. |
| `CONTAINER_ENGINE` | `podman` (default) / `docker` | Engine untuk container aplikasi (FrankenPHP). Tersimpan di `.env`. |

```bash
curl -fsSL <url-installer>/installer.sh | DEPLOYER_MODE=host CONTAINER_ENGINE=docker bash
```

### Cara kerja mode Podman

Container berjalan dengan `--privileged --pid=host --network=host`. Image hanya membawa Bun + source;
setiap command (git, bash, apt/dnf, nginx, podman, psql) dijalankan **di host** lewat
`nsenter -t 1 … runuser -u <user>`, dan file host diakses lewat `/proc/1/root`. Jadi perilakunya sama
dengan mode host: runtime terpasang di host, repo ada di `~/deployer/deployments`, user yang dipakai sama.
Variabel yang dipasang service: `HOST_USER`, `HOST_UID`, `HOST_GID`, `HOST_HOME`, `HOST_PATH`, `DEPLOY_ROOT`.

> Container ini setara akses root ke host. Itu memang kebutuhan Deployer (sama seperti sudo tanpa password
> di mode host); jangan buka port 3000 ke publik, pakai SSH tunnel.

Token untuk login ditampilkan di akhir instalasi dan tersimpan di `~/deployer/.env`.

## Cara deploy

Buka `http://<ip-server>:3000`, klik **Auth**, isi Deployer Token (dan token GitHub kalau repo-nya private), lalu:

- **Repository URL / Branch**: repo di-clone ke `~/deployer/deployments/<nama-repo>`.
  Deploy berikutnya akan menjalankan `git fetch` + `git reset --hard`, jadi `.env` dan file yang di-ignore tidak hilang.
- **Runtime**: hanya diinstall kalau belum ada (Node.js, Python, PHP+Composer, Redis, Docker, Nginx).
- **Post-deployment script**: bash yang dijalankan di folder repo. Variabel yang tersedia:
  `$APP_NAME`, `$APP_DIR`, `$APP_PORT`, `$APP_DOMAIN`, `$BRANCH`, `$DEPLOY_ID`.
- **FrankenPHP**: build image (Podman, atau Docker kalau `CONTAINER_ENGINE=docker`) dari repo Laravel
  (termasuk `composer install`) lalu menjalankan container `deployer-<repo>` dengan `--network host` di App Port.
  Kalau ada, `.env` dan `storage/` repo di-mount ke container. Di Podman memakai `--restart always` +
  `podman-restart.service` supaya hidup lagi setelah reboot. Cek dengan `sudo podman ps`.
- **Nginx**: membuat reverse proxy `domain → 127.0.0.1:<App Port>` di `/etc/nginx/conf.d/deployer-<repo>.conf`.

Urutan proses: siapkan runtime → clone/pull → post-deployment script → FrankenPHP → Nginx.
Log muncul langsung di Live Console.

`/laravel`: install Laravel baru di sebuah path (atau konfigurasi Laravel yang sudah ada), set `.env` ke PostgreSQL,
buat database-nya, lalu jalankan `pgroll init`.

## Development

```bash
bun install
echo "DEPLOYER_TOKEN=dev" > .env
bun run dev
```

## Operasional

```bash
sudo journalctl -u deployer -f      # log
sudo systemctl restart deployer     # restart
sudo podman ps                      # container deployer & aplikasi (mode podman)
```

Update mode Podman: jalankan ulang installer (source diunduh ulang, image di-build ulang, `.env` dan
`deployments/` dipertahankan). Build image manual: `sudo podman build -t localhost/deployer:latest ~/deployer`.
