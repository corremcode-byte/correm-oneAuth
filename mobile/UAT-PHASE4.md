# UAT — Phase 4: Push approval (number matching) on two phones

Write PASS / FAIL and a note in the last column of each step.

**What you need**

- **Phone A**: the phone that is already registered for the test account. Use a development or preview build (not Expo Go). For FCM the build needs `GOOGLE_SERVICES_JSON` (see the mobile README).
- **Phone B**: a second phone with OneAuth freshly installed. It is not signed in yet.
- The backend and the worker (`npm run worker`) are running, with `FCM_PROJECT_ID` and `FCM_SERVICE_ACCOUNT_PATH` set in `backend/.env`.
- Mailpit (or the real inbox) is open, and a superadmin account exists to receive alerts.
- Both phones have a screen lock and automatic time.
- Use test accounts only.

**Rules that apply to every step**

- Each request expires after **2 minutes**.
- You get **3 tries** to type the right number.
- An account can have at most **3 open requests**.
- **3 denials** within 15 minutes lock the account for 15 minutes.
- **"This wasn't me"** locks the account for 30 minutes and emails every superadmin.

## A. Notifications on phone A

| # | Step | Expected | Result |
|---|---|---|---|
| 1 | Register phone A (sign in → OTP → **Register this phone**). | Android 13+ shows the notification permission prompt. Tap Allow, then confirm with fingerprint / PIN once to register. | |
| 2 | Open Android Settings → Apps → OneAuth → Notifications. | A channel **"Sign-in approvals"** exists, set to Urgent / pop-up. | |
| 3 | Close and reopen OneAuth. | No extra fingerprint prompt for push: the token did not change, so nothing is sent. | |
| 4 | Backend DB: `SELECT push_provider, length(push_token) FROM devices WHERE id = '<phone A id>'`. | Shows `fcm` and a length of about 140–200. | |

## B. New phone approved from phone A (happy path)

| # | Step | Expected | Result |
|---|---|---|---|
| 5 | On phone B, sign in with the same account. | Phone B shows **"Waiting for approval on your other phone"** with a big 2-digit number and **Expires in 2:00** counting down. No OTP email is sent. | |
| 6 | Phone A, app in the foreground. | Within a few seconds a banner appears: **OneAuth — Approve sign-in request**. It shows no number, email or IP. | |
| 7 | Tap the banner. | No fingerprint prompt yet. The request screen opens and shows **Add a new phone to your account?**, *OneAuth app on a new phone*, *OneAuth app on Android (model)*, the location, the time and the countdown. | |
| 8 | Type the number shown on phone B, tap **Approve**, confirm with fingerprint. | **Exactly one** fingerprint prompt, then **Approved**. | |
| 9 | Phone B. | Within about 3 s it moves to **Register this phone**. Register it with fingerprint; phone B reaches the Accounts tab. | |
| 10 | Phone A → Settings → Devices. | Both phones are listed. | |

## C. Number matching and the other answers

Start each row with a fresh sign-in on phone B: sign out on phone B, or remove phone B from phone A → Devices first.

| # | Step | Expected | Result |
|---|---|---|---|
| 11 | On phone A, type a **wrong** number and tap Approve. | "That number does not match the sign-in screen. 2 attempts left." The input is cleared. | |
| 12 | Type two more wrong numbers. | After the third: **Request blocked**. Phone B shows **Request blocked** within about 3 s. | |
| 13 | New request. On phone A, tap **Deny** and confirm with fingerprint. | Phone A shows **Denied**. Phone B shows **Request denied**. | |
| 14 | New request. On phone A, tap **This wasn't me**, then **Yes, this wasn't me**. | Phone A shows **Reported**. Phone B shows **Request denied**. Signing in again on phone B fails: the account is locked. The superadmin inbox gets a "This wasn't me" alert. The user gets a lock email. | |
| 15 | Wait out the lock (or have an admin unlock the account). Then deny 3 requests in a row. | After the third denial the account is locked and the user gets a lock email. | |
| 16 | New request. Tap Approve twice very fast, or double-tap Deny. | Only one answer is sent. The screen shows one final result. | |
| 17 | New request. Answer it on phone A. Then open the same notification again from the notification shade. | **No longer waiting** (or Already answered). Nothing else happens. | |
| 18 | New request. Phone B taps **Cancel**. | Phone B returns to Sign in. Opening the request on phone A shows **No longer waiting**. | |
| 19 | New request. Phone B taps **Use a recovery code**. | The recovery screen opens and the request is cancelled. The Phase 2 recovery flow still works (it signs phone A out). | |

## D. Expiry, killed app, battery saver, airplane mode

| # | Step | Expected | Result |
|---|---|---|---|
| 20 | New request. Leave phone A alone for **2 minutes**. | Phone B shows **Request expired** → **Sign in again**. If the request screen is open on phone A, it shows **Request expired** with no buttons. | |
| 21 | **App killed**: swipe OneAuth away on phone A. Then sign in on phone B. | The notification still arrives. Tapping it opens OneAuth (after the app lock) straight on the request. | |
| 22 | **Phone A locked** (screen off) when the request arrives. | The notification shows on the lock screen without details ("OneAuth — Approve sign-in request"). Tapping it asks to unlock, then opens the request. | |
| 23 | **Battery saver / Doze**: turn on battery saver on phone A, lock it, wait 5 min, then sign in on phone B. | The notification still arrives within seconds (high-priority FCM). Note the delay: ____ s. | |
| 24 | **Airplane mode** on phone A, then sign in on phone B. | Nothing arrives. Phone B counts down. | |
| 25 | Turn airplane mode off within the 2 minutes. | The notification arrives (FCM keeps it for the remaining time) and approving works. | |
| 26 | Turn airplane mode off after more than 2 minutes. | Either no notification, or opening it shows **No longer waiting** / **Request expired**. | |
| 27 | Phone A online but the **backend stopped** while answering. | "Cannot reach the server…" banner. The buttons work again, and answering succeeds after the backend is back (within the 2 minutes). | |
| 28 | **Phone B offline** while waiting. | "… Still trying…" banner. When phone B is back online it continues by itself. | |

## E. Pull fallback and limits

| # | Step | Expected | Result |
|---|---|---|---|
| 29 | Settings → Apps → OneAuth → turn **notifications off** on phone A. Sign in on phone B. Open the **Approvals** tab on phone A and pull to refresh. | The request is listed **without** any fingerprint prompt. Approving asks for the fingerprint once and works. | |
| 30 | Start 4 sign-ins on phone B within 2 minutes (Cancel is not pressed, so each stays open). | The 4th shows "Too many attempts. Try again later." (server 429 `TOO_MANY_PENDING_CHALLENGES`). | |
| 31 | Phone A: remove phone A's own push permission in Settings, then reopen the app. | No crash. Approvals still work by pull (step 29). | |
| 32 | Biometric prompt on Approve → tap **Cancel**. | "Confirmation cancelled." message. Nothing is sent and the request stays open. | |
| 33 | Enrol a **new fingerprint** on phone A, then approve. | The key is invalidated: OneAuth signs out and asks to sign in again (recovery path). | |

## F. iOS (when a Mac / EAS build and an APNs key exist)

| # | Step | Expected | Result |
|---|---|---|---|
| 34 | Repeat 1, 5–9 and 21–23 with an iPhone as phone A. | The alert shows as **Time Sensitive** and breaks through Focus. | |
