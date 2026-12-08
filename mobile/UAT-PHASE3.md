# UAT — Phase 3: Authenticator (TOTP / HOTP) on a phone

One line per step. Write PASS / FAIL and a note in the last column.
Use a development or preview build (not Expo Go) on a real Android phone or iPhone.
Phone time: automatic, unless a step says otherwise. Use test accounts only.

**Before you start:** the phone has a screen lock (PIN / fingerprint / face). OneAuth is installed fresh. A laptop shows the website's 2-step verification setup page.

| # | Step | Expected | Result |
|---|---|---|---|
| 1 | Open OneAuth → "Use without an account" (local mode) → unlock with fingerprint / PIN | Accounts tab: "No accounts yet" + **Add account** | |
| 2 | Settings → Codes → **Check the code generator** | "Code generator OK: 22/22 official test vectors passed." | |
| 3 | Accounts → Add → **Scan QR code** for the first time | Camera permission prompt with the OneAuth text; deny it once | |
| 4 | Scan again after denying | Explanation + **Allow camera**; after a permanent deny: **Open Settings** opens the app settings | |
| 5 | Allow the camera; point at a **random QR** (e.g. a shop URL) | Red message "This QR code is not a 2-step verification code."; camera keeps scanning | |
| 6 | Tap **Flashlight** on and off | Torch turns on / off | |
| 7 | **Google**: myaccount.google.com → Security → 2-Step Verification → Authenticator app → scan the QR | "Check the account" shows Google + your email, suggested blue icon | |
| 8 | Change the icon, tap **Save account** | Back on the list; the Google row shows a 6-digit code "123 456" and a ring counting down | |
| 9 | Type the code into Google's "Enter code" box | Google accepts it | |
| 10 | **GitHub**: Settings → Password and authentication → Authenticator app → scan → save → enter the code on GitHub | GitHub accepts it | |
| 11 | **AWS**: IAM → your user → Security credentials → Assign MFA → Authenticator app → scan → enter **two consecutive codes** | AWS accepts both codes | |
| 12 | Scan the **same** GitHub QR again | "Check the account" shows a duplicate warning "You already have GitHub (…)"; tap Cancel | |
| 13 | Add → **Enter setup key**: leave everything empty → Continue | Errors under "Account name" and "Setup key"; nothing saved | |
| 14 | Enter setup key `abc 189` → Continue | Error: only letters A-Z and digits 2-7 | |
| 15 | Enter a valid key from a website's "can't scan?" link, with spaces, lowercase | Accepted; code works on that website | |
| 16 | Watch a code for a full period (30 s) | The code changes exactly when the ring restarts; the code and the ring turn red in the last 5 seconds | |
| 17 | Settings → Codes → **Show the next code** on | Each time-based row shows "Next: … …"; the next code becomes the current one at rollover | |
| 18 | Tap a code | Short vibration; toast "Code copied. The clipboard is cleared in 30 seconds." | |
| 19 | Paste into a notes app right away | Exactly the 6 digits (no space, no secret) | |
| 20 | Wait 35 s, paste again | Clipboard is empty (iOS / Android 13+ may show their own "pasted from" notice) | |
| 21 | Copy a code, then copy some other text yourself, wait 35 s | Your own text is still on the clipboard (OneAuth clears only its own value) | |
| 22 | Try a **screenshot** / screen recording on the Accounts list | Blocked (black image / "can't take screenshot"); the app switcher preview is hidden | |
| 23 | Search "git" | Only GitHub is shown; search "zzz" → "No matching accounts" | |
| 24 | **Reorder** → move GitHub to the top with the arrows; drag another row by its ≡ handle | Order changes and stays; tap Done | |
| 25 | **Kill the app** (swipe away) and reopen, unlock | Same accounts, same order, codes still valid on the websites | |
| 26 | Row ⋯ → Edit → rename issuer, change icon → Save | List shows the new name / icon | |
| 27 | Edit → **Remove account** → confirm | Fingerprint / PIN prompt; cancel it → "The account was not removed." | |
| 28 | Remove again and confirm the prompt | Back on the list; banner "… was removed." with **Undo** | |
| 29 | Tap **Undo** within 5 s | Account comes back in its old position; code still works on the website | |
| 30 | Remove again and wait 6 s | Banner disappears; the account is gone; kill + reopen → still gone | |
| 31 | HOTP (counter-based) account via **Enter setup key** → Advanced → Counter-based, counter 0 | Row shows "••• •••" and **Get code** | |
| 32 | Tap **Get code**, then double-tap **Next code** quickly | Each tap gives a new code; a double tap advances the counter only once; codes are accepted by an HOTP test site (e.g. a test server using the same key) | |
| 33 | Kill + reopen | HOTP row shows "••• •••" again; the next code continues from the saved counter (never repeats) | |
| 34 | **Airplane mode** on, reopen the app | Offline banner; codes still shown and still accepted later; no clock warning | |
| 35 | Airplane off; **wrong clock**: turn off automatic time, set the clock 5 minutes behind, reopen (signed-in build or reachable backend) | Yellow banner "Check your phone's time settings: its clock is 5 minutes behind…"; Google rejects the code | |
| 36 | Turn automatic time back on, reopen | Banner gone; codes accepted again | |
| 37 | **App lock**: Settings → lock after 30 s; send the app to the background for 40 s | Lock screen; no codes visible behind it; codes appear only after unlocking | |
| 38 | While on the "Check the account" screen, lock the phone for longer than the timeout, come back | Lock screen first; after unlocking the half-added account is gone ("Nothing to add") — add it again | |
| 39 | Sign in (signed-in mode), then check the Accounts tab | The same local accounts are there (the vault works in both modes) | |
| 40 | Sign out (Settings) | Text says codes stay on this phone; after sign-out the accounts are still there in local mode | |
| 41 | **Uninstall and reinstall** the app, open it | No old accounts (fresh vault); no error message | |
| 42 | Large font: phone font size to maximum | Codes, names and buttons remain readable and tappable | |
| 43 | Screen reader (TalkBack / VoiceOver) on the list | Each row reads issuer, account and "Code … Tap to copy"; reorder mode offers "Move up / Move down" actions | |
| 44 | 100 accounts (add with a script / many test keys): scroll the list | Smooth scrolling; codes tick every second; battery/CPU not noticeably high | |

**Report:** device model, OS version, build profile, and the step number for every FAIL with a screen recording if possible (screenshots are blocked on the codes screen by design — use another phone's camera).
