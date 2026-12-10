# Correm OneAuth: deploy and APK handover guide

**For:** the person who deploys Correm OneAuth, and the Claude Code (or any AI assistant) helping them.
**Goal:** a working production backend + admin console on a VPS over HTTPS, and an Android APK that talks to it.
**Repo:** the project owner shares the GitHub link. Everything here is already in the code; no code changes are needed.

---

## 0. Read this first

### 0.1 What you are building

```
                 Internet (HTTPS only)
                        |
          +-------------+---------------------------+
          |  VPS (Ubuntu)                            |
          |                                          |
          |  Nginx :443                              |
          |   |- auth.<domain>        -> API :4710   |  (Node, systemd "oneauth-api")
          |   |- admin.auth.<domain>  -> static files|  (admin console, React build)
          |                                          |
          |  Worker (systemd "oneauth-worker")       |  emails, push, maintenance jobs
          |  PostgreSQL 16  :5432  (localhost only)  |
          |  Valkey / Redis :6379  (localhost only)  |
          +------------------------------------------+

  Android phone: OneAuth APK (built in the cloud by Expo EAS) -> https://auth.<domain>
  Browser: https://admin.auth.<domain> (superadmin console)
```

### 0.2 The order of work

| Step | What | Who | Time |
|---|---|---|---|
| 1 | Prepare the VPS (packages, database, Valkey, code) | deployer | 30–45 min |
| 2 | Passwords and secrets, production env file | deployer + owner | 15 min |
| 3 | Start the backend, Nginx, HTTPS, admin console; verify | deployer | 30 min |
| 4 | Expo account and Firebase project | owner + deployer | 15 min |
| 5 | Build the APK, back up the signing key, install on a phone | deployer | 30 min (mostly waiting) |
| 6 | First sign-in (phone first, then admin console) and final checks | owner | 15 min |

Do the steps **in this order**. Each step ends with a **"Check"** box. Do not continue if a check fails: see §8 "Problems".

### 0.3 Rules (for the human and for Claude Code)

1. **Secrets never go into chat, git, email or screenshots.** This includes the SMTP password, the superadmin password, database / Valkey passwords, KEK, PEPPER, cookie secrets, the Firebase service-account JSON, and the Android keystore.
   - Secrets that the guide generates are created **on the VPS** by a command and written straight into the env file. They are never printed.
   - Secrets that the **owner** knows (SMTP password, superadmin password) are **typed by a human** into the env file with `sudo nano`. Claude Code must **not** ask for them in chat.
2. **Do not touch other things on the VPS.** If other websites or services already run there, do not stop, restart or overwrite them. Only add the new files named in this guide. Ask the owner first if something conflicts.
3. **Never commit** `.env` files, `google-services.json`, service-account JSON files or keystores. The repo's `.gitignore` already ignores them.
4. Everything in a box like `<THIS>` is a value you must replace.

### 0.4 Instructions for Claude Code (read before doing anything)

**Your first job is to collect everything, before running any command.**

1. **First reply:** send the owner the questionnaire in §0.6, all questions in **one** message. Do not start Step 1 until every item marked *needed now* is answered or confirmed.
2. **Secrets are never collected.** For each secret in §0.5, ask only "**is it ready?** (yes / no)". Never ask for the value, the file content or a screenshot. The human types secrets on the server or uploads them in a web console when the step comes.
3. If the owner does not have something, show them the **"Where to get it"** steps from §0.5 for that item, and wait.
4. Then work through §1 → §6 in order. Run one command block at a time and show the result of each **Check**.
5. When a step says **"HUMAN:"**, stop and let the human do it: typing a secret, clicking in a web console, installing on a phone.
6. **Copy commands from the Markdown file in the repository**, `docs/DEPLOY-AND-APK-HANDOVER.md`, not from the PDF. The PDF wraps long lines, and a wrapped line can break a command. The content is the same.
7. If a command fails, read the error, check §8, and explain the cause before changing anything. Do not change application code; this guide needs no code changes.
8. Never run destructive commands that this guide does not list: dropping databases, `rm -rf` on unknown paths, or stopping services that belong to other projects.

### 0.5 Everything you need, and where to get it

Legend:
- **Kind:** *info* = can be shared in chat; **SECRET** = never in chat, Claude Code only asks "is it ready?".
- **When:** *now* = needed before Step 1; *Step N* = needed by that step.

#### A. Server and domain

| # | What | Kind | When | Where to get it (step by step) |
|---|---|---|---|---|
| Q1 | **VPS**: public IPv4, SSH username, how you log in (password or SSH key), OS version, RAM / CPU / disk, sudo yes/no | info | now | 1. Log in to the VPS provider's panel (Hostinger, DigitalOcean, AWS Lightsail …). 2. Open the server's overview page: it shows the IP, OS, RAM, disk and the root / SSH user. 3. Needed: **Ubuntu 24.04** (22.04 also works), RAM ≥ 2 GB (4 GB better), disk ≥ 20 GB, and a user with **sudo**. 4. Test: `ssh <user>@<ip>` and then `sudo -v`. |
| — | **SSH password / private key** for the VPS | **SECRET** | now | From the provider panel (root password or the SSH key you added when creating the VPS). The human logs in; it is never pasted into chat. |
| Q2 | **Domain names**: API host (default `auth.<domain>`) and admin host (default `admin.auth.<domain>`), and **who manages DNS** | info | now | 1. Find where the domain is registered / where its DNS is managed: Hostinger, GoDaddy, Cloudflare … (whoever bought the domain knows; or run `nslookup -type=NS <domain>` and look at the name servers). 2. Log in there and open the **DNS / DNS zone** page. You will add two `A` records in §1.2. 3. **Choose the API host once.** It is permanent (it becomes the token issuer). |
| Q3 | Is anything already running on the VPS on ports **80 / 443** (another website, Apache, Nginx site, cPanel / Plesk)? Anything on **5432 / 6379**? | info | now | Ask whoever manages the VPS. Or check it yourself in §1.1 (`ss -tlnp`). If something is there, we add our sites next to it and never replace it. |
| Q7 | An email address for **Let's Encrypt** certificate notices | info | Step 3 | Any inbox the team reads (e.g. the owner's or IT's). |

