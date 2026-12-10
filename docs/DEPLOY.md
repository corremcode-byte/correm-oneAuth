# Deploy guide — backend + admin console on an Ubuntu VPS

Ye guide ek single Ubuntu 24.04 VPS ke liye hai: API, worker, PostgreSQL 16, Valkey, Nginx aur HTTPS, sab ek hi machine par. Asli high-availability setup (2 API instances, managed DB, replica) research doc §11.5 / §11.7 mein hai. Wo baad ka step hai.

Bina VPS ke jaldi demo karna ho to §9 (Cloudflare Tunnel) dekho.

## 0. Domain structure (research doc §11.4)

| Host | Kya chalega |
|---|---|
| `auth.<domain>` (e.g. `auth.correm.com`) | OneAuth **API**, Nest, port 4710 ke peeche Nginx. **Ek baar choose karo, kabhi mat badlo**: ye future OIDC issuer hai aur tokens ka `iss` bhi |
| `admin.auth.<domain>` (e.g. `admin.auth.correm.com`) | **Admin console**, static files Nginx se. API ke saath **same-site** hona zaroori hai, kyunki admin cookie `SameSite=Lax` hai |

Dono ke DNS `A` (aur `AAAA`) records VPS ke IP par point karo.

Admin cookie `__Host-oneauth_admin` sirf **HTTPS** par set hoti hai. `__Host-` prefix ke liye `Secure`, `Path=/` aur no `Domain` zaroori hai. Isliye production mein HTTPS ke bina admin login kaam nahi karega.

## 1. Server basics

```bash
sudo apt update && sudo apt -y upgrade
sudo adduser --disabled-password --gecos "" oneauth        # app user (root se mat chalao)
sudo apt -y install git curl ufw nginx certbot python3-certbot-nginx logrotate

# Firewall: sirf SSH + HTTP/HTTPS
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
sudo ufw status
```

PostgreSQL (5432) aur Valkey (6379) sirf `127.0.0.1` par sunenge. Unke ports firewall mein **mat** kholo.

## 2. Node 24 LTS

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs
node -v      # v24.x (backend/package.json engines: >=24.11.0)
```

## 3. PostgreSQL 16 aur Valkey

```bash
# PostgreSQL 16 (Ubuntu 24.04 ka default 16 hai)
sudo apt -y install postgresql-16
sudo -u postgres psql -c "CREATE ROLE oneauth LOGIN PASSWORD '<strong-random-password>';"
sudo -u postgres psql -c "CREATE DATABASE oneauth OWNER oneauth;"

# Valkey (Redis protocol)
sudo apt -y install valkey-server || sudo apt -y install redis-server
# /etc/valkey/valkey.conf (ya redis.conf) mein:
#   bind 127.0.0.1 ::1
#   requirepass <strong-random-password>
#   appendonly yes                  # BullMQ queues ke liye
#   maxmemory-policy noeviction     # queues ke keys evict na hon
sudo systemctl enable --now valkey-server   # ya redis-server
```

Strong password generate karne ke liye: `openssl rand -hex 32`. DB / Valkey passwords `DATABASE_URL` / `REDIS_URL` ke andar jaate hain, aur base64 ke `+ / =` URL ko tod dete hain, isliye yahan **hex** use karo.

## 4. Code, build, env file

```bash
sudo -iu oneauth
git clone <repo-url> app && cd app/backend
npm ci
npx prisma generate
npm run build
exit
```

Env file **repo ke bahar** rakho, permission 600:

```bash
sudo mkdir -p /etc/oneauth
sudo cp /home/oneauth/app/backend/.env.example /etc/oneauth/backend.env
sudo chown root:oneauth /etc/oneauth/backend.env
sudo chmod 640 /etc/oneauth/backend.env      # root likhe, oneauth sirf padhe
sudo nano /etc/oneauth/backend.env            # §8 checklist ke hisaab se bharo
```

Secret files bhi isi folder mein, `chmod 640` ke saath: FCM service account, Play Integrity service account, APNs key.

## 5. Migrate aur seed

```bash
sudo -iu oneauth
cd app/backend
set -a; . /etc/oneauth/backend.env; set +a
npm run migrate          # prisma migrate deploy (sirf pending migrations)
npm run seed             # pehla superadmin (SEED_SUPERADMIN_EMAIL / PASSWORD)
exit
```

Seed ke baad turant `/etc/oneauth/backend.env` se `SEED_SUPERADMIN_PASSWORD` **hata do** (§8).

## 6. Processes: API aur worker alag (systemd)

`/etc/systemd/system/oneauth-api.service`:
```ini
[Unit]
Description=Correm OneAuth API
After=network.target postgresql.service valkey-server.service

