# UAT — Phase 5: Backup, recovery and device management on phones

Write PASS / FAIL and a note in the last column of each step.

**What you need**

- **Phone A**: registered for the test account, with 2–3 authenticator accounts added (use test secrets only). Development or preview build, not Expo Go.
- **Phone B**: a second phone with OneAuth freshly installed (or phone A after "Sign out → Erase accounts").
- The backend and the worker (`npm run worker`) are running. Mailpit or the real inbox is open.
- A superadmin account. Until the Phase 6 web admin exists, approve / reject assisted-recovery requests with the admin API (`POST /admin/recovery-requests/:id/approve` with a superadmin access token).
- Both phones have a screen lock and automatic time.

**Rules that apply to every step**

- The backup passphrase never leaves the phone. Neither Correm, the administrator nor the server can open a backup without it.
- The newest **5** backup versions are kept. One backup can be at most **256 KB** (`BACKUP_MAX_BYTES`).
- An assisted-recovery request can be approved only after **24 hours** (`recoveryPolicy.assistedDelayHours`). An undecided request expires after 7 days. The emailed ticket is valid for 48 hours and works once.

## A. Turn on backup (phone A)

| # | Step | Expected | Result |
|---|---|---|---|
| 1 | Settings → **Encrypted backup**. | "Backup is off" with the explanation, **Turn on backup** and **Restore from a backup**. "No backups on the server yet." | |
| 2 | **Turn on backup**. Try to take a screenshot. | The screenshot is blocked or black. A yellow box says **Write this passphrase down … nobody can reset it**. | |
| 3 | Type `password1234` in both fields and tap **Turn on backup**. | Strength **Too short**. Error "at least 14 characters". "Please confirm that you understand." Nothing is uploaded. | |
| 4 | Type a good passphrase (4+ random words), a different one in the second field. | Strength **Good** / **Strong**. "The passphrases do not match." | |
| 5 | Type the same passphrase twice, tick the checkbox, tap **Turn on backup**. | "Protecting your backup with your passphrase… N%". Then **one** fingerprint prompt, then **Backup is on**. Note how long the % took: ____ s. | |
| 6 | Tap **Check backup speed on this phone**. | "Opening a backup takes about X s on this phone." Note X: ____ (target: under 3 s on a mid-range phone). | |
| 7 | Back on Encrypted backup. | **Backup is on**, "Last backup: <time> (version 1)". Versions list: Version 1 (newest), size, "from <phone name>". | |
| 8 | Backend DB: `SELECT version, size_bytes, kdf FROM backups ORDER BY version`. Search the row for one of your TOTP secrets. | Only base64 ciphertext and KDF parameters. No secret, no account name, no passphrase. | |

## B. Auto-backup, offline queue, conflict

| # | Step | Expected | Result |
|---|---|---|---|
| 9 | Add an account. Wait about 5 seconds. | One fingerprint prompt (signed upload). Backup screen shows version 2. | |
| 10 | Add 3 accounts quickly. | **One** upload (one prompt) about 5 s after the last change, not three. | |
| 11 | Lock and unlock the app, open and close accounts. | No upload and no prompt (nothing changed). | |
| 12 | Airplane mode on. Add an account. | Backup screen: "Recent changes are waiting to be backed up." No crash. | |
| 13 | Airplane mode off. | Within about 30 s (or on **Back up now**) the backup uploads; the waiting text goes away. | |
| 14 | When the upload prompt appears, tap **Cancel**. | "Waiting" text stays. **Back up now** asks again and works. | |
| 15 | Turn on backup on phone B with the same account (it continues from the newest version). Then change an account on phone A. | Phone A shows **A newer backup exists** with **Restore and merge the newer backup** and **Keep this phone's accounts as the newest backup**. No automatic retry. | |
| 16 | Tap **Keep this phone's accounts as the newest backup**. | "Backed up from this phone." A new version is the newest. | |
| 17 | Make 6 more changes (one by one, waiting for each upload). | The versions list never shows more than 5 versions; the oldest disappear. | |

## C. Restore on a new phone

| # | Step | Expected | Result |
|---|---|---|---|
| 18 | Phone B (signed in, no accounts): Settings → Encrypted backup → **Restore from a backup**. Type a wrong passphrase. | After the progress: "The backup passphrase is not correct." Nothing changes. | |
| 19 | Type the right passphrase, tap **Unlock backup**. | One fingerprint prompt (signed download). "Backup version N from <date> has K accounts." | |
| 20 | **Add to the accounts on this phone**. | "Added K accounts. You now have K." The codes match phone A at the same moment. | |
| 21 | Restore again (merge). | "Added 0 accounts, K already on this phone." No duplicates. | |
| 22 | Restore an **older** version from the versions list with **Replace the accounts on this phone** → confirm. | The confirm text names how many accounts will be replaced. After restore the account list equals that version. Backup shows "waiting" (this phone differs from the newest version). | |
| 23 | HOTP account: generate 3 codes on phone A, back up, then merge on phone B where the counter is lower. | Phone B's counter moves forward (never backward). | |
| 24 | Leave the restore screen after unlocking but before choosing. Open it again. | It asks for the passphrase again (the unlocked key was forgotten). | |
| 25 | Restore when the server has no backup. | "There is no backup for your account yet." | |
| 26 | Unlock (download) the backup 11 times within an hour on one phone. | From the 11th: "Too many requests. Try again in …" (limit 10 downloads / hour per device, 30 / day per user). | |
| 27 | Settings → Encrypted backup → **Change backup passphrase** → new passphrase. | One prompt, "Passphrase changed". Phone B can open the newest version only with the new passphrase; older versions still open with the old one. | |