#### B. Code

| # | What | Kind | When | Where to get it (step by step) |
|---|---|---|---|---|
| Q4 | **GitHub repository** SSH URL (`git@github.com:<owner>/<repo>.git`), and who can add a **deploy key** | info | now | 1. Open the repo on GitHub → green **Code** button → **SSH** tab → copy the URL. 2. Only a repo **admin** can add a deploy key (Settings → Deploy keys). Note who that is. In §1.6 they paste a *public* key that the VPS generates. |

#### C. Email (OTP codes, invites, alerts)

| # | What | Kind | When | Where to get it (step by step) |
|---|---|---|---|---|
| Q5 | **SMTP settings**: host, port, security (SSL on 465 or STARTTLS on 587), username (usually the full mailbox address), **sender** text, e.g. `Correm OneAuth <noreply@yourdomain.com>` | info | Step 2 | Hostinger: 1. log in to **hPanel**; 2. open **Emails** → your domain → **Email accounts**; 3. choose the sending mailbox (e.g. `noreply@…`); 4. open its **configuration / connect apps** page, which shows the **SMTP host and port**. (Menu names can differ slightly.) Other providers have the same information on their "SMTP / IMAP settings" page. |
| — | **New SMTP password** | **SECRET** | Step 2 | The old Hostinger password was shared in chat, so **change it first**: hPanel → Emails → Email accounts → the mailbox → **change password**. The human types the new one on the server in §2.4. |
| — | Sender domain **SPF / DKIM / DMARC** records | info | before real users | In the email provider's panel (Hostinger: Emails → domain → **DNS / authentication**). Without them, emails often land in spam. |

#### D. First superadmin

| # | What | Kind | When | Where to get it (step by step) |
|---|---|---|---|---|
| Q6 | **Superadmin email**: a real inbox the owner reads | info | Step 2 | The owner decides. Sign-in codes are emailed here. |
| — | **Superadmin password** | **SECRET** | Step 2 | The owner creates it in a **password manager** (Bitwarden, 1Password …): 16+ random characters, not used anywhere else. The human types it on the server in §2.4. |
| — | A **password manager** for the team's secrets | tool | Step 2 | Needed to store: KEK, PASSWORD_PEPPER, the superadmin password, the Android keystore and the recovery codes. |

#### E. Mobile app build and push

