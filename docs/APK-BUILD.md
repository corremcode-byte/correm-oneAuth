# Android APK banana (EAS Build) — step by step

Ye guide sirf **Android** ke liye hai. APK Expo ke cloud (EAS Build) par banta hai. Is Windows machine par Android SDK / Gradle chalane ki zaroorat nahi hai.

**Profiles** (`mobile/eas.json`):

| Profile | Kya banta hai | Kab use karein |
|---|---|---|
| `development` | Debug **APK** + dev client (Metro se JS) | Developer testing. LAN `http://` backend chalta hai |
| `preview` | Release **APK** (`com.correm.oneauth.preview`) | Phone par install karke UAT / demo. Backend **https** hona chahiye |
| `production` | Release **AAB** (`com.correm.oneauth`) | Play Store upload |

> Koi secret `eas.json` mein nahi hai. Saare `EXPO_PUBLIC_*` values app ke andar public hote hain, isliye unmein bhi koi secret mat daalo.

---

## 1. Expo account aur login (ek baar)

1. https://expo.dev par free account banao, aur email verify karo.
2. Terminal mein `mobile/` folder se login karo:
   ```powershell
   cd mobile
   npx eas-cli login          # Expo email + password
   npx eas-cli whoami         # login check
   ```
3. Project ko EAS se jodo (sirf pehli baar). Isse `EAS_PROJECT_ID` milta hai:
   ```powershell
   npx eas-cli init
   ```
   Jo project id mile, use `mobile/.env` mein `EAS_PROJECT_ID=` ke saamne daal do. Ye secret nahi hai.

## 2. Backend ka public URL decide karo

APK ke andar API URL **build ke time** bake hota hai (`EXPO_PUBLIC_API_BASE_URL`). Android **release** build (preview / production) **cleartext HTTP block karta hai**. Isliye preview / production APK ke liye URL `https://...` hi hona chahiye.

`app.config.ts` EAS par build fail kar deta hai agar URL missing ho ya `http://` ho. Error message saaf batata hai ki kya karna hai.

| Option | Kaise | Fayde | Nuksaan | Notes |
|---|---|---|---|---|
| **(a) Sirf WiFi / LAN IP** (`http://192.168.x.x:4710`) | Phone aur PC same WiFi par | Setup zero | Release APK mein **nahi chalega** (cleartext block). Bahar se kaam nahi karta | Sirf `development` profile (debug APK + `npx expo start --dev-client`) ke saath. Backend `.env` mein `CORS_ORIGINS` ki zaroorat nahi (app browser nahi hai) |
| **(b) Cloudflare Tunnel** (`https://xyz.trycloudflare.com` ya apna domain) | PC par `cloudflared` chalao, wo local 4710 ko HTTPS par expose karta hai | Free, HTTPS turant, VPS nahi chahiye, demo ke liye best | Quick tunnel ka URL har baar badalta hai, to har baar naya APK build karna padega. PC on rehna chahiye | Stable URL ke liye named tunnel + apna domain lo (`docs/DEPLOY.md` §9). `TRUST_PROXY_HOPS=1` set karo |
| **(c) VPS** (`https://auth.<domain>`) | Ubuntu VPS + Nginx + Let's Encrypt (`docs/DEPLOY.md`) | Asli production setup, stable URL, 24×7 | Paisa + maintenance | Production ke liye yahi option |

**Faisla:** kisi bhi release APK mein cleartext allow **nahi** kiya gaya (na hi "preview mein dev-only cleartext"). LAN testing ke liye do raaste hain:
- `development` profile (debug build mein cleartext allowed hai);
- ya Cloudflare quick tunnel, jo 2 minute mein HTTPS deta hai.

Isse koi insecure APK galti se kisi ke haath nahi lagta.

Cloudflare quick tunnel (demo ke liye, Windows):
```powershell
winget install --id Cloudflare.cloudflared      # ek baar (user install)
cloudflared tunnel --url http://localhost:4710  # output mein https://<random>.trycloudflare.com milega
```
Backend `.env` mein `TRUST_PROXY_HOPS=1` rakho, taaki client IP sahi aaye. Tunnel band karte hi URL khatam ho jaata hai.

## 3. EAS environment variables set karo

Ye values EAS ke server par rakho, file mein nahi. EAS cloud build local `.env` files use nahi karta. Ek baar har profile ke liye karo.

Sabse aasaan tareeka web dashboard hai: expo.dev → project → **Environment variables**. Agar CLI version mein `env:create` na mile to `npx eas-cli env:create --help` chalao, aur `env:set` same flags ke saath try karo. File variables (`google-services.json`) dashboard se upload karna sabse aasaan hai.

```powershell
npx eas-cli env:create --name EAS_PROJECT_ID --value <project id> --environment preview --visibility plaintext
```

Phir:

```powershell
cd mobile
# API URL (preview build ke liye). https zaroori hai.
npx eas-cli env:create --name EXPO_PUBLIC_API_BASE_URL --value https://auth.example.com --environment preview --visibility plaintext
# Optional: Play Integrity (Play Console > App integrity > linked Cloud project NUMBER)
npx eas-cli env:create --name EXPO_PUBLIC_PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER --value 123456789012 --environment preview --visibility plaintext
```