[Service]
User=oneauth
WorkingDirectory=/home/oneauth/app/backend
EnvironmentFile=/etc/oneauth/backend.env
ExecStart=/usr/bin/node dist/main.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/oneauth-worker.service` bhi same hai. Bas ye do lines badlo:
- `Description=Correm OneAuth worker (emails, push, maintenance)`
- `ExecStart=/usr/bin/node dist/worker.js`

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now oneauth-api oneauth-worker
sudo systemctl status oneauth-api oneauth-worker
journalctl -u oneauth-api -f        # logs (pino JSON, secrets redacted)
curl -s http://127.0.0.1:4710/health
```

pm2 bhi chal sakta hai (`pm2 start dist/main.js --name oneauth-api`, `pm2 start dist/worker.js --name oneauth-worker`, `pm2 save`, `pm2 startup`). systemd ko prefer karo: OS ke saath aata hai aur sandboxing deta hai.

**Logs:**
- journald khud rotate karta hai. `/etc/systemd/journald.conf` mein `SystemMaxUse=1G` set karo.
- pm2 use karo to `pm2 install pm2-logrotate`.
- Nginx logs `logrotate` se rotate hote hain (default config).

## 7. Nginx + HTTPS (Let's Encrypt)

`/etc/nginx/sites-available/oneauth`:
```nginx
# API
server {
    server_name auth.example.com;
    client_max_body_size 1m;           # backups: BACKUP_MAX_BYTES (256 KB) + base64
    location / {
        proxy_pass http://127.0.0.1:4710;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
    }
}

# Admin console (static)
server {
    server_name admin.auth.example.com;
    root /var/www/oneauth-admin;
    index index.html;
    location / { try_files $uri /index.html; }
    location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; }
    # Headers a <meta> CSP cannot set (frontend/README.md "Security headers"):
    add_header Content-Security-Policy "frame-ancestors 'none'" always;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
}
```

```bash
sudo ln -s /etc/nginx/sites-available/oneauth /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d auth.example.com -d admin.auth.example.com   # HTTPS + auto renew
sudo certbot renew --dry-run
```

**Admin console build.** Ye build apne PC ya VPS par kar sakte ho:
```bash
cd frontend
npm ci
VITE_API_BASE_URL=https://auth.example.com npm run build   # variable build command ko milna chahiye; CSP connect-src isi origin par banta hai
sudo rsync -a --delete dist/ /var/www/oneauth-admin/
```

Backend env mein set karo:
- `CORS_ORIGINS=https://admin.auth.example.com` (no `*`, no trailing slash).
- `TRUST_PROXY_HOPS=1`. Nginx ek hop hai; isse rate limits aur audit logs ko asli client IP milta hai.

## 8. Production env checklist (`/etc/oneauth/backend.env`)

- [ ] `NODE_ENV=production`.
  - App production rules apne aap check karta hai: https `PUBLIC_BASE_URL`, `ADMIN_COOKIE_SECURE=true`, no skip-policy seed.
  - Production mein Swagger band rehta hai. Verify: `curl -I https://auth.example.com/docs` ka result **404** aana chahiye.
- [ ] `PUBLIC_BASE_URL=https://auth.example.com` aur `JWT_ISSUER` same rakho. Ye ek baar set ho gaya to kabhi mat badlo.
- [ ] `DATABASE_URL` / `REDIS_URL` mein **naye strong passwords** daalo, aur hosts `127.0.0.1` rakho.
- [ ] **Naye secrets generate karo. Dev wale reuse mat karna.**
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # KEK, PASSWORD_PEPPER
  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))" # har COOKIE_SECRETS entry
  ```
  - `KEK` (32 bytes) aur `KEK_ID=prod-kek-1`.
  - `COOKIE_SECRETS` (har entry ≥ 32 chars).
  - `PASSWORD_PEPPER` (≥ 32 bytes). **Pepper badalne se purane password hashes invalid ho jaate hain.** Isliye ise sirf **fresh DB** par set karo, aur baad mein kabhi mat badlo.
- [ ] `SEED_SUPERADMIN_SKIP_POLICY=false`. Production mein app isse start hi nahi hoga.
- [ ] Superadmin ka **strong password** rakho (≥ 16 chars, password manager se).
- [ ] Pehle seed ke baad `SEED_SUPERADMIN_PASSWORD` (aur email) env file se **hata do**.
- [ ] **SMTP:**
  - **Hostinger SMTP password badlo.** Purana password chat mein leak ho chuka hai, use compromised maano.
  - Naya password sirf env file mein rakho.
  - `EMAIL_SMTP_SECURE=true` + port 465 (ya STARTTLS 587 + `false`).
  - `EMAIL_FROM` apne domain ka rakho. Domain par SPF / DKIM / DMARC set karo.
- [ ] Push ke liye `FCM_PROJECT_ID` + `FCM_SERVICE_ACCOUNT_PATH=/etc/oneauth/fcm-service-account.json` (chmod 640).
- [ ] **Attestation:**
  - Policy (Admin → Policies) mein `attestationMode` pehle **monitor** rakho.
  - Asli phones par `passed` dikhne ke baad hi `enforce` karo. Enforce ke liye Play Integrity ka config zaroori hai (`PLAY_INTEGRITY_*`).
- [ ] Certificate pinning: `CERT_PINNING_ENFORCE=false` se shuru karo. Pins (current + backup) set karke app build mein on karna pinning test ke baad hi.
- [ ] Rate limits: defaults theek hain (`RATE_LIMIT_*`, auth limits code mein). Load test ke baad tune karo.
- [ ] `ARGON2_MEMORY_KIB` / `ARGON2_TIME_COST`: server par itna badhao ki ek hash ~250–500 ms le.
- [ ] `LOG_LEVEL=info`.
- [ ] `TRUST_PROXY_HOPS=1` aur `CORS_ORIGINS=https://admin.auth.example.com`.
- [ ] File permissions: `ls -l /etc/oneauth` mein sab `root:oneauth 640` hona chahiye.