| # | What | Kind | When | Where to get it (step by step) |
|---|---|---|---|---|
| Q8 | **Expo account** that will own the app (owner's or a company account) | info | Step 4 | 1. Go to https://expo.dev → **Sign up** (free). 2. Verify the email. 3. Optional: create an **organization** for the company and invite the deployer. Tell Claude Code the account / organization name. |
| — | Expo **password** | **SECRET** | Step 4 | The human types it in the terminal at `npx eas-cli login`. |
| Q10 | **Firebase project** for push notifications (optional, recommended) | info | Step 4 | 1. Go to https://console.firebase.google.com with a Google account. 2. **Add project** (Google Analytics not needed). 3. Tell Claude Code the **Project ID** (Project settings → General). Then follow §4.2. |
| — | `google-services.json` and the Firebase **service-account JSON** | **SECRET** files | Step 4 | Created in §4.2. The human uploads them (expo.dev dashboard / `scp` to the VPS). Never attach them to chat. |
| Q9 | **Build computer**: Windows / macOS / Linux, with **Node.js 24** and **git** | info | Step 4 | Node 24: https://nodejs.org (LTS installer). Git: https://git-scm.com. Check: `node -v` (v24.x) and `git --version`. The APK is built in Expo's cloud; this computer only starts the build. |
| Q11 | An **Android phone** for testing, with a **screen lock** (PIN / pattern / fingerprint) | info | Step 5 | Any Android 7+ phone. OneAuth refuses to create its hardware key without a screen lock. |

### 0.6 The first message Claude Code sends (copy this)

> Hi! Before I start the Correm OneAuth deployment I need the items below. Please answer the **info** questions here. For **secrets**, only tell me "ready" or "not ready". Never paste passwords, keys or files into this chat.
>
> **Server and domain**
> - Q1: VPS public IP, SSH username, login method (password / key), OS version, RAM, disk. Do you have sudo?
> - Q2: API host (default `auth.<domain>`) and admin host (default `admin.auth.<domain>`). Where is the DNS managed, and can you add records there?
> - Q3: Is anything already running on the VPS (websites, Apache / Nginx, cPanel, PostgreSQL, Redis)?
> - Q7: Email address for Let's Encrypt certificate notices.
>
> **Code**
> - Q4: GitHub repo SSH URL. Who can add a deploy key to the repo?
>
> **Email**
> - Q5: SMTP host, port, SSL (465) or STARTTLS (587), username, and the sender text, e.g. `Correm OneAuth <noreply@yourdomain.com>`.
>
> **Superadmin**
> - Q6: Email address of the first superadmin.
>
> **App**
> - Q8: Expo account or organization name.
> - Q10: Firebase Project ID, or "skip push for now".
> - Q9: Which computer builds the APK (OS)? Are Node 24 and git installed?
> - Q11: Is an Android phone with a screen lock available for testing?
>
> **Secrets: just say ready / not ready**
> - SSH access to the VPS
> - NEW SMTP password (old one must be changed first)
> - Superadmin password (in a password manager)
> - Expo login
> - A password manager for the team's secrets
>
> Anything you don't have yet, I'll tell you exactly where to get it.

---

## 1. Step 1: prepare the VPS

Log in to the VPS with SSH. Use one terminal session for Steps 1–3 if you can.

Set your hosts once per terminal session (replace with the answers to Q2):

```bash
export API_HOST=auth.<domain>            # e.g. auth.correm.com
export ADMIN_HOST=admin.auth.<domain>    # e.g. admin.auth.correm.com
```

### 1.1 Check the machine

```bash
lsb_release -ds          # OS: Ubuntu 24.04 (or 22.04)
free -h                  # RAM: total >= 2 GB
df -h /                  # free disk >= 20 GB
sudo -v && echo SUDO_OK  # sudo works
sudo ss -tlnp | grep -E ':(80|443|4710|5432|6379)\b' || echo "ports free"
```

**Check:** Ubuntu, RAM ≥ 2 GB, `SUDO_OK`.
- If something already listens on **80/443**, tell the owner (Q3) and follow §1.4 note.
- If something already uses **5432** (PostgreSQL) or **6379** (Redis), **stop and ask the owner**. Do not touch it. The guide can use other ports; see §8.

### 1.2 DNS records

**HUMAN (owner / DNS manager):** in the DNS panel add two records that point to the VPS's public IPv4 address:

| Type | Name | Value |
|---|---|---|
| A | `auth` (→ `auth.<domain>`) | `<VPS IPv4>` |
| A | `admin.auth` (→ `admin.auth.<domain>`) | `<VPS IPv4>` |

If the DNS is on Cloudflare, set these two records to **DNS only** (grey cloud) for now, so that certbot works.

```bash
curl -4 -s https://ifconfig.me; echo      # the VPS's public IPv4
getent hosts "$API_HOST" "$ADMIN_HOST"    # both must show that IP (DNS may take 5-30 min)
```

**Check:** both names resolve to the VPS IP.

### 1.3 Base packages and firewall

```bash
sudo apt update && sudo apt -y upgrade
sudo apt -y install git curl ufw nginx certbot python3-certbot-nginx rsync build-essential python3 logrotate

# Firewall: allow SSH FIRST (otherwise you lock yourself out), then web.
sudo ufw allow OpenSSH          # if SSH runs on a custom port: sudo ufw allow <port>/tcp
sudo ufw allow 'Nginx Full'     # ports 80 + 443
sudo ufw --force enable
sudo ufw status
```

**Check:** `ufw status` shows `OpenSSH` and `Nginx Full` as ALLOW. PostgreSQL and Valkey ports are **not** opened. They only listen on localhost.

### 1.4 Node.js 24

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs
node -v      # must be v24.11 or newer
```

> Note (Q3): if the VPS already runs Nginx for other sites, do **not** remove them. In §3.4 we only **add** a new file `/etc/nginx/sites-available/oneauth`. If Apache or a hosting panel owns ports 80/443, stop and ask the owner.

### 1.5 PostgreSQL 16 and Valkey (software only; passwords come in Step 2)

```bash
# PostgreSQL 16. Ubuntu 24.04 ships it:
sudo apt -y install postgresql-16 || {
  # Ubuntu 22.04: use the official PostgreSQL repository
  sudo apt -y install postgresql-common && sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y && sudo apt -y install postgresql-16; }
sudo systemctl enable --now postgresql

# Valkey (Redis-compatible). Falls back to Redis if Valkey is not packaged.
sudo apt -y install valkey-server || sudo apt -y install redis-server
```

**Check:** `sudo -u postgres psql -c "select version();"` shows PostgreSQL 16. `systemctl is-active valkey-server || systemctl is-active redis-server` prints `active`.

### 1.6 App user and code

```bash
sudo adduser --disabled-password --gecos "" oneauth     # the app runs as this user, never as root
sudo -iu oneauth ssh-keygen -t ed25519 -N "" -f /home/oneauth/.ssh/id_ed25519 -C "oneauth-vps-deploy"
sudo cat /home/oneauth/.ssh/id_ed25519.pub              # PUBLIC key: safe to share
```

**HUMAN (owner):** GitHub → repo → Settings → **Deploy keys** → Add deploy key. Paste the public key, keep **"Allow write access" OFF**, save.

```bash
sudo -iu oneauth bash -c 'ssh -o StrictHostKeyChecking=accept-new -T git@github.com; true'   # "successfully authenticated"
sudo -iu oneauth git clone git@github.com:<owner>/<repo>.git app      # use the SSH URL from Q4
```

Build the backend:

```bash
sudo -iu oneauth bash -c 'cd ~/app/backend && npm ci && npx prisma generate && npm run build'
```

**Check:** `ls /home/oneauth/app/backend/dist/main.js /home/oneauth/app/backend/dist/worker.js` shows both files.

---

## 2. Step 2: passwords, secrets and the production env file

### 2.1 HUMAN (owner) before you start

- [ ] **Change the Hostinger SMTP mailbox password** in the Hostinger panel. The old one was shared in chat, so treat it as compromised. The new password is only typed into the server env file (§2.4). It goes nowhere else.
- [ ] Choose a **strong superadmin password**: ≥ 16 characters, from a password manager. Do not reuse any dev password.

### 2.2 Generate secrets and set the database / Valkey passwords

Run this block **as is**. It generates every secret on the server, sets the PostgreSQL and Valkey passwords, and writes them into `/etc/oneauth/backend.env`. **Nothing is printed.**

```bash
sudo install -d -m 750 -o root -g oneauth /etc/oneauth

DB_PASS=$(openssl rand -hex 32)          # hex: safe inside a URL
REDIS_PASS=$(openssl rand -hex 32)
KEK=$(openssl rand -base64 32)           # exactly 32 random bytes
PEPPER=$(openssl rand -base64 32)
COOKIE1=$(openssl rand -base64 48 | tr '+/' '-_' | tr -d '=')

# PostgreSQL: app role + database
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
CREATE ROLE oneauth LOGIN PASSWORD '${DB_PASS}';
CREATE DATABASE oneauth OWNER oneauth;
SQL

# Valkey / Redis: localhost only, password, durable queues
CONF=/etc/valkey/valkey.conf; [ -f "$CONF" ] || CONF=/etc/redis/redis.conf
SVC=valkey-server; systemctl list-unit-files | grep -q '^valkey-server' || SVC=redis-server
printf '\n# --- Correm OneAuth ---\nbind 127.0.0.1 -::1\nrequirepass %s\nappendonly yes\nmaxmemory-policy noeviction\n' "$REDIS_PASS" | sudo tee -a "$CONF" >/dev/null
sudo systemctl restart "$SVC"

# Env file (values filled later by a human are left empty here)
sudo tee /etc/oneauth/backend.env >/dev/null <<ENV
# Correm OneAuth production env. Owner: root, group oneauth, mode 640. NEVER copy into git or chat.
NODE_ENV=production
PORT=4710
PUBLIC_BASE_URL=https://${API_HOST}
TRUST_PROXY_HOPS=1
LOG_LEVEL=info
CORS_ORIGINS=https://${ADMIN_HOST}

DATABASE_URL=postgresql://oneauth:${DB_PASS}@127.0.0.1:5432/oneauth
REDIS_URL=redis://:${REDIS_PASS}@127.0.0.1:6379/0

KEK_SOURCE=env
KEK_ID=prod-kek-1
KEK=${KEK}
COOKIE_SECRETS=${COOKIE1}
PASSWORD_PEPPER=${PEPPER}

JWT_ISSUER=https://${API_HOST}
JWT_AUDIENCE=oneauth-api
JWT_SIGNING_ALG=ES256
JWT_ACCESS_TOKEN_TTL_SECONDS=1800
JWT_KEY_ROTATION_DAYS=90

ARGON2_MEMORY_KIB=19456
ARGON2_TIME_COST=2
ARGON2_PARALLELISM=1

OTP_TTL_SECONDS=300
OTP_MAX_ATTEMPTS=5
OTP_RESEND_COOLDOWN_SECONDS=60
OTP_MAX_RESENDS=3
REGISTRATION_TICKET_TTL_SECONDS=600
DEVICE_SIGNATURE_MAX_SKEW_SECONDS=60

APP_LINK_BASE_URL=
INVITE_TTL_HOURS=72
PASSWORD_RESET_TTL_MINUTES=30

BACKUP_MAX_BYTES=262144
BACKUP_KEEP_VERSIONS=5

ADMIN_COOKIE_SECURE=true
ADMIN_REAUTH_SECONDS=300
ADMIN_AUDIT_EXPORT_MAX_ROWS=50000

SEED_SUPERADMIN_EMAIL=
SEED_SUPERADMIN_PASSWORD=
SEED_SUPERADMIN_SKIP_POLICY=false

RATE_LIMIT_TTL_SECONDS=60
RATE_LIMIT_MAX=100

EMAIL_PROVIDER=smtp
EMAIL_FROM=
EMAIL_SMTP_HOST=
EMAIL_SMTP_PORT=465
EMAIL_SMTP_SECURE=true
EMAIL_SMTP_USER=
EMAIL_SMTP_PASSWORD=

CHALLENGE_TTL_SECONDS=120
CHALLENGE_MAX_OPEN=3
CHALLENGE_MAX_NUMBER_ATTEMPTS=3
CHALLENGE_CREATE_LIMIT_PER_15_MIN=10
PUSH_MAX_ATTEMPTS=4
PUSH_RETRY_BASE_DELAY_MS=2000

# Push (Step 4). Set both or leave both empty.
FCM_PROJECT_ID=
FCM_SERVICE_ACCOUNT_PATH=

# iOS: not in scope now, leave empty
APNS_KEY_ID=
APNS_TEAM_ID=
APNS_KEY_PATH=
APNS_BUNDLE_ID=
APNS_ENV=

# Attestation: leave empty for now (policy starts in "monitor"), see section 6
PLAY_INTEGRITY_PACKAGE_NAME=
PLAY_INTEGRITY_SERVICE_ACCOUNT_PATH=
APP_ATTEST_TEAM_ID=
APP_ATTEST_BUNDLE_ID=
APP_ATTEST_ENV=
ATTESTATION_STATUS_URL=https://android.googleapis.com/attestation/status

CERT_PINNING_ENFORCE=false
CERT_PINNING_SPKI_SHA256=

OTEL_EXPORTER_OTLP_ENDPOINT=
ENV

sudo chown root:oneauth /etc/oneauth/backend.env
sudo chmod 640 /etc/oneauth/backend.env
unset DB_PASS REDIS_PASS KEK PEPPER COOKIE1
```

**Check:**
```bash
sudo ls -l /etc/oneauth/backend.env                       # -rw-r----- root oneauth
sudo grep -c '=.\+' /etc/oneauth/backend.env              # many non-empty lines
sudo grep -E '^(KEK|PASSWORD_PEPPER|COOKIE_SECRETS)=.{32,}' /etc/oneauth/backend.env | wc -l   # 3
```

> **Important:**
> - **PASSWORD_PEPPER** must never change after the first user exists; changing it breaks every password.
> - Back up **KEK** separately in the owner's password manager. Without it, a database backup cannot be decrypted.
>
> **HUMAN** copies the two values from the file into the password manager, on the VPS screen, never via chat:
> ```bash
> sudo grep -E '^(KEK|PASSWORD_PEPPER)=' /etc/oneauth/backend.env
> ```

### 2.3 Non-secret values (Claude Code may fill these in with the owner's answers)

```bash
sudo sed -i \
  -e 's|^EMAIL_FROM=.*|EMAIL_FROM="Correm OneAuth <noreply@<domain>>"|' \
  -e 's|^EMAIL_SMTP_HOST=.*|EMAIL_SMTP_HOST=<smtp host, e.g. smtp.hostinger.com>|' \
  -e 's|^EMAIL_SMTP_PORT=.*|EMAIL_SMTP_PORT=<465 or 587>|' \
  -e 's|^EMAIL_SMTP_SECURE=.*|EMAIL_SMTP_SECURE=<true for 465, false for 587>|' \
  -e 's|^EMAIL_SMTP_USER=.*|EMAIL_SMTP_USER=<smtp username>|' \
  -e 's|^SEED_SUPERADMIN_EMAIL=.*|SEED_SUPERADMIN_EMAIL=<superadmin email from Q6>|' \
  /etc/oneauth/backend.env
```

The sender domain should have **SPF, DKIM and DMARC** records, or emails land in spam. This is the owner's DNS task, done in the email provider's panel.

### 2.4 HUMAN: type the two secrets yourself

```bash
sudo nano /etc/oneauth/backend.env
```

Fill in these two lines, then save (Ctrl+O, Enter, Ctrl+X):

- `EMAIL_SMTP_PASSWORD=` the **new** SMTP password (§2.1). If it contains spaces or `#`, wrap it in double quotes.
- `SEED_SUPERADMIN_PASSWORD=` the superadmin password (§2.1). It must be at least 12 characters and not a common password.

**Check (prints only "set" / "EMPTY", never the values):**
```bash
for k in EMAIL_SMTP_PASSWORD SEED_SUPERADMIN_PASSWORD EMAIL_SMTP_USER EMAIL_FROM SEED_SUPERADMIN_EMAIL; do
  sudo grep -q "^$k=.\+" /etc/oneauth/backend.env && echo "$k set" || echo "$k EMPTY"; done
```

---

## 3. Step 3: start the backend, Nginx, HTTPS, admin console

### 3.1 Database migrations and the first superadmin

```bash
sudo -iu oneauth bash -c 'cd ~/app/backend && set -a && . /etc/oneauth/backend.env && set +a && npm run migrate && npm run seed'
```

**Check:** migrate ends with "All migrations have been successfully applied" (or "No pending migrations"). Seed ends without an error.

Then **remove the seed password** from the file at once. It is not needed any more:
```bash
sudo sed -i -e 's|^SEED_SUPERADMIN_PASSWORD=.*|SEED_SUPERADMIN_PASSWORD=|' -e 's|^SEED_SUPERADMIN_EMAIL=.*|SEED_SUPERADMIN_EMAIL=|' /etc/oneauth/backend.env
```

### 3.2 systemd services (API and worker are separate)

```bash
sudo tee /etc/systemd/system/oneauth-api.service >/dev/null <<'UNIT'
[Unit]
Description=Correm OneAuth API
After=network.target postgresql.service
Wants=postgresql.service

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
UNIT

sudo sed -e 's|Description=Correm OneAuth API|Description=Correm OneAuth worker (emails, push, maintenance)|' \
         -e 's|ExecStart=/usr/bin/node dist/main.js|ExecStart=/usr/bin/node dist/worker.js|' \
         /etc/systemd/system/oneauth-api.service | sudo tee /etc/systemd/system/oneauth-worker.service >/dev/null

sudo systemctl daemon-reload
sudo systemctl enable --now oneauth-api oneauth-worker
sleep 5
systemctl is-active oneauth-api oneauth-worker
curl -s http://127.0.0.1:4710/health; echo
```

**Check:** two lines `active`, and health shows `"status":"ok"` with database and redis `"up"`.
If not, run `sudo journalctl -u oneauth-api -n 50 --no-pager`. At startup the app lists every missing or invalid env variable by name, never by value.

### 3.3 Admin console build

```bash
sudo -iu oneauth bash -c "cd ~/app/frontend && npm ci && VITE_API_BASE_URL=https://${API_HOST} npm run build"
sudo install -d -m 755 /var/www/oneauth-admin
sudo rsync -a --delete /home/oneauth/app/frontend/dist/ /var/www/oneauth-admin/
```

> The variable must be on the **`npm run build`** command (as above). The API URL and the page's Content-Security-Policy are fixed into the build.

### 3.4 Nginx sites

```bash
sudo install -d -m 755 /var/www/oneauth-applinks      # Android App Links file goes here in Step 5

sudo tee /etc/nginx/sites-available/oneauth >/dev/null <<'NGINX'
# Correm OneAuth - API
server {
    listen 80;
    server_name __API_HOST__;
    client_max_body_size 1m;

    # Android App Links (invite / reset-password emails open the app). Filled in Step 5.
    location = /.well-known/assetlinks.json {
        alias /var/www/oneauth-applinks/assetlinks.json;
        default_type application/json;
    }

    location / {
        proxy_pass http://127.0.0.1:4710;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
    }
}

# Correm OneAuth - admin console (static)
server {
    listen 80;
    server_name __ADMIN_HOST__;
    root /var/www/oneauth-admin;
    index index.html;
    location / { try_files $uri /index.html; }
    location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; }
    add_header Content-Security-Policy "frame-ancestors 'none'" always;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
}
NGINX

sudo sed -i -e "s/__API_HOST__/${API_HOST}/g" -e "s/__ADMIN_HOST__/${ADMIN_HOST}/g" /etc/nginx/sites-available/oneauth
sudo ln -sf /etc/nginx/sites-available/oneauth /etc/nginx/sites-enabled/oneauth
sudo nginx -t && sudo systemctl reload nginx
```

> Only remove the default site (`sudo rm /etc/nginx/sites-enabled/default`) if the VPS hosts **nothing else** (Q3).

### 3.5 HTTPS certificates (Let's Encrypt)

```bash
sudo certbot --nginx -d "$API_HOST" -d "$ADMIN_HOST" --redirect --agree-tos -m <email from Q7> -n
sudo certbot renew --dry-run
```

### 3.6 Verify the deployment

```bash
curl -s https://$API_HOST/health; echo                                  # "status":"ok"
curl -s -o /dev/null -w 'docs: %{http_code}\n' https://$API_HOST/docs     # 404 (Swagger is off in production)
curl -s https://$API_HOST/app/config; echo                              # JSON with minAppVersion / attestation / certificatePinning
curl -s -o /dev/null -w 'admin: %{http_code}\n' https://$ADMIN_HOST/      # 200
curl -s -D - -o /dev/null -X OPTIONS -H "Origin: https://$ADMIN_HOST" -H 'Access-Control-Request-Method: POST' https://$API_HOST/admin/auth/login | grep -i access-control-allow-origin   # shows the admin origin
curl -s -D - -o /dev/null -X OPTIONS -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: POST' https://$API_HOST/admin/auth/login | grep -ic access-control-allow-origin   # 0 (other sites get no CORS access)
sudo journalctl -u oneauth-worker -n 20 --no-pager                       # worker started, no errors
```

**Check:** all values as in the comments. Open `https://<ADMIN_HOST>` in a browser: the **"Sign in to Admin Console"** page shows. **Do not sign in yet.** The superadmin's phone must be registered first (Step 6).

### 3.7 Backups (do it now, takes 2 minutes)

```bash
sudo install -d -m 700 -o postgres -g postgres /var/backups/oneauth
echo "0 2 * * * postgres pg_dump -Fc oneauth > /var/backups/oneauth/oneauth-\$(date +\%F).dump && find /var/backups/oneauth -name '*.dump' -mtime +14 -delete" | sudo tee /etc/cron.d/oneauth-backup >/dev/null
sudo -u postgres pg_dump -Fc oneauth > /dev/null && echo "pg_dump OK"
```

Copy backups off the server too, encrypted. Do a restore test once a month; the commands are in `docs/DEPLOY.md` §9.

---

## 4. Step 4: Expo account and Firebase

### 4.1 Expo account (HUMAN)

1. Create a free account at **https://expo.dev** (or use the owner's account / organization, Q8). Verify the email.
2. On the build computer (Q9), with **Node 24** and **git**:
   ```bash
   git clone <repo URL> correm-oneauth
   cd correm-oneauth/mobile
   npm ci
   npx eas-cli login          # HUMAN types the Expo email + password
   npx eas-cli whoami
   npx eas-cli init           # creates the EAS project; note the "project ID" it prints
   ```
   `eas init` may say it cannot edit `app.config.ts` (a dynamic config). That is expected; the project ID is passed as a variable in §4.3.

### 4.2 Firebase (push notifications; optional but recommended)

Without Firebase the app still works. Sign-in approvals then appear only when the user opens the Approvals tab (no push).

1. **HUMAN:** https://console.firebase.google.com → **Add project** (Google Analytics not needed).
2. **Add app → Android**. Package name **exactly** `com.correm.oneauth.preview`. This is the package of the `preview` APK built in Step 5. Do **not** use `.dev`, because the push token would not match.
3. Download **`google-services.json`**. Keep it outside the repo (e.g. `~/secrets/`).
4. **Project settings → Service accounts → Generate new private key** → downloads a JSON. This is a **secret** for the server.
5. Note the **Project ID** shown in Project settings → General.

Put the service account on the VPS (from the computer that downloaded it):
```bash
scp <service-account>.json <ssh-user>@<vps>:/tmp/fcm.json
# on the VPS:
sudo mv /tmp/fcm.json /etc/oneauth/fcm-service-account.json
sudo chown root:oneauth /etc/oneauth/fcm-service-account.json && sudo chmod 640 /etc/oneauth/fcm-service-account.json
sudo sed -i -e 's|^FCM_PROJECT_ID=.*|FCM_PROJECT_ID=<firebase project id>|' \
            -e 's|^FCM_SERVICE_ACCOUNT_PATH=.*|FCM_SERVICE_ACCOUNT_PATH=/etc/oneauth/fcm-service-account.json|' /etc/oneauth/backend.env
sudo systemctl restart oneauth-api oneauth-worker && sleep 5 && curl -s https://$API_HOST/health; echo
```

### 4.3 EAS environment variables for the `preview` build

The APK is built on Expo's servers. Local `.env` files are **not** used there. Every build value must be an **EAS environment variable** in the **preview** environment.

**Easiest: the web dashboard.** expo.dev → your project → **Environment variables** → **Add variable**, environment **preview**:

| Name | Value | Visibility / type |
|---|---|---|
| `EXPO_PUBLIC_API_BASE_URL` | `https://auth.<domain>` (no trailing slash) | Plain text |
| `EAS_PROJECT_ID` | the project ID from §4.1 | Plain text |
| `APP_LINK_HOST` | `auth.<domain>` (no `https://`) | Plain text |
| `GOOGLE_SERVICES_JSON` | upload `google-services.json` (only if you did §4.2) | **File**, Secret |

Or use the CLI from `mobile/`. Command names differ between EAS CLI versions: run `npx eas-cli env:create --help` first; if it says unknown, use `env:set` with the same flags.

```bash
npx eas-cli env:create --name EXPO_PUBLIC_API_BASE_URL --value https://auth.<domain> --environment preview --visibility plaintext
npx eas-cli env:create --name EAS_PROJECT_ID --value <project id> --environment preview --visibility plaintext
npx eas-cli env:create --name APP_LINK_HOST --value auth.<domain> --environment preview --visibility plaintext
npx eas-cli env:list --environment preview
```

Upload the `google-services.json` **file** in the web dashboard; it is the simplest way.

> The package name, app name and app environment come from `mobile/eas.json` (`preview` → `com.correm.oneauth.preview`, "OneAuth Preview"). Do not set them again.
> Never put secrets in `EXPO_PUBLIC_*` variables: they end up readable inside the APK.

**Check:** `npx eas-cli env:list --environment preview` lists the variables you created.

---

## 5. Step 5: build the APK

### 5.1 Build

```bash
cd correm-oneauth/mobile
npx eas-cli build --platform android --profile preview
```

- First time: *"Generate a new Android Keystore?"* → **Yes** (EAS keeps it).
- The build takes 10–20 minutes. Progress shows in the terminal and on expo.dev.
- At the end you get a **download link / QR code** for the `.apk`.

The build stops on purpose if `EXPO_PUBLIC_API_BASE_URL` is missing or not `https://`. Fix the variable (§4.3) and build again.

### 5.2 Back up the signing key (do not skip)

```bash
npx eas-cli credentials -p android
# -> choose the "preview" profile -> Keystore -> "Download existing keystore"
```

- Store the `.jks` file and its passwords in the owner's password manager. Never put them in git, chat or email. Without this key, future updates cannot be installed over the existing app.
- In the same screen, copy the **SHA-256 fingerprint** of the keystore (`AA:BB:CC:…`). It is needed in §5.3. It is public, not a secret.

### 5.3 Android App Links (so invite / password-reset emails open the app)

Email links look like `https://auth.<domain>/invite#token=…`. Android opens them in the app only if the server proves that the app belongs to the domain. On the VPS:

```bash
sudo tee /var/www/oneauth-applinks/assetlinks.json >/dev/null <<'JSON'
[{
  "relation": ["delegate_permission/common.handle_all_urls"],
  "target": {
    "namespace": "android_app",
    "package_name": "com.correm.oneauth.preview",
    "sha256_cert_fingerprints": ["<SHA-256 fingerprint from 5.2, like AA:BB:CC:...>"]
  }
}]
JSON
sudo chmod 644 /var/www/oneauth-applinks/assetlinks.json
curl -s https://$API_HOST/.well-known/assetlinks.json; echo      # shows the JSON
```

Do this **before** installing the APK on phones: Android checks the file when the app is installed.

### 5.4 Install on the phone (HUMAN)

1. Open the EAS link on the phone (or scan the QR) and download the `.apk`.
2. Android asks to allow **"Install unknown apps"** for the browser → allow, install, then turn it off again.
3. The phone needs a **screen lock** (PIN / pattern / fingerprint). Without one, OneAuth cannot create its hardware key.

---

## 6. Step 6: first sign-in and final checks (owner)

The admin console only accepts **password + approval on a registered phone**, so the order matters.

1. **Phone first:** open OneAuth → **Sign in** with the superadmin email + password → a 6-digit code arrives by **email** → enter it → the phone registers → **save the recovery codes** in the password manager.
   - Email does not arrive? Check the worker log (`sudo journalctl -u oneauth-worker -n 50`) and the spam folder.
2. **Then the browser:** open `https://admin.auth.<domain>` → email + password → the browser shows a **2-digit number** → approve on the phone (push, or the Approvals tab) by typing the same number → the dashboard opens.
3. **Security policies** (admin console):
   - set **Attestation mode = monitor** (default is off). Switch to *enforce* only after real phones show `passed` and Play Integrity is configured; see `docs/LIVE-TEST-TODO.md`.
   - **minimum app version**: the default `0.0.0` lets every build in. Later, raise it to force old APKs to update (never higher than the version installed on phones, e.g. `0.1.0`).
4. **Invite a test user:** Users → Invite. The email link must open the **app** on the phone (App Links, §5.3).
5. Phone first-run checklist:
   - app lock;
   - camera permission (Scan QR);
   - notification permission;
   - battery optimisation → **Unrestricted** for OneAuth;
   - automatic date/time.

**Done.** The full phone test list, in priority order, is in `docs/LIVE-TEST-TODO.md` §0. The phone UAT scripts are `mobile/UAT-PHASE3.md`, `UAT-PHASE4.md` and `UAT-PHASE5.md`.

---

## 7. Everyday commands

### 7.1 On the VPS

| Task | Command |
|---|---|
| Status | `systemctl status oneauth-api oneauth-worker` |
| Live logs | `sudo journalctl -u oneauth-api -f` (worker: `-u oneauth-worker`) |
| Restart after an env change | `sudo systemctl restart oneauth-api oneauth-worker` |
| Health | `curl -s https://$API_HOST/health` |
| **Update to the latest code** | see below |

```bash
sudo -iu oneauth bash -c 'cd ~/app && git pull && cd backend && npm ci && npx prisma generate && npm run build && set -a && . /etc/oneauth/backend.env && set +a && npm run migrate'
sudo systemctl restart oneauth-api oneauth-worker
# admin console (only if frontend/ changed):
sudo -iu oneauth bash -c "cd ~/app/frontend && npm ci && VITE_API_BASE_URL=https://${API_HOST} npm run build"
sudo rsync -a --delete /home/oneauth/app/frontend/dist/ /var/www/oneauth-admin/
```

### 7.2 New APK version

1. Raise `version` in `mobile/app.config.ts` (e.g. `0.1.0` → `0.1.1`).
2. Run `npx eas-cli build --platform android --profile preview` again.
3. Install it over the old one. It keeps the data, because the package and the signing key are the same.

### 7.3 Run the project on a developer PC (local, not production)

Full details: `docs/RUN-LOCALLY.md`. Short version: PostgreSQL 16 on port 5442 and Valkey/Redis on 6389, either with Docker (`docker compose --env-file backend/.env up -d`) or installed natively.

```bash
# Backend API (terminal 1)
cd backend
cp .env.example .env              # fill in KEK / COOKIE_SECRETS / PASSWORD_PEPPER / SEED_* (comments in the file)
npm install
npm run migrate
npm run seed
npm run dev                        # http://localhost:4710  (Swagger: /docs)

# Worker: emails, push (terminal 2)
cd backend && npm run worker:dev

# Admin console (terminal 3)
cd frontend
cp .env.example .env              # VITE_API_BASE_URL=http://localhost:4710
npm install && npm run dev         # http://localhost:5710

# Dev-only "phone" for admin sign-in without a real phone (refuses to run in production)
cd backend
npm run dev:approve -- enroll      # once
npm run dev:approve -- approve     # type the number shown in the browser
```

| Tests | Command |
|---|---|
| Backend unit / e2e | `cd backend && npm test` / `npm run test:e2e` (needs PostgreSQL + Valkey) |
| Admin console unit / browser (real backend) | `cd frontend && npm test` / `npm run test:e2e:admin` |
| Mobile unit | `cd mobile && npm test -- --maxWorkers=2` |
| Whole system with software phones | `docs/RUN-LOCALLY.md` §7 |
| Lint + types | `npm run lint` and `npm run typecheck` in each folder |

---

## 8. Problems

| Symptom | Cause / fix |
|---|---|
| API does not start, log lists variables | A required env value is missing or invalid. The log names it. Fix it in `/etc/oneauth/backend.env` and restart. |
| `PUBLIC_BASE_URL must use https in production` | Use `https://…` in `PUBLIC_BASE_URL` (and `JWT_ISSUER`). |
| Health says database / redis `down` | Check `systemctl status postgresql` / `valkey-server` (or `redis-server`). The passwords in `DATABASE_URL` / `REDIS_URL` must match §2.2. |
| Port 5432 or 6379 already used by another project | Do not touch the other service. Ask the owner. You can run ours on another port: PostgreSQL `port` in `postgresql.conf`, Valkey `port` in its conf. Then change the port in the two URLs. |
| certbot fails | DNS does not point to the VPS yet (§1.2), port 80 is blocked, or Cloudflare proxy (orange cloud) is on. |
| Admin console: "Register the Correm OneAuth app on your phone first" | Normal before Step 6.1. Register the superadmin's phone first. |
| Admin console: 403 `ORIGIN_NOT_ALLOWED` | `CORS_ORIGINS` must be exactly `https://admin.auth.<domain>` (no slash at the end). Restart the API. |
| Admin console signs in, then drops back to sign-in | The cookie needs HTTPS on both hosts and the same site. Open the admin console via `https://admin.auth.<domain>`. |
| No OTP email | Check the worker log. Check SMTP host / port / secure / user / password. Port 465 needs `true`, 587 needs `false`. Check the spam folder and SPF / DKIM. |
| APK build: "EXPO_PUBLIC_API_BASE_URL must be https" | Set the EAS variable in the **preview** environment (§4.3). |
| APK build: "GOOGLE_SERVICES_JSON points to a missing file" | Upload it as a **File** variable, or delete the variable to build without push. |
| App: "Cannot reach the server" | Open `https://auth.<domain>/health` in the phone's browser. Check that the URL in the EAS variable is right. |
| App: "Update OneAuth" | The admin policy `minAppVersion` is higher than the app version. |
| App: "This phone did not pass the security check" | Attestation mode is `enforce`. Use `monitor` until Play Integrity is configured. |
| Invite link opens the browser (404) instead of the app | `assetlinks.json` is missing or has the wrong SHA-256, or `APP_LINK_HOST` was not set before the build. Fix it, rebuild, then reinstall. |
| No push | Firebase package must be `com.correm.oneauth.preview`. Check `FCM_*` on the server, notification permission, and battery set to Unrestricted. |

---

## 9. Security checklist before real users

- [ ] SMTP password changed; new one only in `/etc/oneauth/backend.env`.
- [ ] `SEED_SUPERADMIN_PASSWORD` removed from the env file (§3.1).
- [ ] KEK, PASSWORD_PEPPER, keystore (.jks + passwords) and recovery codes saved in the owner's password manager.
- [ ] `ls -l /etc/oneauth`: every file is `root oneauth` with mode `640`.
- [ ] `https://auth.<domain>/docs` returns 404.
- [ ] `ufw status`: only SSH + Nginx are open.
- [ ] Nightly `pg_dump` runs (`ls /var/backups/oneauth` the next day); off-site copy planned.
- [ ] Attestation mode = **monitor**; certificate pinning stays **off** until it has been tested (`docs/LIVE-TEST-TODO.md` §7).