Package name `eas.json` profile se aata hai (`APP_ANDROID_PACKAGE`). Default `com.correm.oneauth.dev` hai, aur `preview` profile `com.correm.oneauth.preview` use karta hai.

Certificate pinning default **off** hai (`EXPO_PUBLIC_CERT_PINNING=off`). Asli domain aur uske 2 SPKI pins milne ke baad hi on karo (`mobile/.env.example` mein command hai).

## 4. (Optional) Firebase: push notifications (FCM)

Firebase ke bina bhi app chalta hai. Sign-in approvals tab "pull" se aate hain: Approvals tab kholo ya refresh karo. Agar `GOOGLE_SERVICES_JSON` set hai lekin file nahi mili, to build **clear error** ke saath fail hota hai. Agar set hi nahi hai, to app push ke bina banta hai.

Push chahiye to ye steps:

1. https://console.firebase.google.com par project banao.
2. **Add app → Android**. Package name **exactly** profile wala do (preview: `com.correm.oneauth.preview`).
3. `google-services.json` download karo. Ye file **git mein mat daalo**; `.gitignore` ise pehle se ignore karta hai.
4. EAS file variable banao:
   ```powershell
   npx eas-cli env:create --name GOOGLE_SERVICES_JSON --type file --value C:\path\to\google-services.json --environment preview --visibility secret
   ```
5. Backend ke liye service account JSON chahiye: **Project settings → Service accounts → Generate new private key**.
   - Ye file sirf server par rakho, permission 600 ke saath.
   - Backend `.env` mein `FCM_PROJECT_ID=<firebase project id>` aur `FCM_SERVICE_ACCOUNT_PATH=/etc/oneauth/fcm-service-account.json` likho. Dono saath set karo ya dono khaali chhodo (`backend/.env.example` dekho).
   - Ye ek **secret** hai; chat, email ya git mein kabhi mat bhejo.

## 5. APK build karo

```powershell
cd mobile
npx eas-cli build --platform android --profile preview
```

- Pehli baar EAS poochega: *"Generate a new Android Keystore?"*. Jawab **Yes** do. Signing key EAS-managed hogi.
- Build 10–20 minute leta hai. Terminal aur https://expo.dev par progress dikhta hai.
- Build khatam hone par ek **download link aur QR code** milta hai.

## 6. Signing key ka backup (zaroori)

Play Store par ek baar upload hone ke baad signing key kabhi badal nahi sakti. Iska backup turant lo:

```powershell
npx eas-cli credentials -p android
# -> preview / production profile chuno -> "Keystore: Manage everything needed to build your project"
# -> "Download existing keystore"  (.jks file + passwords dikhengi)
```

`.jks` file aur passwords ko password manager ya encrypted storage mein rakho. Git, chat ya email mein kabhi mat daalo.

## 7. Phone par install karo

1. Phone ke browser mein EAS ka link kholo (ya QR scan karo) aur `.apk` download karo.
2. Install karte waqt Android poochega: **"Install unknown apps"**. Browser (Chrome) ke liye **Allow from this source** on karo.
3. Install ho jaaye to ye setting wapas off kar sakte ho.
4. Purana preview APK pehle se installed hai to naya uske upar update ho jaata hai (same package + same key).

## 8. Pehli baar chalane ka checklist (phone)

- [ ] **Screen lock set ho** (PIN / pattern / fingerprint). Iske bina OneAuth device key nahi banata (app lock aur hardware key ko screen lock chahiye).
- [ ] App kholo → **Welcome**. Sign in ya "Use without an account" chuno.
- [ ] **App lock** (Settings → App lock): fingerprint ya PIN se unlock check karo.
- [ ] **Camera permission**: Add account → Scan QR. Pehli baar "Allow" do. Deny kiya to app Settings kholne ka button dikhata hai.
- [ ] **Notification permission** (Android 13+): device register karte waqt "Allow" do, warna approvals sirf pull se aayenge.
- [ ] **Battery optimization se exclude karo**, taaki approval push late na aaye. Settings → Apps → OneAuth Preview → Battery → **Unrestricted**. Kuch phones mein alag naam hota hai: Xiaomi "No restrictions", Samsung "Unrestricted" / "Never sleeping apps".
- [ ] Date & time **Automatic** ho. Codes time par depend karte hain; app clock galat hone par warning dikhata hai.
- [ ] Ek test account add karke code check karo. Recovery codes **save** karo.

## 9. Common problems

| Problem | Wajah / Fix |
|---|---|
| Build fail: "EXPO_PUBLIC_API_BASE_URL must be https" | Preview / production ke liye https URL do (step 2/3) |
| Build fail: "GOOGLE_SERVICES_JSON points to a missing file" | EAS file variable sahi set karo, ya push nahi chahiye to variable hata do |
| App: "App configuration error" | URL galat format mein hai. Env var theek karke dubara build karo |
| App: network errors, backend chal raha hai | URL phone se khulta hai? `https://.../health` phone browser mein kholo. Tunnel band to nahi? |
| App: "Update OneAuth" | Backend policy `minAppVersion` app version se bada hai (Admin → Policies) |
| Push nahi aata | Firebase package name match, backend `FCM_SERVICE_ACCOUNT_PATH`, notification permission, battery optimization |
| "This phone did not pass the security check" | Policy `attestationMode=enforce` hai aur Play Integrity configured nahi / phone rooted hai. Testing ke liye `monitor` rakho |