## 9. Backups aur restore drill

`/etc/cron.d/oneauth-backup`. Raat 2 baje backup, 14 din tak rakhenge:
```cron
0 2 * * * postgres pg_dump -Fc oneauth > /var/backups/oneauth/oneauth-$(date +\%F).dump && find /var/backups/oneauth -name '*.dump' -mtime +14 -delete
```
```bash
sudo mkdir -p /var/backups/oneauth && sudo chown postgres: /var/backups/oneauth && sudo chmod 700 /var/backups/oneauth
```

- Backups ko **off-server** bhi copy karo, encrypted (e.g. `age` / `gpg`, phir object storage mein).
- Vault backups pehle se client-side encrypted hain, lekin DB mein users, audit aur keys (KEK se encrypted) bhi hain.

**Restore drill (har mahine):**
```bash
sudo -u postgres createdb oneauth_restore_test
sudo -u postgres pg_restore -d oneauth_restore_test /var/backups/oneauth/oneauth-YYYY-MM-DD.dump
sudo -u postgres psql -d oneauth_restore_test -c "select count(*) from users;"
sudo -u postgres dropdb oneauth_restore_test
```

KEK ka bhi alag, safe backup rakho (password manager / HSM). KEK ke bina DB backup se JWT keys aur server secrets decrypt nahi honge.

## 10. Update / redeploy

```bash
sudo -iu oneauth
cd app && git pull
cd backend && npm ci && npx prisma generate && npm run build
set -a; . /etc/oneauth/backend.env; set +a; npm run migrate
exit
sudo systemctl restart oneauth-api oneauth-worker
```

Admin console ke liye dobara build karke `rsync` karo (§7).

## 11. Cloudflare Tunnel: bina VPS ke demo

Iske liye PC par backend chal raha hona chahiye (`docs/RUN-LOCALLY.md`).

1. `cloudflared` install karo (Windows: `winget install --id Cloudflare.cloudflared`).
2. **Quick tunnel** (koi account nahi chahiye, URL har baar random):
   ```powershell
   cloudflared tunnel --url http://localhost:4710
   ```
   Output mein `https://<random>.trycloudflare.com` milega. Yahi URL APK ka `EXPO_PUBLIC_API_BASE_URL` banega (`docs/APK-BUILD.md`).
3. Backend `.env` mein set karo:
   - `TRUST_PROXY_HOPS=1`.
   - `PUBLIC_BASE_URL` aur `APP_LINK_BASE_URL` tunnel URL par, taaki email links sahi banen.
   - Admin console bhi tunnel se chahiye to doosra tunnel `--url http://localhost:5710` chalao aur `CORS_ORIGINS` mein us URL ko daalo.
4. **Stable URL** ke liye Cloudflare account + apna domain lo:
   - `cloudflared tunnel login`
   - `cloudflared tunnel create oneauth`
   - `cloudflared tunnel route dns oneauth auth.example.com`
   - config.yml mein `ingress: [{hostname: auth.example.com, service: http://localhost:4710}, {service: http_status:404}]` likho
   - `cloudflared tunnel run oneauth`

Limits:
- PC band hone par service band ho jaati hai.
- Quick tunnel ka URL har restart par badalta hai, to har baar naya APK banana padta hai.
- Ye sirf demo / UAT ke liye hai, production ke liye nahi.