## D. Damaged vault on the phone

| # | Step | Expected | Result |
|---|---|---|---|
| 28 | (Developer build) Delete the vault key from SecureStore (or clear the Keystore entry) while backup is on. Reopen the app. | Accounts tab: "… cannot be opened … restore them from your backup" with **Restore from backup**. | |
| 29 | Tap **Restore from backup**. | The screen says the local accounts cannot be opened and offers only **Restore this backup**. After restore the accounts and codes work, and survive closing / reopening the app. | |

## E. Turn off backup

| # | Step | Expected | Result |
|---|---|---|---|
| 30 | **Turn off backup**. | Confirmation: "This deletes all N backup versions from the server. Your accounts stay on this phone." | |
| 31 | Confirm (one prompt). | "Backup is off. Your backups were deleted." Versions list empty. DB: no rows in `backups` for this user. Email "backups deleted" arrives. | |
| 32 | Turn off while offline. | Error message; backup stays on. | |

## F. Devices

| # | Step | Expected | Result |
|---|---|---|---|
| 33 | Settings → Devices. | Phone A has the **This phone** badge. Each device shows platform, key protection (StrongBox / TEE / Secure Enclave), app check, last used. | |
| 34 | **Rename** phone B to an empty name, then a 70-character name. | "Enter a name." / "Use at most 64 characters." Nothing is sent. | |
| 35 | Rename phone B to "Work phone 📱". | One prompt, "Device renamed.", the list shows the new name (also on phone B after refresh). | |
| 36 | **Remove** phone B from phone A (confirm, one prompt). | "The device was removed. It will erase its OneAuth data the next time it connects." | |
| 37 | Open OneAuth on phone B (online). | **This phone was removed** and "OneAuth erased its data on this phone: your authenticator accounts, keys and sign-in." The Accounts list is empty afterwards; the backup settings are gone. | |
| 38 | Phone B offline while removed, then online. | The wipe happens on the first call after it reconnects. | |
| 39 | An administrator revokes phone A (admin API `POST /admin/devices/:id/revoke`). | Same wipe on phone A's next call. The user gets an email. | |

## G. Sign-out choices

| # | Step | Expected | Result |
|---|---|---|---|
| 40 | Settings → **Sign out** → **Sign out and keep accounts**. | Signed out. Local mode (or sign-in) still shows the authenticator accounts. Backup settings are gone (sign in again and turn backup on, or restore). | |
| 41 | Sign in, then **Sign out and erase accounts**. | Signed out; the accounts are gone from this phone. | |

## H. Recovery codes and lost phone

| # | Step | Expected | Result |
|---|---|---|---|
| 42 | Settings → **Recovery codes**. | "N of 10 codes left". | |
| 43 | Use recovery codes until 2 are left (lost-phone flow on phone B). | Settings shows the low-codes warning; Recovery codes screen: "Only 2 recovery codes left". | |
| 44 | **Create new recovery codes** → confirm (one prompt). | The 10 new codes are shown once full screen; the old ones stop working. | |
| 45 | Lost phone with a recovery code: Sign in → "Lost your phone? Use a recovery code". | After OTP, the new phone registers. All old phones are revoked and wipe themselves on their next call. Email "recovery completed". | |
| 46 | Recovery code screen → **I have a recovery ticket from an administrator** → type `ABCDE-12345`. | "That does not look like a recovery ticket." | |

## I. Assisted recovery (no phone, no codes)

| # | Step | Expected | Result |
|---|---|---|---|
| 47 | Sign in → recovery → **Ask an administrator**. Submit empty, then with an unknown email. | "Enter your email." Then the same "Request sent / If an account exists…" page for any email (no hint whether the account exists). | |
| 48 | Submit with the real test email and a reason with line breaks. | Same page. The user gets an email with a **cancel link**; every superadmin gets an alert. The reason arrives as one line. | |
| 49 | On phone A (still signed in): Settings → **Recovery requests**. | The request shows "Waiting for an administrator" and "Cannot be approved before <time>". | |
| 50 | Superadmin approves before 24 h. | Refused: "the waiting period has not passed" (409 `RECOVERY_DELAY_NOT_ELAPSED`). | |
| 51 | Tap **Cancel this request** on phone A (one prompt). | "The recovery request was cancelled." The approval is no longer possible. | |
| 52 | New request; open the **cancel link** in the email in a browser. | A plain page asks to confirm; after **Cancel the request** it shows the request is cancelled. Opening the link again says it is no longer open. | |
| 53 | New request; after 24 h (or with the DB time moved in a dev setup) the superadmin approves. | The user gets a one-time **recovery ticket** by email. | |
| 54 | Recovery screen → ticket mode → email, password, ticket. | OTP email → register the new phone. All old phones are revoked. Using the same ticket again fails. | |
| 55 | Superadmin rejects a request. | The user gets a "request rejected" email. The request shows "Rejected". | |

## J. Android / iOS backup settings

| # | Step | Expected | Result |
|---|---|---|---|
| 56 | Android: `adb shell bmgr backupnow com.correm.oneauth.dev` (or Settings → Google backup → Back up now), then reinstall from Play backup. | OneAuth data is **not** restored by Android (`allowBackup=false`); only the OneAuth encrypted backup can restore accounts. | |
| 57 | iPhone: restore the phone from an iCloud / Finder backup. | Keychain items (vault key, device key) are not restored to another phone; accounts come back only through the OneAuth encrypted backup. | |
