# Correm OneAuth — Technical Research Document

| Item | Detail |
|---|---|
| Document | `Correm_OneAuth_Technical_Research.md` |
| Version | **2.0** (scope changed to a mobile authenticator app) |
| Prepared | 7 December 2026 (v1.0: 4 December 2026) |
| Scope | Research, architecture proposal, roadmap |
| Out of scope | Code, UI designs, package installation, changes to existing projects, integration with Correm apps (kept as a future extension) |

### What changed from v1.0

| Topic | v1.0 | v2.0 (this document) |
|---|---|---|
| Product | Web-based central IdP with SSO for Correm apps | **Authenticator app for Android and iOS** (Microsoft Authenticator style) + small backend + small web admin for superadmin |
| Integration with HRMS, CRM, etc. | Core requirement | **Not now.** Design keeps a clear path open (Section 10) |
| OIDC/SSO engine | Phase 3 | Future phase |
| New topics | – | Mobile framework, secure hardware keys, push approval, app attestation, encrypted backup, app store release, OWASP MASVS |

### How to read this document

Every important statement carries one of these labels:

| Label | Meaning |
|---|---|
| **[V]** Verified | Checked against official docs or standards during this research (Dec 2026). Source given as `[R#]` and listed in Section 15. |
| **[R]** Recommendation | Architecture or design decision proposed for Correm OneAuth. It is reasoned, but it is a choice, not a fact. |
| **[U]** Unverified | General industry knowledge that was **not** re-checked against current docs. Confirm before you depend on it. |

> Hinglish note: Jahan concept thoda tricky hai, wahan ek line "Simple bhasha mein" di gayi hai.

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Existing Authentication Products Analysis](#2-existing-authentication-products-analysis)
3. [Authentication Concepts](#3-authentication-concepts)
4. [Proposed Correm OneAuth Workflow](#4-proposed-correm-oneauth-workflow)
5. [Features and Modules](#5-features-and-modules)
6. [Recommended Tech Stack](#6-recommended-tech-stack)
7. [System Architecture](#7-system-architecture)
8. [Database Design](#8-database-design)
9. [Security Architecture](#9-security-architecture)
10. [Application Integration (Future Extension)](#10-application-integration-future-extension)
11. [Deployment Architecture](#11-deployment-architecture)
12. [Development Roadmap](#12-development-roadmap)
13. [Risks and Challenges](#13-risks-and-challenges)
14. [Final Recommendations](#14-final-recommendations)
15. [References](#15-references)

---

## 1. Project Overview

### 1.1 What Correm OneAuth is (v2)

**Correm OneAuth** is a **mobile authenticator app for Android and iOS**, similar to Microsoft Authenticator, with three parts:

| Part | Who uses it | What it does |
|---|---|---|
| **OneAuth Mobile App** (Android + iOS, one codebase) | Every user | Generates TOTP/HOTP codes for any account (Google, GitHub, AWS, …), approves sign-in requests by push, locks with biometrics, backs up and restores accounts |
| **OneAuth Backend** (API) | The app and the web admin | User accounts, device registry, push approval service, encrypted backup storage, audit logs, policies |
| **OneAuth Web Admin** (small) | Superadmin only | Manage users and devices, view audit logs, set security policies. Exact superadmin features to be finalised later |

> Simple bhasha mein: Phone pe ek app (Android + iOS dono) jo OTP codes dikhaye aur "Approve / Deny" kare. Peeche ek server jo account, phone aur backup sambhale. Aur superadmin ke liye ek chhota website panel.

### 1.2 What is deliberately **not** in this scope

- No integration with Correm HRMS, CRM, Desk, FMS, Kanban **now**.
- No SSO/OIDC provider in the current build.
- **But** the design reserves the parts needed later (stable user IDs, signing-key service, issuer domain, generic approval API, `application_id` fields). See Section 10.

### 1.3 What the app can be used for on day one **[R]**

Even without Correm app integration, the app is useful immediately:

1. **As a standard authenticator** for any service that supports "authenticator app" 2-step verification (TOTP is an open standard: RFC 6238 [R4]).
2. **To secure the OneAuth web admin**: superadmin login = password + push approval on the phone.
3. **To approve sign-in on a new phone** from an already registered phone.
4. **Later**: approve sign-ins to Correm apps (Section 10).

### 1.4 Core design principles **[R]**

| Principle | What it means |
|---|---|
| One codebase, two platforms | One cross-platform mobile codebase (Section 6) with small native modules only where secure hardware needs them |
| Secrets stay on the phone | TOTP secrets live in platform secure storage; server only gets **end-to-end encrypted** backups |
| Hardware-bound trust | Every device has a private key in Secure Enclave / Android Keystore; approvals are signed with it |
| Standards first | TOTP/HOTP RFCs, `otpauth://` URIs, JWT, OAuth 2.0 patterns; OIDC when apps connect later |
| Modular monolith backend | One Node.js backend + worker. No microservices |
| Secure by default | OWASP MASVS for the app [R66], OWASP ASVS 5.0 for the backend and admin [R42], NIST SP 800-63B-4 for authenticator rules [R41] |
| Leave the door open | Future integration must not require redesign or data migration |

---

## 2. Existing Authentication Products Analysis

### 2.1 Authenticator App vs Identity Provider (IdP)

These are **two different product categories**. Mixing them up is the most common mistake in early auth planning.

| Aspect | Authenticator App | Identity Provider (IdP) |
|---|---|---|
| Examples | Google Authenticator, Microsoft Authenticator | Auth0, Okta, Microsoft Entra ID, Keycloak, Firebase Auth* |
| Runs on | User's phone | Server / cloud |
| Main job | Proves "I have this device" (second factor) | Verifies identity, manages users, issues tokens, runs SSO |
| Stores users? | No. Stores only secrets/keys for accounts | Yes. Central user directory |
| Issues tokens to apps? | No | Yes (ID token, access token, SAML assertion) |
| Knows your password? | No | Yes (stores a password **hash**) |
| Can work alone for login? | No. It supports a login system | Yes. It *is* the login system |
| Relation | Used **by** an IdP as one MFA method | Uses authenticator apps as one factor |

> Simple bhasha mein: Authenticator app sirf ek "OTP machine + approve button" hai jo phone mein chalti hai. IdP poora "login system" hai. **Correm OneAuth v2 dono ka mix hai:** phone pe ek authenticator app (Microsoft Authenticator jaisa), aur peeche ek chhota backend jo account, device, push approval aur backup sambhalta hai. Baad mein yahi backend Correm apps ke liye IdP ban sakta hai.

\* Firebase Authentication is an authentication backend + SDK for apps in a Firebase project. It is not a general OIDC provider for unrelated apps (see 2.5).

### 2.2 Google Authenticator

| Question | Answer |
|---|---|
| What is it? | Mobile authenticator app that generates one-time verification codes for sites that support "authenticator app" 2-step verification **[V]** [R1]. |
| Problem solved | Password alone is weak. Adds a second factor ("something you have") without SMS. |
| How it works | Website shares a secret key (usually via QR code in `otpauth://` URI format [R3]). App and server both compute the same code from secret + current time (TOTP, RFC 6238 [R4]) or a counter (HOTP, RFC 4226 [R5]). Codes can be generated without internet or mobile service **[V]** [R1]. |
| Auth methods | TOTP and HOTP codes. **[U]** No push approval and no passkeys in this app (Google uses its own prompts/passkeys separately). |
| User management | None. It only stores per-account secrets on the device. |
| Multiple applications | Stores many accounts (one secret per site). Each site is independent. |
| Sessions/tokens | None. It does not issue tokens. |
| Security features | Optional cloud backup/sync of codes to the user's Google Account, added April 2023 **[V]** [R2]. Without a Google Account, codes can be moved manually to a new device via export QR **[V]** [R1]. In 2023, researchers reported that synced codes were not end-to-end encrypted (reported by third parties; current status **[U]**). |
| Major features | Offline code generation, QR setup, account transfer, optional sync. |
| Use in OneAuth | Copy the core: QR scan of `otpauth://` URIs, offline TOTP/HOTP codes, multiple accounts, transfer to new phone. Improve on it: cloud backup must be **end-to-end encrypted** (Section 9). |

### 2.3 Microsoft Authenticator

| Question | Answer |
|---|---|
| What is it? | Microsoft's mobile authenticator app. Works with Microsoft Entra ID and also generates standard TOTP codes for any site **[V]** [R7]. |
| Problem solved | Second factor and passwordless sign-in for Microsoft accounts and Entra tenants. |
| How it works | (a) TOTP codes like Google Authenticator. (b) **Push notification**: Entra sends a sign-in request to the phone. User sees a number on the login screen and types it in the app ("number matching"). Number matching is enabled for all Authenticator push notifications **[V]** [R8]. (c) **Passkeys in Authenticator** for phishing-resistant sign-in with biometric or device PIN **[V]** [R7]. |
| Auth methods | TOTP, push approval (number matching), passwordless phone sign-in, passkeys **[V]** [R9]. |
| User management | None of its own. Users are managed in Entra ID / Microsoft account. |
| Multiple applications | Multiple accounts (work, personal, third-party TOTP). |
| Sessions/tokens | Does not issue app tokens. Entra ID issues tokens after the app proves the factor. |
| Security features | Number matching (against "MFA fatigue" push spam) **[V]** [R8]. Passkeys in Authenticator are listed by Microsoft as phishing-resistant **[V]** [R9]. |
| Important change | Password storage and **autofill** in Authenticator were discontinued in mid-August 2025. Passkey support continues **[V]** [R6]. |
| Backup model | iOS backups go to the user's iCloud; Android backups use Microsoft cloud storage tied to a personal Microsoft account **[V]** [R67]. Backups restore only on the **same platform** (iOS → iOS, Android → Android) **[V]** [R67]. Microsoft says that from January 2027 Android backup will need Google One backup instead of a Microsoft personal account **[V]** [R67]. |
| Use in OneAuth | **Primary reference design for OneAuth v2**: TOTP + push approval with mandatory number matching + device-bound keys + cloud backup. Improve on it: backup should restore **across platforms** (Android ↔ iOS) using OneAuth's own end-to-end encrypted backup (Section 4.7). |

### 2.4 Auth0 (Okta Customer Identity)

| Question | Answer |
|---|---|
| What is it? | Cloud IdP (Identity-as-a-Service) for developers. Owned by Okta and sold as "Okta Customer Identity, powered by Auth0" **[V]** [R19]. |
| Problem solved | Lets developers add login, SSO, MFA and user management without building an IdP. |
| How it works | Apps redirect users to Auth0's hosted login ("Universal Login"). Auth0 authenticates the user and returns tokens using OIDC/OAuth 2.0 (and SAML for enterprise apps) **[U]** for exact flow details. |
| Auth methods | Username/password, social login, enterprise connections, passwordless (email, SMS, magic link), passkeys, MFA **[V]** [R19]. |
| User management | Hosted user store, dashboard and Management API. **Organizations** feature for B2B: per-customer login rules, roles per organization, self-service admin **[V]** [R19]. |
| Multiple applications | Each app is registered as an "Application" (client). One login session gives SSO across apps of the same tenant. |
| Sessions/tokens | ID token, access token, refresh token. **Refresh token rotation**: every refresh returns a new refresh token; reusing an old one triggers **reuse detection**, and Auth0 invalidates the token family **[V]** [R15]. Configurable reuse interval for network leeway **[V]** [R16]. Back-Channel Logout supported on Enterprise plan **[V]** [R18]. |
| Security features | Attack Protection: bot detection, brute-force protection, breached password detection **[V]** [R17]. |
| Major features | Universal Login, Actions (custom code hooks), Organizations, Attack Protection, MFA. |
| Use in OneAuth | Copy: hosted login page, refresh token rotation with reuse detection, per-org roles, brute-force protection, back-channel logout. |

### 2.5 Firebase Authentication

| Question | Answer |
|---|---|
| What is it? | Google's authentication backend + client SDKs for apps built on Firebase **[V]** [R20]. |
| Problem solved | Fast login for mobile/web apps without running your own auth server. |
| How it works | Client SDK signs the user in. Backend returns a **Firebase ID token (JWT, valid 1 hour)** and a refresh token. The refresh token gets new ID tokens **[V]** [R21]. Your server verifies the ID token with the Admin SDK. |
| Auth methods | Email/password, phone, federated providers, anonymous accounts that can be upgraded later **[V]** [R20]. MFA, SAML and generic OIDC providers require the **Identity Platform upgrade** **[V]** [R20][R23]. |
| User management | Firebase console and Admin SDK. Multi-tenancy only with Identity Platform **[V]** [R23]. |
| Multiple applications | Apps inside the same Firebase project share users. It does **not** act as an OIDC provider for unrelated external apps **[U]**. |
| Sessions/tokens | Refresh tokens expire only when the user is deleted, disabled, or has a major account change (e.g. password/email change) **[V]** [R21]. Admin SDK can revoke refresh tokens **[V]** [R21]. Optional server-side **session cookies** (5 min to 2 weeks) for traditional websites **[V]** [R22]. |
| Security features | Token revocation, session cookies with httpOnly/secure, blocking functions and audit logging (Identity Platform) **[V]** [R20]. |
| Use in OneAuth | Learn: short-lived ID token + refresh token; revoke-all-tokens on password change; server-side session cookie for web apps. Not suitable as Correm's central IdP for 5 separate apps without the paid upgrade and vendor lock-in. |

### 2.6 Keycloak

| Question | Answer |
|---|---|
| What is it? | Open-source IdP and SSO server (self-hosted, Java/Quarkus) **[V]** [R24]. Latest release line at time of research: 26.8.0 (1 Oct 2026) **[V]** [R27]. |
| Problem solved | Full enterprise IdP without vendor fees. |
| How it works | Separate server. Browser apps redirect the user to Keycloak, user enters credentials there, Keycloak returns tokens via OIDC or SAML 2.0 **[V]** [R24]. |
| Auth methods | Password, passkeys, X.509 certificates, OTP (TOTP/HOTP via Google Authenticator or FreeOTP), recovery codes, step-up authentication **[V]** [R24]. Passkeys highlighted in 26.4 **[V]** [R26]. |
| User management | **Realms** isolate users, roles and groups from each other **[V]** [R24]. User Federation with LDAP/Active Directory. Identity brokering with external OIDC/SAML IdPs and social login **[V]** [R24]. **Organizations** feature fully supported since 26.0 for multi-tenant/B2B **[V]** [R25]. SCIM provisioning API in preview (26.7) **[V]** [R28]. |
| Multiple applications | Each app is a **client** in a realm. SSO across all clients of a realm **[V]** [R24]. |
| Sessions/tokens | Single Sign-On and Single Sign-Out, session management by admins and users, not-before revocation policies per realm/app/user **[V]** [R24]. User sessions persisted in DB by default since 26 **[V]** [R25]. |
| Security features | Required actions (verify email, update password), token mappers, not-before revocation, FAPI 2 support **[V]** [R24][R26]. Brute-force detection **[U]**. |
| Use in OneAuth | Best **reference design**: realm/org model, clients, roles, composite roles, groups, required actions, event logs. Also a serious **"buy instead of build"** option for the future SSO phase (Section 10). |

### 2.7 Okta (Workforce Identity)

| Question | Answer |
|---|---|
| What is it? | Commercial cloud IdP for employees, contractors and partners **[V]** [R32]. |
| Problem solved | One login for all company apps, central control of access, automated joiner/mover/leaver. |
| How it works | Users sign in to Okta. **Global session policy** controls how a user signs in and how long the Okta session lasts. **App sign-in policies** control per-app requirements and re-authentication **[V]** [R29][R30]. |
| Auth methods | Password, MFA factors, Okta Verify / **Okta FastPass** (passwordless) **[V]** [R31]. Policy can require "any two factors" per app **[V]** [R30]. |
| User management | **Universal Directory**: users, groups, devices, custom attributes, sync from AD/LDAP/HR systems **[V]** [R32]. Lifecycle Management for provisioning/deprovisioning **[V]** [R32]. |
| Multiple applications | App catalog with SSO (OIDC/SAML). Each app gets its own sign-in policy **[V]** [R30]. |
| Sessions/tokens | Global session vs app-level re-authentication are separate controls **[V]** [R29]. |
| Security features | Policy types for authentication, passwords, enrollment, device assurance and API access **[V]** [R29]. Adaptive (context-based) MFA **[U]**. |
| Use in OneAuth | Copy the **two-level policy model**: (1) OneAuth global session policy, (2) per-application sign-in policy (e.g. FMS requires MFA every time, Kanban doesn't). |

### 2.8 Microsoft Entra ID

| Question | Answer |
|---|---|
| What is it? | Microsoft's cloud identity service (formerly Azure AD) for Microsoft 365, Azure and third-party apps. |
| Problem solved | Central identity, SSO and access control for organizations. |
| How it works | Apps are registered in a tenant and use OIDC/OAuth 2.0 or SAML **[U]** for registration specifics. After sign-in, Entra applies **Conditional Access** policies and issues tokens **[V]** [R9]. |
| Auth methods | Password, Authenticator push, passkeys (FIDO2), Windows Hello for Business, certificate-based auth, hardware OATH tokens, SMS, email OTP (limited cases) **[V]** [R9]. Phishing-resistant list: Windows Hello for Business, platform credential for macOS, synced passkeys, FIDO2 keys, passkeys in Authenticator **[V]** [R9]. |
| User management | Users, groups, guest users, self-service password reset (SSPR) **[V]** [R9]. |
| Multiple applications | One tenant, many registered apps. **Authentication strength** lets admins require stronger methods for sensitive apps **[V]** [R10]. Conditional Access needs Entra ID P1 licence **[V]** [R10]. |
| Sessions/tokens | Access token default lifetime is random between 60–90 minutes **[V]** [R11]. Refresh token default: 24 hours for SPAs, 90 days for other scenarios **[V]** [R12]. Default sign-in frequency is a rolling 90-day window **[V]** [R14]. **Continuous Access Evaluation (CAE)** lets resource services end sessions in near real time on events like account disable or password change **[V]** [R13]. |
| Security features | Conditional Access, authentication strengths, number matching, CAE, risk-based policies (Identity Protection) **[V]** [R10][R13]. |
| Use in OneAuth | Copy: **authentication strength per app**, "revoke on critical event" idea (simplified version of CAE through short access tokens + back-channel logout). |

### 2.9 Product Comparison Table

| Capability | Google Auth. | MS Auth. | Auth0 | Firebase Auth | Keycloak | Okta | Entra ID |
|---|---|---|---|---|---|---|---|
| Category | Authenticator app | Authenticator app | IdP (SaaS) | Auth backend (SaaS) | IdP (self-hosted) | IdP (SaaS) | IdP (SaaS) |
| Central user directory | ✗ | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Issues OIDC tokens to external apps | ✗ | ✗ | ✓ | ✗ (U) | ✓ | ✓ | ✓ |
| SAML 2.0 | ✗ | ✗ | ✓ (U) | Consumes only (upgrade) | ✓ | ✓ (U) | ✓ (U) |
| SSO across apps | ✗ | ✗ | ✓ | Within one project | ✓ | ✓ | ✓ |
| TOTP | Generates | Generates | Verifies | Upgrade (U) | Verifies | Verifies (U) | Verifies |
| Push approval | ✗ (U) | ✓ number matching | ✓ (U) | ✗ (U) | ✗ (U) | ✓ FastPass/Verify | Via MS Authenticator |
| Passkeys | ✗ (U) | ✓ | ✓ | ✗ (U) | ✓ | ✓ (U) | ✓ |
| Multi-tenancy / orgs | ✗ | ✗ | ✓ Organizations | Upgrade only | ✓ Realms + Organizations | ✓ (U) | ✓ Tenants |
| Refresh token rotation | ✗ | ✗ | ✓ with reuse detection | Long-lived RT | ✓ (U) | ✓ (U) | RT replaced on use |
| Hosting | Phone | Phone | Vendor cloud | Google cloud | Your servers | Vendor cloud | Microsoft cloud |
| Cost model | Free | Free | Paid tiers | Free tier + paid | Free (infra cost) | Paid | Licence tiers |

"✓ (U)" means generally known but not re-verified in this research. Pricing was not researched.

### 2.10 Features Correm OneAuth should adopt **[R]**

| Feature | Learned from | Phase (Section 12) |
|---|---|---|
| Scan QR (`otpauth://`) and generate TOTP/HOTP codes offline | Google/MS Authenticator | 3 |
| Multiple accounts, search, edit, delete with confirmation | Google/MS Authenticator | 3 |
| Push approval with **number matching** and sign-in context | MS Authenticator, Okta Verify/FastPass | 4 |
| Device-bound private key (Secure Enclave / Android Keystore) to sign approvals | MS Authenticator backup design, passkeys | 2, 4 |
| App lock with biometrics / device PIN | MS Authenticator **[U]** | 2 |
| Encrypted cloud backup + restore on new phone | Google/MS Authenticator (improved: cross-platform, end-to-end) | 5 |
| Recovery codes for lost phone | Keycloak | 5 |
| Refresh token rotation + reuse detection (app ↔ backend) | Auth0 | 1 |
| Brute-force + breached password check | Auth0 | 1, 7 |
| Global security policy (MFA, lockout, session) | Okta global session policy | 6 |
| Superadmin console: users, devices, audit | Keycloak, Okta admin | 6 |
| Passkeys stored in the app | MS Authenticator, Keycloak | Future |
| OIDC SSO for Correm apps, per-app roles, back-channel logout | Auth0, Keycloak, Entra | Future (Section 10) |

---|---|---|
| Hosted login page (apps never see passwords) | Auth0, Keycloak, Okta | 1 |
| OIDC Authorization Code + PKCE | All IdPs, RFC 9700 | 3 |
| TOTP MFA compatible with Google/Microsoft Authenticator | Google/MS Authenticator | 4 |
| Recovery codes | Keycloak | 4 |
| Refresh token rotation + reuse detection | Auth0 | 7 (design in 3) |
| Organizations with per-org roles | Auth0, Keycloak 26 | 2, 5 |
| Global session policy + per-app sign-in policy | Okta, Entra authentication strength | 7 |
| Back-channel logout | Auth0, Keycloak | 3 |
| Revoke all sessions on password change | Firebase | 1 |
| Brute-force + breached password check | Auth0 | 1, 7 |
| Passkeys (WebAuthn) | Keycloak, Entra, MS Authenticator | 7 |
| Admin + user self-service "active sessions" page | Keycloak | 6 |

---

## 3. Authentication Concepts

Each concept: **Meaning → How it works → Example → Why it matters in OneAuth.**

### 3.1 Authentication vs Authorization

- **Meaning:** Authentication (AuthN) = *who are you?* Authorization (AuthZ) = *what are you allowed to do?*
- **How:** AuthN checks credentials (password, OTP, passkey). AuthZ checks roles/permissions after identity is known.
- **Example:** Rahul logs in to HRMS (AuthN). HRMS lets him view payroll only if he has `hrms:payroll.read` (AuthZ).
- **In OneAuth:** Now: OneAuth authenticates its own users and superadmins; AuthZ is only `user` vs `superadmin`. Future: OneAuth will authenticate users for Correm apps and pass coarse roles; apps will still enforce their own AuthZ.

> Simple bhasha mein: Authentication = gate pe ID card check. Authorization = andar kaunse room mein ja sakte ho.

### 3.2 Single Sign-On (SSO)

- **Meaning:** Log in once, access many apps.
- **How:** The IdP keeps its own session cookie on `auth.correm.com`. When the user opens a second app, that app redirects to the IdP, the IdP sees the existing session, and immediately returns the user with a new authorization code. No password asked again.
- **Example:** Login to HRMS at 10:00. Open CRM at 10:05: a quick redirect, no login form.
- **In OneAuth:** **Future scope** (Section 10). Not built now, but the backend keeps a stable user ID (`sub`), a signing-key service and an issuer domain so SSO can be added without redesign.

### 3.3 Multi-Factor Authentication (MFA)

- **Meaning:** Login needs 2+ factors from different categories: something you **know** (password), **have** (phone, security key), **are** (biometric).
- **How:** After the first factor, OneAuth asks for another (TOTP, passkey, email OTP).
- **Example:** Password + 6-digit code from Google Authenticator.
- **In OneAuth:** The OneAuth app **is** the second factor: it shows TOTP codes and approves push requests. Superadmin login to the web admin always needs password + app approval. NIST says AAL2 verifiers must offer at least one **phishing-resistant** option **[V]** [R41]; device-bound signed approvals with number matching reduce phishing risk, and passkeys are on the future list.

### 3.4 Two-Factor Authentication (2FA)

- **Meaning:** MFA with exactly two factors.
- **How / Example:** Password + OTP.
- **In OneAuth:** UI may say "2-Step Verification". Internally the approval engine is general (any number of factors, step-up later).

### 3.5 Password-based authentication

- **Meaning:** User proves identity with a secret they know.
- **How:** Server stores only a slow, salted hash (Argon2id). At login, it hashes the input and compares.
- **Example:** `email + password` form on `auth.correm.com/login`.
- **In OneAuth:** Supported, but hardened per NIST SP 800-63B-4 **[V]** [R41]:
  - Minimum **15 characters** if password is the only factor, **8** if used with MFA.
  - Allow at least **64** characters.
  - No composition rules (no "must have symbol").
  - No forced periodic change. Change only on evidence of compromise.
  - Check against a blocklist of common/compromised passwords.
  - Allow paste and password managers.

### 3.6 Passwordless authentication

- **Meaning:** Login without any password.
- **How:** Passkey (WebAuthn), magic link, or email/SMS OTP as the primary factor.
- **Example:** "Sign in with passkey" → fingerprint on laptop → logged in.
- **In OneAuth:** Push approval ("tap Approve + match number + Face ID") is passwordless from the user's view for future app logins. Storing passkeys inside the app is future scope.

### 3.7 OTP authentication

- **Meaning:** One-Time Password: a short code valid once, for a short time.
- **How:** Server generates a random code, stores a **hash** with expiry, sends via email/SMS. User types it. Server compares, then deletes.
- **Example:** "Your OneAuth code is 482913. Valid for 5 minutes."
- **In OneAuth:** Email OTP is used for email verification, first-device sign-in and recovery. **SMS/voice OTP is a "restricted" authenticator in NIST SP 800-63B-4**: if offered, an unrestricted alternative must also exist and users must be told the risks **[V]** [R41]. In India, sending SMS needs TRAI **DLT** registration of entity, sender ID and templates **[V]** [R56].

### 3.8 TOTP and HOTP

| | HOTP (RFC 4226) | TOTP (RFC 6238) |
|---|---|---|
| Moving factor | Counter (increments per use) | Time step (normally 30 s) |
| Code = | HMAC(secret, counter) → 6 digits | HMAC(secret, floor(time/30)) → 6 digits |
| Problem | Counter can go out of sync | Needs correct clock (allow ±1 step) |
| Used by | Hardware tokens (some) | Google/Microsoft Authenticator |

- **Example:** Secret `JBSWY3DPEHPK3PXP` + time 10:00:00 → `287082`.
- **In OneAuth (two roles):**
  1. **Generator (core feature):** the app stores TOTP secrets of any website (Google, GitHub, AWS, Correm apps later) in hardware-protected storage on the phone and shows codes offline.
  2. **Verifier (backend):** if OneAuth's own account uses a TOTP fallback factor, the backend stores that secret **encrypted** (not hashed), rejects reuse of the same time step, and limits consecutive failures to no more than 10, per NIST **[V]** [R41].
- Device clock matters: the app should compare phone time with server time and warn if drift is more than ~30 s **[R]**.

> Simple bhasha mein: Phone aur server dono ke paas same secret hai. Dono same time pe same formula lagate hain, isliye dono ke paas same 6-digit code aata hai. Internet ki zarurat nahi.

### 3.9 QR code-based authentication

Two different things use QR codes:

| Use | How it works | In OneAuth |
|---|---|---|
| **TOTP enrollment** | QR contains `otpauth://totp/Correm:rahul@correm.com?secret=...&issuer=Correm` [R3]. App scans and saves the secret. | **Core feature**, Phase 3. Validate the URI strictly; never send the secret to the server in plain form. |
| **QR login** (cross-device) | Desktop shows QR. Logged-in phone scans it and approves. Desktop session starts. | Future. Phishing-prone if built badly (attacker can show a victim *their* QR). Needs number matching / proximity checks. |

### 3.10 OAuth 2.0

- **Meaning:** A framework for **delegated authorization**: an app gets an **access token** to call an API on the user's behalf (RFC 6749 [R38]).
- **How (Authorization Code + PKCE):**
  1. App redirects user to `/authorize` with `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge`.
  2. User authenticates at the authorization server.
  3. Server redirects back with a one-time `code`.
  4. App backend exchanges `code` + `code_verifier` + client credentials at `/token`.
  5. App receives tokens.
- **Example:** Correm Desk backend gets an access token to call the HRMS employee API.
- **In OneAuth:** Now: the mobile app gets an access token + refresh token from the OneAuth backend after sign-in (Section 4.3). Future SSO: use **only Authorization Code + PKCE** for users and **Client Credentials** for service-to-service. RFC 9700 (OAuth 2.0 Security BCP, Jan 2025) deprecates less secure modes like the implicit grant **[V]** [R33]. OAuth 2.1 is still an IETF draft (rev. 17, Oct 2026) that consolidates these rules **[V]** [R34].

### 3.11 OpenID Connect (OIDC)

- **Meaning:** An identity layer **on top of** OAuth 2.0. Adds an **ID token** (JWT) that tells the app *who logged in* [R36].
- **How:** Same Authorization Code flow with `scope=openid`. Extra pieces: ID token, `/userinfo`, discovery document (`/.well-known/openid-configuration`), JWKS (public keys), logout specs.
- **Example:** HRMS receives ID token with `sub=usr_8f2...`, `email`, `name`, `org_id`.
- **In OneAuth:** **Future** protocol between OneAuth and Correm apps (Section 10). Not part of the current build.

> Simple bhasha mein: OAuth = "is app ko API access do". OIDC = "aur saath mein batao ki user kaun hai".

### 3.12 SAML 2.0

- **Meaning:** Older XML-based SSO standard, widely used by enterprise SaaS [R39].
- **How:** IdP sends a signed XML **assertion** to the app (Service Provider) via the browser.
- **Example:** A client company wants their Microsoft Entra ID to log users into Correm CRM using SAML.
- **In OneAuth:** Not in current scope. Two possible future cases:
  - OneAuth as **SAML Service Provider** (accept a customer's corporate IdP login) – likely needed for B2B.
  - OneAuth as **SAML IdP** (log users into third-party SaaS) – only if required. Node.js support here is weaker than Keycloak's.

### 3.13 JWT (JSON Web Token)

- **Meaning:** A compact, signed token format: `header.payload.signature` (RFC 7519 [R38]).
- **How:** OneAuth signs with its **private key**. Apps verify with OneAuth's **public key** from the JWKS endpoint. No DB call needed.
- **Example payload:** `iss`, `sub`, `aud`, `exp`, `iat`, `org_id`, `roles`.
- **In OneAuth:** Used for the access tokens the mobile app and web admin send to the OneAuth API (and later for ID/access tokens to Correm apps, RFC 9068 [R38]). Rules **[R]**:
  - Asymmetric signing only (RS256 or ES256). Never `none`. Never HS256 shared secrets across apps.
  - Always validate `iss`, `aud`, `exp`, signature, and algorithm allow-list.
  - JWT is signed, **not encrypted**: no sensitive data inside.
  - A JWT cannot be "deleted", so keep lifetime short.

### 3.14 Access Token and Refresh Token

| | Access Token | Refresh Token |
|---|---|---|
| Purpose | Call APIs | Get new access tokens |
| Lifetime **[R]** | Short (10–15 min) | Longer (e.g. 8–24 h idle, max 7–14 days) |
| Format **[R]** | JWT (verifiable offline) | Opaque random string (DB lookup) |
| Sent to | Resource APIs | Only OneAuth `/token` endpoint |
| Revocation | Wait for expiry (or introspection) | Immediate (delete in DB) |
| Stored where (OneAuth mobile app) | Memory | Platform secure storage (Keychain / Keystore-encrypted) |

- **Rotation:** each refresh returns a **new** refresh token and invalidates the old one. If an old one is reused, revoke the whole family (theft signal). This is Auth0's model **[V]** [R15] and RFC 9700's recommendation for public clients **[V]** [R33].

### 3.15 Session Management

- **Meaning:** Keeping a user logged in across requests after login.
- **How:** Server creates a random session ID, stores session data server-side, sends ID in a cookie.
- **In OneAuth (mobile) [R]:** there is no cookie. The "session" is a **device registration** + rotating refresh token in secure storage. The user stays signed in for weeks, but every sensitive action (approve, view backup, remove account) needs **biometric/PIN** on the phone.
- **Web admin [R]:** normal server-side session cookie with strict timeouts (below).
- **Timeouts (NIST SP 800-63B-4, AAL2) [V] [R41]:** overall timeout SHOULD be ≤ 24 hours, inactivity timeout SHOULD be ≤ 1 hour. AAL3: overall ≤ 12 hours (SHALL), inactivity ≤ 15 minutes (SHOULD).
- **Example:** Superadmin leaves the admin console for 2 hours → session expired → must sign in again with password + app approval.

### 3.16 Role-Based Access Control (RBAC)

- **Meaning:** Permissions are grouped into roles; users get roles.
- **How:** `Permission` (e.g. `crm:lead.delete`) → grouped into `Role` (e.g. `CRM Manager`) → assigned to user **within an organization**.
- **Example:** Priya is `HRMS Admin` in Org A, but only `HRMS Employee` in Org B.
- **In OneAuth:** Now only two roles: `user` and `superadmin` (superadmin scope to be finalised later). Future: roles per application, per organization when Correm apps connect.

### 3.17 Device Management

- **Meaning:** Knowing and controlling which phones hold a user's OneAuth app.
- **How:** On sign-in, the phone generates a key pair inside secure hardware and registers the **public key**, push token, platform and model with the backend (Section 4.3).
- **Example:** User loses phone → opens OneAuth on new phone or asks superadmin → old device is revoked, its push token and key stop working.
- **In OneAuth:** Central feature: device list, rename, remove, "new device added" alerts, limit of active devices per user (e.g. 3) **[R]**.

### 3.18 Account Recovery

- **Meaning:** Getting back in after forgetting a password or losing an MFA device.
- **How:** Email reset link (single-use, short expiry), recovery codes, or admin-assisted reset with identity check.
- **Example:** Lost phone → install OneAuth on new phone → sign in with password + email OTP + one recovery code → restore encrypted backup with backup passphrase.
- **In OneAuth:** Recovery is the **weakest point** of most auth systems (attackers target it). Recovery must never be easier than login. Lost-device recovery needs a recovery code (or superadmin approval), triggers notifications, and revokes the old device.

### 3.19 Passkeys and WebAuthn

- **Meaning:** WebAuthn is the W3C browser API for public-key login [R40]. A **passkey** is a WebAuthn credential (often synced across a user's devices).
- **How:**
  1. Registration: device creates a key pair for `auth.correm.com`. Public key goes to OneAuth.
  2. Login: OneAuth sends a random challenge. Device signs it after fingerprint/face/PIN. OneAuth verifies with the stored public key.
  3. The key is bound to the domain, so a fake site (`auth-correm.com`) cannot use it → **phishing-resistant**.
- **Example:** "Sign in with passkey" → Windows Hello → done.
- **In OneAuth:** Microsoft lists passkeys in Authenticator as phishing-resistant **[V]** [R9]. OneAuth uses the **same building block** (hardware key pair + signed challenge) for device binding now; acting as a full passkey provider is future scope.

> Simple bhasha mein: Passkey mein password server pe nahi jaata. Device ek "signature" bhejta hai jo sirf asli website ke liye valid hai. Fake website pe kaam hi nahi karega.

### 3.20 Push Notification Approval

- **Meaning:** Instead of typing a code, the user gets a notification on the phone and taps **Approve** or **Deny**.
- **How [R]:**
  1. A login (e.g. web admin) creates a **challenge** on the backend with a random 2-digit number.
  2. Backend sends a push via **FCM** (Android) / **APNs** (iOS). Push carries only a challenge ID, no secrets.
  3. App fetches challenge details over its authenticated API, shows app name, location, time.
  4. User enters the number shown on the login screen (number matching) + Face ID/fingerprint.
  5. App **signs** the response with its device private key; backend verifies with the stored public key.
- **Example:** Superadmin enters password on `admin.auth.correm.com` → screen shows "47" → phone asks "Enter the number shown" → user types 47 → login completes.
- **In OneAuth:** Core feature. Number matching is mandatory, as Microsoft enforces for all Authenticator push notifications **[V]** [R8].

> Simple bhasha mein: Push = "kya ye aap login kar rahe ho?" wala notification. Number matching isliye ki attacker baar-baar notification bhej ke user se galti se "Approve" na karwa sake.

### 3.21 Device Binding and Hardware-backed Keys

- **Meaning:** A private key that is created inside the phone's secure hardware and **cannot be copied out**.
- **How:** iOS Secure Enclave supports only **NIST P-256** elliptic-curve keys, used for signatures or key agreement **[V]** [R64]. Android Keystore keeps key material out of the app process and can bind it to a TEE or StrongBox secure element **[V]** [R65]. Both can require user authentication (biometric/PIN) before each key use.
- **Example:** Approval response = `sign(challengeId + decision + number + timestamp)` with the device key.
- **In OneAuth:** Use **ECDSA P-256 (ES256)** on both platforms so the backend has one verification path **[R]**. Even if an attacker steals the refresh token, they cannot approve requests without the phone's hardware key.

### 3.22 App Attestation

- **Meaning:** Proof from Apple/Google that the request comes from the **genuine OneAuth app** on a **real device**, not a modified app or script.
- **How:** Google **Play Integrity** on Android and Apple **App Attest** on iOS; Expo's `@expo/app-integrity` wraps both **[V]** [R60].
- **Example:** A cloned APK tries to register a device → backend rejects because the integrity verdict fails.
- **In OneAuth:** Required at device registration and for high-risk actions (Phase 7). Treat as one risk signal, not the only control.

### 3.23 End-to-end Encrypted Backup

- **Meaning:** Backup that the server stores but **cannot read**.
- **How [R]:** App creates a random vault key → encrypts all TOTP accounts with it (AES-256-GCM) → wraps the vault key with a key derived from the user's **backup passphrase** (memory-hard KDF) → uploads only ciphertext.
- **Example:** New iPhone → sign in → enter backup passphrase → all 12 accounts restored, even though the old phone was Android.
- **In OneAuth:** Improves on Microsoft Authenticator, whose backups restore only on the same platform **[V]** [R67]. Trade-off: if the user forgets the passphrase **and** loses all devices, the backup is unrecoverable (by design).

---

## 4. Proposed Correm OneAuth Workflow

All flows in this section are **[R]** (proposed design) unless a line is marked **[V]**.

### 4.1 Key terms used below

| Term | Meaning |
|---|---|
| **User** | A person with a OneAuth account (`user_id`, permanent, never reused) |
| **Device** | One installed copy of the OneAuth app on one phone, registered with a hardware key |
| **Device key** | ECDSA P-256 private key created in Secure Enclave / Android Keystore. Never leaves the phone |
| **Account entry** | One TOTP/HOTP account added to the app (e.g. "GitHub – rahul") |
| **Vault** | The encrypted local store of all account entries on the phone |
| **Challenge** | A pending approval request (e.g. web admin login) waiting for the user's phone |
| **Backup** | End-to-end encrypted copy of the vault stored on the OneAuth backend |

### 4.2 How users will register

The app works in two modes:

| Mode | Needs a OneAuth account? | Features |
|---|---|---|
| **Local mode** | No | Add accounts by QR, see codes offline, app lock. No backup, no push |
| **Signed-in mode** | Yes | Everything above + push approvals, encrypted backup, device management, admin-visible audit |

Account creation options (superadmin chooses via policy; default = invite only):

| Option | Flow |
|---|---|
| **Invite** (default) | Superadmin invites by email → user opens link on phone → installs app → sets password → verifies email automatically through the invite |
| **Self-signup** (optional) | User signs up in the app → email OTP verification → optional email-domain restriction (e.g. only `@correm.com`) |

```mermaid
flowchart TD
    A["User installs OneAuth from Play Store or App Store"] --> B{"Use with an account?"}
    B -- "No" --> L["Local mode: add accounts and see codes offline"]
    B -- "Yes" --> C{"Has invite link?"}
    C -- "Yes" --> D["Open invite link, app opens via deep link"]
    C -- "No" --> E{"Self-signup allowed by policy?"}
    E -- "No" --> X["Show: ask your administrator for an invite"]
    E -- "Yes" --> F["Enter email, receive email OTP, verify"]
    D --> G["Set password, checked against blocklist"]
    F --> G
    G --> H["Set app lock: biometrics or device PIN"]
    H --> I["Register this device (Section 4.3)"]
    I --> J["Show recovery codes once, user confirms saved"]
    J --> K["Signed-in mode ready, audit: user.registered"]
    L -. "Later: Sign in" .-> C
```

### 4.3 How users will sign in and register a device

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant A as OneAuth App
    participant HW as Secure Hardware
    participant B as OneAuth Backend
    participant P as Play Integrity or App Attest
    U->>A: Enter email and password
    A->>B: POST /auth/login
    B->>B: Rate-limit check, verify Argon2id hash
    alt First device of this user
        B-->>A: Email OTP required
        U->>A: Enter code from email
        A->>B: POST /auth/verify-otp
    else User already has an active device
        B->>B: Create approval challenge for existing devices
        Note over B: Existing phone approves with number matching (Section 4.6). Recovery code is the fallback.
    end
    B-->>A: Short-lived registration ticket + server nonce
    A->>HW: Create P-256 key pair, use requires biometric or PIN
    HW-->>A: Public key
    A->>P: Request integrity token bound to nonce
    P-->>A: Integrity token or attestation
    A->>B: POST /devices with public key, push token, platform, model, attestation, signature over nonce
    B->>B: Verify signature, verify attestation, store device
    B-->>A: Access token (10 min) + refresh token (rotating)
    A->>A: Save refresh token in secure storage
    B-->>U: Email "New device added to your OneAuth account"
```

Rules:

- One user can have a limited number of active devices (policy, default 3).
- If attestation fails, registration is refused or flagged according to policy (Section 9.5).
- All later API calls carry the access token **and** a device signature for sensitive endpoints (Section 7.4).

### 4.4 How users will add an account (TOTP) to the app

```mermaid
flowchart TD
    A["Website shows 2-step setup QR code"] --> B["User taps Add account, then Scan QR"]
    B --> C["Camera reads QR content"]
    C --> D{"Valid otpauth URI? totp or hotp, base32 secret, known algorithm, digits 6 or 8"}
    D -- "No" --> E["Show error. Never store invalid data"]
    D -- "Yes" --> F["Show issuer, account name, icon. User confirms"]
    F --> G["Save entry encrypted in the local vault"]
    G --> H["Show live code with 30 s countdown"]
    H --> I{"Signed-in mode with backup on?"}
    I -- "Yes" --> J["Re-encrypt vault and upload backup ciphertext"]
    I -- "No" --> K["Done (local only)"]
    J --> K
```

- Manual entry (type secret key) is also supported for sites without a QR.
- QR content follows Google's `otpauth://` Key URI format [R3].
- Scanning uses the camera's built-in barcode scanning (Section 6).
- The secret is **never** sent to the server in readable form.

### 4.5 How codes are generated

- Fully **offline**: app computes HMAC over the secret and the current 30-second time step (TOTP, RFC 6238 [R4]) or a counter (HOTP, RFC 4226 [R5]).
- Codes are shown only after the app is unlocked (biometric/PIN).
- Tap-to-copy copies to clipboard and clears it after ~30 s **[R]**.
- If phone time differs from server time by more than ~30 s, show a "Check your phone's time settings" warning **[R]**.

### 4.6 How push approval works (example: superadmin web admin login)

```mermaid
sequenceDiagram
    autonumber
    participant W as Web Admin Browser
    participant B as OneAuth Backend
    participant N as FCM or APNs
    participant A as OneAuth App
    participant HW as Secure Hardware
    W->>B: Email + password
    B->>B: Verify password, create challenge (id, number 47, expires in 2 min)
    B-->>W: Show "Approve on your phone, enter 47"
    B->>N: Push with challenge id only
    N->>A: Notification "Approve sign-in?"
    A->>B: GET /challenges/id (authenticated)
    B-->>A: Context: Web Admin, Pune, Chrome on Windows, 10:42
    A->>A: User types 47 and taps Approve
    A->>HW: Sign (challenge id, decision, number, timestamp), needs Face ID or fingerprint
    HW-->>A: Signature
    A->>B: POST /challenges/id/response with signature
    B->>B: Verify signature with device public key, check number, expiry, single use
    B-->>W: Login complete, create admin session
    B->>B: Audit: challenge.approved
```

Rules:

- **Number matching mandatory** (prevents "MFA fatigue" blind approvals; Microsoft enforces this for all Authenticator push notifications **[V]** [R8]).
- **Push content has no secrets**; app fetches details over its own authenticated API.
- Push delivery is not guaranteed: the app also shows **pending requests** when opened (pull), so approval still works if a push is late.
- Challenge expires in 2 minutes, one response only, "Deny" can include "This wasn't me" → alerts superadmin and locks the account temporarily.
- The `requesting_application` field exists in every challenge, set to `oneauth-admin` now; future Correm apps reuse the same flow (Section 10).

### 4.7 How backup and restore work (end-to-end encrypted)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant A1 as Old Phone App
    participant B as OneAuth Backend
    participant A2 as New Phone App
    U->>A1: Turn on backup, create backup passphrase
    A1->>A1: Generate random vault key
    A1->>A1: Derive wrapping key from passphrase with memory-hard KDF and random salt
    A1->>A1: Encrypt vault with vault key (AES-256-GCM), wrap vault key
    A1->>B: Upload ciphertext, wrapped key, KDF parameters, version
    Note over B: Server stores ciphertext only. It cannot read accounts
    U->>A2: Install app on new phone, sign in, register device
    A2->>B: Download latest backup
    U->>A2: Enter backup passphrase
    A2->>A2: Derive key, unwrap vault key, decrypt vault
    A2->>A2: Store entries in new phone's secure storage
    A2->>B: Audit: backup.restored
```

- Works **Android ↔ iOS** because the format is OneAuth's own, not iCloud/Google-specific. (Microsoft Authenticator backups restore only on the same platform **[V]** [R67].)
- Backup updates automatically after each change while backup is on.
- Keep last N versions (e.g. 5) to recover from accidental deletion.
- Forgotten passphrase + no working device = backup lost. App must explain this clearly when backup is turned on.

### 4.8 New phone and lost phone

```mermaid
flowchart TD
    S["User gets a new phone"] --> Q{"Old phone still available?"}
    Q -- "Yes" --> T["Sign in on new phone, approve from old phone"]
    T --> R["Restore backup with passphrase"]
    R --> O["Remove old device from Devices screen"]
    Q -- "No, lost or stolen" --> L["Sign in on new phone with password + email OTP + one recovery code"]
    L --> V["Old device revoked automatically, all its tokens and keys disabled"]
    V --> R
    L -. "No recovery code" .-> AD["Request superadmin-assisted recovery (identity check, delay, notifications)"]
    AD --> V
```

- A revoked device cannot approve challenges (public key disabled) or refresh tokens.
- When the old phone reconnects, the app receives "device revoked" and **wipes its local data** **[R]**. A phone that never reconnects keeps its local vault, so app lock is essential.

### 4.9 Sign-out and device removal

| Action | Effect |
|---|---|
| Sign out on phone | Refresh token revoked, device key deleted, push token unregistered. User chooses: keep local accounts (local mode) or erase |
| Remove device from another device | Same as above, remotely |
| Superadmin disables user | All devices revoked, pending challenges cancelled, admin sessions ended |
| Uninstall app | Server sees push token invalid; device marked inactive after N failed pushes |

### 4.10 How sessions and tokens are maintained

| Item | Lifetime **[R]** | Storage |
|---|---|---|
| App access token (JWT) | 10 min | App memory |
| App refresh token (opaque, rotating) | Idle 30 days, absolute 180 days, bound to device | Platform secure storage |
| Device key | Until device removed | Secure Enclave / Android Keystore |
| App lock | Re-lock after 1 min in background (configurable) | Local |
| Challenge | 2 min, single use | Redis + audit record |
| Web admin session | Idle 15 min, absolute 12 h (AAL3-style limits for admin [R41]) | Server-side, `__Host-` cookie |

Refresh tokens rotate on every use with reuse detection (Section 9.3).

### 4.11 How the superadmin manages things

Superadmin features are **to be finalised later**. Minimum proposed set:

| Area | Actions |
|---|---|
| Users | Invite, view, disable/enable, force sign-out |
| Devices | View per user, revoke, see last seen, platform, attestation status |
| Recovery | Approve assisted recovery requests |
| Policies | Self-signup on/off, allowed email domains, max devices, app-lock rules, attestation strictness |
| Audit | Search logins, approvals, denials, device changes, admin actions |
| Future | Register Correm apps, roles, organizations (Section 10) |

Superadmin login always requires password + push approval (or TOTP fallback) from a registered phone.

---

## 5. Features and Modules

All module definitions are **[R]**. Modules are grouped by where they run. "Deps" = depends on.

### 5.1 Mobile app modules (Android + iOS)

#### A1. Onboarding and Sign-in
- **Purpose:** First launch, local vs signed-in mode, invite deep links, sign-in, sign-up (if allowed).
- **How:** Screens call backend auth API; on success hands over to A2.
- **Functions:** Email + password, email OTP, approval from existing device, recovery-code sign-in, deep-link handling.
- **Deps:** A2, A8, backend B1/B3.

#### A2. Device Registration and Key Manager
- **Purpose:** Create and use the hardware-bound device key.
- **How:** Small native module (Swift + Kotlin) that generates P-256 keys in Secure Enclave / Android Keystore with user-authentication requirement, and signs data **[V]** [R64][R65] for platform capabilities.
- **Functions:** Generate key, get public key, sign challenge, delete key, check hardware backing.
- **Deps:** A9 (attestation), backend B2.

#### A3. Secure Vault (account storage)
- **Purpose:** Store TOTP/HOTP secrets safely on the phone.
- **How:** Entries encrypted with a vault key; vault key kept in platform secure storage (Keychain on iOS, Keystore-encrypted storage on Android **[V]** [R59]).
- **Functions:** Add, list, edit label/icon, reorder, delete (with confirmation + undo window), export to backup.
- **Deps:** A7 (app lock).

#### A4. QR Scanner and Manual Entry
- **Purpose:** Add accounts.
- **How:** Camera barcode scanning (QR) **[V]** [R62] + strict `otpauth://` parser [R3].
- **Functions:** Scan, parse, validate, manual secret entry, (later) import from Google Authenticator export QR **[U]** format.
- **Deps:** A3.

#### A5. Code Generator
- **Purpose:** Show TOTP/HOTP codes.
- **How:** TOTP/HOTP library (RFC 4226/6238) running offline on the phone.
- **Functions:** 6/8 digits, SHA-1/256/512, 30/60 s periods, countdown, copy, time-drift warning.
- **Deps:** A3.

#### A6. Push Approval Handler
- **Purpose:** Receive and answer approval challenges.
- **How:** Push token registration (FCM/APNs) **[V]** [R61]; notification opens approval screen; response signed via A2.
- **Functions:** Pending requests list, number matching, approve/deny, "This wasn't me", context display, expiry timer.
- **Deps:** A2, A7, backend B4.

#### A7. App Lock and Local Security
- **Purpose:** Protect the app if the phone is unlocked or stolen.
- **How:** Biometric/device-PIN prompt on open and before sensitive actions; screenshot blocking on sensitive screens.
- **Functions:** Lock on start/background timeout, biometric change detection, screenshot protection, clipboard auto-clear.
- **Deps:** None.

#### A8. Backup and Restore
- **Purpose:** End-to-end encrypted backup.
- **How:** Section 4.7.
- **Functions:** Turn on/off, set/change passphrase, auto-backup, restore, version list.
- **Deps:** A3, backend B5.

#### A9. Integrity and Device Health
- **Purpose:** Prove genuine app/device to backend.
- **How:** Play Integrity / App Attest via `@expo/app-integrity` **[V]** [R60].
- **Functions:** Attest at registration, re-check on sensitive actions, report OS version, (optional) root/jailbreak signals.
- **Deps:** Backend B2.

#### A10. Settings and Devices Screen
- **Purpose:** User self-service.
- **Functions:** Profile, change password, device list + remove, recovery codes regenerate, backup settings, sign out, about/version, force-update handling.
- **Deps:** A1–A8.

### 5.2 Backend modules

| # | Module | Purpose | Main functions | Deps |
|---|---|---|---|---|
| B1 | **Accounts & Auth** | User identity and sign-in | Register/invite, password (Argon2id), email OTP, recovery codes, lockout, token issuing + refresh rotation | B6, B8, B9 |
| B2 | **Device Registry** | Trusted phones | Register device (public key, push token, attestation verify), list, revoke, limits, last seen | B1, B9 |
| B3 | **Sign-in Approval (new device)** | Approve a new phone from an existing one | Creates B4 challenges of type `device_registration` | B4 |
| B4 | **Challenge & Push Service** | Push approvals | Create challenge, number matching, send via FCM/APNs, verify signed response, expiry, rate limits, pending list | B2, B7, B9 |
| B5 | **Backup Store** | Encrypted vault backups | Upload/download ciphertext, versioning, size limits, delete | B1, B9 |
| B6 | **Notification Service** | Email (and optional SMS) | Templates, queue, retries, delivery log | Worker |
| B7 | **Push Gateway** | Talk to FCM and APNs | FCM HTTP v1, APNs token auth, invalid-token cleanup | Worker |
| B8 | **Policies** | Configurable rules | Self-signup, domains, max devices, attestation strictness, lockout, session lifetimes | – |
| B9 | **Audit Log** | Security event trail | Append-only events, search for admin | – |
| B10 | **Admin API** | Backend for web admin | Users, devices, recovery approvals, policies, audit search | B1–B9 |
| B11 | **Key Service** | Signing keys for JWTs | Generate, encrypt, rotate, publish JWKS (future issuer) | – |
| B12 | **Rate Limiting & Abuse** | Protect endpoints | Per IP/account/device limits, credential-stuffing detection | Redis |

### 5.3 Web admin (small)

| # | Module | Functions |
|---|---|---|
| W1 | **Superadmin Console** (React) | Login (password + push approval), users, devices, recovery approvals, policies, audit viewer, basic stats (active devices, approvals/denials) |

### 5.4 Requested modules mapped to v2

| Requested module (original brief) | Status in v2 |
|---|---|
| User Registration and Login | A1 + B1 |
| User Management | B1 + B10 + W1 |
| Application Management | **Future** (F1) |
| Single Sign-On | **Future** (F2) |
| Multi-Factor Authentication | **Core**: A5, A6, B4 |
| OTP Verification | Email OTP in B1/B6; TOTP generation in A5 |
| Password Management | B1 |
| Session Management | B1 (tokens), W1 sessions |
| Device Management | A2, A10, B2 |
| Role and Permission Management | Minimal (`user`, `superadmin`) now; full RBAC **Future** (F3) |
| Admin Dashboard | W1 |
| Audit Logs | B9 |
| Account Recovery | A1, A8, B1, W1 |
| Security and Access Policies | B8 |
| API Management | B10 now; public "Verify API" for apps **Future** (F4) |

### 5.5 Missing modules an enterprise authenticator needs

| Module | Why | When |
|---|---|---|
| **App version control / force update** | Old app versions with security bugs must be blockable | MVP |
| **Integrity & attestation** (A9) | Stop cloned/modified apps | Phase 7 |
| **Abuse/risk signals** | Many denials, impossible travel, many devices | Phase 7 |
| **Organization (tenant) management** | Needed when client companies use OneAuth | Future |
| **Passkey provider** | Phishing-resistant sign-in stored in the app | Future |
| **Webhooks / events** | Notify connected apps of user/device changes | Future |

### 5.6 Future modules reserved for app integration

| # | Module | Notes |
|---|---|---|
| F1 | Application Registry | Correm apps as clients (`client_id`, redirect URIs, settings) |
| F2 | OIDC Provider / SSO | Certified engine (`oidc-provider`) [R48]; design from v1.0 |
| F3 | Roles & Permissions per app | Per org, per app |
| F4 | OneAuth Verify API | Apps keep their own login and ask OneAuth to push an approval (Section 10) |
| F5 | Organizations | Multi-company support |

### 5.7 Module dependency map

```mermaid
flowchart LR
    subgraph Mobile["Mobile App"]
        A1["A1 Sign-in"] --> A2["A2 Device Keys"]
        A4["A4 QR Scanner"] --> A3["A3 Vault"]
        A5["A5 Codes"] --> A3
        A6["A6 Push Approval"] --> A2
        A8["A8 Backup"] --> A3
        A7["A7 App Lock"] --> A3
        A9["A9 Integrity"] --> A2
    end
    subgraph Backend["Backend"]
        B1["B1 Accounts and Auth"]
        B2["B2 Device Registry"]
        B4["B4 Challenges"]
        B5["B5 Backup Store"]
        B7["B7 Push Gateway"]
        B9["B9 Audit"]
        B10["B10 Admin API"]
    end
    W1["W1 Web Admin"] --> B10
    A1 --> B1
    A2 --> B2
    A6 --> B4
    A8 --> B5
    B4 --> B7
    B4 --> B2
    B10 --> B1
    B10 --> B2
    B1 -.-> B9
    B4 -.-> B9
    B10 -.-> B9
```

---

## 6. Recommended Tech Stack

### 6.1 Mobile framework: options compared

| Criteria | **React Native + Expo** | Flutter | Native (Kotlin + Swift) |
|---|---|---|---|
| Language | TypeScript (same as Correm's Node/React work) | Dart (new for team) | Two languages, two codebases |
| Codebases | 1 | 1 | 2 |
| Current version (Dec 2026) | Expo SDK 58 (released 15 Oct 2026) **[V]** [R58]; its beta targeted React Native 0.88 **[V]** [R58] | Flutter 3.47 (Aug 2026) per third-party comparison **[V]** [R69] | – |
| Secure storage | `expo-secure-store` (Keychain / Keystore-encrypted) **[V]** [R59] | Plugins available **[U]** | Native APIs |
| Hardware keys (Secure Enclave/Keystore) | Small custom Expo native module (Swift + Kotlin) **[R]**; community libraries exist but are small/unaudited **[U]** | Plugins **[U]** | Native APIs |
| Push (FCM/APNs) | `expo-notifications` gives native device tokens for direct FCM/APNs **[V]** [R61] | Firebase plugins **[U]** | Native |
| QR scanning | `expo-camera` built-in barcode scanning **[V]** [R62] | Plugins **[U]** | Native |
| App attestation | `@expo/app-integrity` (alpha) **[V]** [R60] | Plugins **[U]** | Native |
| OTA updates | EAS Update with optional end-to-end code signing **[V]** [R63] | Limited **[U]** | No |
| Team fit | Highest | Medium | Low (needs 2 specialists) |

**Decision [R]: React Native with Expo (development builds, not Expo Go), TypeScript.**

Reasons:

- One TypeScript codebase for Android + iOS, same language as backend and web admin.
- Expo already provides secure storage, camera QR scanning, notifications and app integrity modules.
- The only truly custom native piece (hardware key generation + signing) is small and can be written as an Expo Module in Swift/Kotlin and audited.
- `@expo/app-integrity` is marked alpha with frequent breaking changes **[V]** [R60] → pin versions or wrap behind an interface; fall back to direct native calls if needed.

> Simple bhasha mein: Ek hi code (TypeScript) se Android aur iOS dono app banenge. Sirf "hardware key" wala chhota hissa native (Swift/Kotlin) mein likhna padega.

### 6.2 Mobile libraries

| Need | Choice | Status |
|---|---|---|
| Secure key-value storage | `expo-secure-store` | **[V]** [R59] – note: on iOS, Keychain data can survive app reinstall with the same bundle ID **[V]** [R59] → app must clear stale data on first launch |
| Hardware device key | Custom Expo Module (Swift: Secure Enclave P-256; Kotlin: Android Keystore EC P-256, StrongBox if available) | Platform APIs **[V]** [R64][R65] |
| TOTP/HOTP | `otplib` v13 – TypeScript, RFC 4226/6238, default crypto via audited `@noble/hashes` | **[V]** [R49]; React Native/Hermes compatibility to confirm in spike **[U]** |
| QR scanning | `expo-camera` | **[V]** [R62] |
| Push | `expo-notifications` (native device token) | **[V]** [R61] |
| App attestation | `@expo/app-integrity` | **[V]** [R60] |
| Biometric prompt | `expo-local-authentication` **[U]** | Confirm in spike |
| Screenshot blocking | `expo-screen-capture` **[U]** | Confirm in spike |
| Backup KDF | Argon2id native binding or scrypt via `@noble/hashes` **[U]** | Choose in spike (performance on low-end Android) |
| Navigation/state | Expo Router + lightweight store (Zustand) **[U]** | Team choice |

### 6.3 Backend (unchanged core from v1.0, simplified)

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js 26 LTS (or 24 LTS) **[V]** [R51] | Production should use LTS lines |
| Language | TypeScript (strict) | Type safety in security code |
| Framework | NestJS (Express 5 adapter) **[V]** [R52][R53] | Modules, DI, guards for a modular monolith |
| Database | PostgreSQL | Relational integrity, transactions |
| Cache/queue | Valkey or Redis 8 (licence note **[V]** [R54]) + BullMQ **[V]** [R55] | Challenges (TTL), rate limits, push/email jobs |
| Password hashing | Argon2id **[V]** [R44] | OWASP first choice |
| JWT | `jose` **[U]** | Access tokens, JWKS |
| Push sending | Direct **FCM HTTP v1** + **APNs** from the worker **[R]** | No third-party relay. (Expo's push service is free, but Expo staff may see notification contents while debugging **[V]** [R61]; OneAuth payloads carry no secrets anyway) |
| Email | Provider behind an interface (SES/SMTP) **[U]** | Swappable |
| SMS | Not in MVP | NIST "restricted" + India DLT effort **[V]** [R41][R56] |
| OIDC engine | **Not now.** `oidc-provider` reserved for future SSO **[V]** [R48] | Section 10 |

### 6.4 Web admin

| Item | Choice |
|---|---|
| UI | React + TypeScript + Tailwind CSS (small SPA) |
| Auth | Same-origin server session cookie (BFF style, no tokens in browser JS, per RFC 10017 guidance **[V]** [R35]) |
| Hosting | Static files behind Nginx on `admin.auth.correm.com` |

### 6.5 Final recommended stack **[R]**

| Layer | Choice |
|---|---|
| Mobile | React Native + Expo SDK 58 (dev builds), TypeScript, custom Expo Module for hardware keys |
| Mobile build/release | EAS Build + EAS Submit **[U]**; OTA (EAS Update) only with code signing, or disabled |
| Backend | Node.js LTS + NestJS + TypeScript |
| Data | PostgreSQL + Valkey/Redis |
| Jobs | BullMQ worker (push, email, cleanup) |
| Push | FCM HTTP v1 (Android) + APNs (iOS) direct |
| Web admin | React + Tailwind |
| Observability | pino logs, Prometheus metrics, crash reporting for app (e.g. Sentry) **[U]** |

**Deliberately not used [R]:** microservices, Kafka, GraphQL, Expo Go in production builds, third-party "authenticator SDKs" that hold secrets on their servers, SMS as a factor in MVP.

---

## 7. System Architecture

All of Section 7 is **[R]** unless marked.

### 7.1 High-level architecture

```mermaid
flowchart TB
    subgraph Phones["User phones"]
        AND["OneAuth App on Android"]
        IOS["OneAuth App on iOS"]
    end
    ADM["Superadmin browser"]

    subgraph Platform["Platform services (Google / Apple)"]
        FCM["FCM push"]
        APNS["APNs push"]
        INT["Play Integrity / App Attest"]
        STORE["Play Store / App Store"]
    end

    subgraph OneAuth["Correm OneAuth backend"]
        LB["Nginx / Load Balancer, TLS"]
        API["OneAuth API - NestJS modular monolith (N instances)"]
        WRK["Worker (BullMQ): push, email, cleanup"]
        WEB["Web Admin static files"]
    end

    subgraph Data
        PG[("PostgreSQL")]
        RD[("Valkey / Redis")]
        KMS["Secrets / key encryption key"]
    end

    EMAIL["Email provider"]

    STORE -. "install and updates" .-> Phones
    Phones -- "HTTPS API" --> LB
    ADM -- "HTTPS" --> LB
    LB --> API
    LB --> WEB
    API --> PG
    API --> RD
    API --> KMS
    API -- "verify integrity tokens" --> INT
    WRK --> RD
    WRK --> PG
    WRK --> FCM
    WRK --> APNS
    WRK --> EMAIL
    FCM -.-> AND
    APNS -.-> IOS
```

### 7.2 Components

| Component | Responsibility | Scales by |
|---|---|---|
| **OneAuth App** | Vault, codes, approvals, device key, backup encryption | Runs on each phone |
| **OneAuth API** | Stateless REST API for app and web admin | More instances |
| **Worker** | Push sending, email, retries, cleanup jobs | More workers |
| **Web Admin** | Static React app | CDN/Nginx |
| **PostgreSQL** | Source of truth | Vertical, then read replica |
| **Valkey/Redis** | Challenges (TTL), OTP codes, rate limits, queues | Replica + Sentinel |

### 7.3 Mobile app internal layers

```mermaid
flowchart TB
    UI["Screens: Accounts, Add, Approvals, Devices, Settings"] --> ST["App state (store)"]
    ST --> SV["Services: API client, Vault service, Approval service, Backup service"]
    SV --> CR["Crypto: TOTP/HOTP, AES-GCM, KDF"]
    SV --> SS["Secure storage: Keychain / Keystore-encrypted"]
    SV --> NM["Native module: Secure Enclave / Android Keystore keys"]
    SV --> PN["Push handler: FCM / APNs tokens and taps"]
    SV --> IG["Integrity: Play Integrity / App Attest"]
```

Rules:

- UI never touches raw secrets; only the Vault service decrypts entries, only while unlocked.
- Private device key never enters JavaScript; JS only asks the native module to **sign**.
- All network calls go through one API client (adds tokens, device signatures, app version header).

### 7.4 Token and request design

| Item | Design |
|---|---|
| Access token | JWT (ES256), 10 min, `sub` = user ID, `did` = device ID, `scope` |
| Refresh token | Opaque random 256-bit, stored hashed on server, rotated on every use, bound to `device_id` |
| Device-bound requests | Sensitive endpoints (refresh, approve, backup download, device removal) require a **signature by the device key** over method + path + timestamp + nonce (proof-of-possession, similar in spirit to DPoP, RFC 9449 [R71]) |
| Signing keys | ES256 keys in Key Service (B11), encrypted at rest, rotated every 90 days, published as JWKS → same keys/issuer can serve future OIDC |
| App version header | Backend can reject versions below a minimum (force update) |

> Simple bhasha mein: Token chori ho bhi jaaye, phir bhi kaam nahi karega, kyunki har important request pe phone ki hardware key ka "signature" chahiye.

### 7.5 Push design

| Topic | Design |
|---|---|
| Delivery | Worker sends directly to FCM HTTP v1 (Android) and APNs (iOS) using native device tokens from `expo-notifications` **[V]** [R61] |
| Payload | Only `challenge_id` + generic text ("Approve sign-in request"). No user data, no numbers |
| Priority | High priority / time-sensitive for approvals **[U]** platform specifics |
| Fallback | App polls pending challenges when opened; web admin offers TOTP fallback |
| Token hygiene | Update push token on every app start; remove tokens reported invalid |

### 7.6 Backend module layout (modular monolith)

| Layer | Modules |
|---|---|
| Identity | `accounts`, `credentials`, `recovery`, `devices`, `tokens` |
| Approval | `challenges`, `push-gateway` |
| Data | `backups` |
| Platform | `audit`, `policies`, `notifications`, `rate-limit`, `keys`, `integrity`, `health` |
| Interfaces | `app-api` (mobile), `admin-api` (web admin) |
| Reserved | `oidc`, `applications`, `organizations`, `roles` (empty, not deployed) |

---

## 8. Database Design

All of Section 8 is **[R]**. PostgreSQL, UUID v7/ULID primary keys, `created_at`/`updated_at` on all tables.

### 8.1 What goes where

| Data | Store | Why |
|---|---|---|
| Users, devices, refresh tokens, recovery codes, backups, admin sessions, policies, audit | PostgreSQL | Durable, relational |
| Push challenges (live) | Redis with 2-min TTL + final result written to `audit_logs` | Short-lived, high churn. **No challenges table** |
| Email OTP codes | Redis with TTL | Short-lived. **No OTP table** |
| Rate-limit counters | Redis | High write rate |
| **TOTP secrets of user accounts** | **Only on the phone** (and as ciphertext inside `vault_backups`) | Server must not be able to read them |
| Login history | View over `audit_logs` | No duplicate table |

### 8.2 Entities

#### users
- **Purpose:** One identity per person (future OIDC `sub`).
- **Fields:** `id`, `email` (unique, lower-case), `email_verified_at`, `name`, `role` (`user` / `superadmin`), `status` (invited/active/locked/disabled/deleted), `password_hash` (Argon2id PHC string), `password_changed_at`, `failed_login_count`, `locked_until`, `last_login_at`.
- **Relations:** has many `devices`, `refresh_tokens`, `recovery_codes`, `vault_backups`, `admin_sessions`.

#### devices
- **Purpose:** Registered phones.
- **Fields:** `id`, `user_id`, `platform` (android/ios), `model`, `os_version`, `app_version`, `display_name`, `public_key` (P-256, JWK or SPKI), `key_hardware_level` (secure_enclave/strongbox/tee/software), `push_provider` (fcm/apns), `push_token`, `attestation_status`, `attested_at`, `last_seen_at`, `status` (active/revoked), `revoked_at`, `revoke_reason`.
- **Relations:** belongs to `users`; has many `refresh_tokens`.

#### refresh_tokens
- **Purpose:** Rotating refresh tokens bound to a device.
- **Fields:** `id`, `token_hash` (unique), `family_id`, `parent_id`, `user_id`, `device_id`, `expires_at`, `absolute_expires_at`, `used_at`, `revoked_at`, `revoke_reason`.

#### recovery_codes
- **Purpose:** Single-use codes for lost-device recovery.
- **Fields:** `id`, `user_id`, `code_hash`, `batch_id`, `used_at`.

#### vault_backups
- **Purpose:** End-to-end encrypted vault copies.
- **Fields:** `id`, `user_id`, `version` (int), `ciphertext` (bytea or object-storage key if large), `wrapped_vault_key`, `kdf` (jsonb: algorithm, salt, parameters), `cipher` (e.g. AES-256-GCM), `format_version`, `created_by_device_id`, `size_bytes`.
- **Rule:** keep last N versions per user.

#### action_tokens
- **Purpose:** Email links that live longer than OTPs: invites, password reset.
- **Fields:** `id`, `token_hash` (unique), `type`, `user_id`, `expires_at`, `consumed_at`, `created_by`.

#### admin_sessions
- **Purpose:** Server-side web admin sessions.
- **Fields:** `id`, `session_hash`, `user_id`, `approved_by_device_id`, `ip`, `user_agent`, `idle_expires_at`, `absolute_expires_at`, `revoked_at`.

#### security_policies
- **Purpose:** One platform-wide policy row now (per-org later).
- **Fields:** `id`, `self_signup` (bool), `allowed_email_domains` (jsonb), `max_devices`, `attestation_mode` (off/monitor/enforce), `password_policy` (jsonb), `lockout_policy` (jsonb), `session_policy` (jsonb), `min_app_version` (jsonb per platform), `updated_by`.

#### audit_logs
- **Purpose:** Security events, admin actions, login history, challenge outcomes.
- **Fields:** `id`, `occurred_at`, `actor_type`, `actor_id`, `event_type` (e.g. `auth.login.success`, `device.registered`, `challenge.approved`, `challenge.denied`, `backup.uploaded`, `admin.user.disabled`), `target_type`, `target_id`, `device_id`, `application_id` (**nullable, reserved for future apps**), `ip`, `result`, `metadata` (jsonb, no secrets).
- **Storage:** Monthly partitions, insert/select only.

### 8.3 Mapping to the requested entity list

| Requested | v2 implementation |
|---|---|
| Users | `users` |
| Organizations | **Future** (not created now) |
| Applications | **Future** (`application_id` fields reserved) |
| Roles / Permissions | `users.role` now; full tables **future** |
| User Sessions | `refresh_tokens` (app) + `admin_sessions` (web) |
| Refresh Tokens | `refresh_tokens` |
| Devices | `devices` |
| MFA Methods | Device key in `devices`; recovery in `recovery_codes`; TOTP secrets stay on phone |
| OTP Records | Redis TTL – no table |
| Audit Logs / Login History | `audit_logs` |
| Application Configurations | `security_policies` now; per-app config future |

### 8.4 ER diagram

```mermaid
erDiagram
    USERS ||--o{ DEVICES : owns
    USERS ||--o{ REFRESH_TOKENS : has
    DEVICES ||--o{ REFRESH_TOKENS : bound_to
    USERS ||--o{ RECOVERY_CODES : holds
    USERS ||--o{ VAULT_BACKUPS : stores
    DEVICES ||--o{ VAULT_BACKUPS : created_by
    USERS ||--o{ ACTION_TOKENS : receives
    USERS ||--o{ ADMIN_SESSIONS : opens
    DEVICES ||--o{ ADMIN_SESSIONS : approved_by
    USERS ||--o{ AUDIT_LOGS : actor_or_target
    DEVICES ||--o{ AUDIT_LOGS : involved

    USERS {
        uuid id PK "future OIDC sub"
        string email UK
        string role
        string status
        string password_hash
        int failed_login_count
        timestamp locked_until
    }
    DEVICES {
        uuid id PK
        uuid user_id FK
        string platform
        string public_key
        string key_hardware_level
        string push_token
        string attestation_status
        string status
        timestamp last_seen_at
    }
    REFRESH_TOKENS {
        uuid id PK
        string token_hash UK
        uuid family_id
        uuid user_id FK
        uuid device_id FK
        timestamp used_at
        timestamp revoked_at
    }
    RECOVERY_CODES {
        uuid id PK
        uuid user_id FK
        string code_hash
        timestamp used_at
    }
    VAULT_BACKUPS {
        uuid id PK
        uuid user_id FK
        int version
        bytea ciphertext
        string wrapped_vault_key
        jsonb kdf
        uuid created_by_device_id FK
    }
    ACTION_TOKENS {
        uuid id PK
        string token_hash UK
        string type
        uuid user_id FK
        timestamp expires_at
    }
    ADMIN_SESSIONS {
        uuid id PK
        string session_hash
        uuid user_id FK
        uuid approved_by_device_id FK
        timestamp idle_expires_at
    }
    AUDIT_LOGS {
        uuid id PK
        timestamp occurred_at
        string actor_type
        uuid actor_id
        string event_type
        uuid device_id FK
        uuid application_id "reserved, nullable"
        jsonb metadata
    }
```

`security_policies` is a standalone single-row table and is omitted from the diagram.

### 8.5 Important indexes and constraints

- `users(lower(email))` unique.
- `devices(user_id) WHERE status = 'active'`; unique `devices(push_token)` where not null.
- `refresh_tokens(token_hash)` unique; `refresh_tokens(family_id)`; `refresh_tokens(device_id) WHERE revoked_at IS NULL`.
- `vault_backups(user_id, version DESC)`.
- `audit_logs(actor_id, occurred_at DESC)`, `audit_logs(event_type, occurred_at DESC)`.
- Cleanup jobs for expired tokens, sessions and old backup versions.

### 8.6 Future tables (not created now)

`organizations`, `org_memberships`, `applications`, `permissions`, `roles`, `role_permissions`, `membership_roles`, `sessions` (IdP), `oidc_payloads` – as designed in v1.0. They can be added by migration without changing existing tables because `users.id`, `devices.id` and `audit_logs.application_id` are already in place.

---

## 9. Security Architecture

Primary references:

- **Mobile app:** OWASP MASVS (Mobile Application Security Verification Standard) **[V]** [R66]. Current version 2.1.0 groups controls into 8 categories (STORAGE, CRYPTO, AUTH, NETWORK, PLATFORM, CODE, RESILIENCE, PRIVACY); MASVS-PRIVACY was added in 2.1.0 (January 2024) **[V]** [R66]. Testing guide: OWASP MASTG.
- **Backend + web admin:** OWASP ASVS 5.0 **[V]** [R42]; OWASP Cheat Sheets [R43]–[R46].
- **Authenticator rules:** NIST SP 800-63B-4 **[V]** [R41]; OAuth security BCP RFC 9700 **[V]** [R33].

**Target [R]:** MASVS all categories including RESILIENCE (an authenticator is a high-value target); ASVS Level 2 for backend, Level 3 controls for admin and key management.

### 9.1 Secret storage on the phone (MASVS-STORAGE, MASVS-CRYPTO)

| Item | Where | Protection **[R]** |
|---|---|---|
| TOTP/HOTP secrets | Local vault | Encrypted with vault key; vault key in Keychain/Keystore via secure storage **[V]** [R59]; accessible only when device unlocked (`WHEN_UNLOCKED_THIS_DEVICE_ONLY` style) |
| Device private key | Secure Enclave (iOS, P-256 only **[V]** [R64]) / Android Keystore TEE or StrongBox **[V]** [R65] | Non-exportable; use requires biometric/PIN |
| Refresh token | Secure storage | Device-bound; useless without device-key signature |
| Access token | Memory only | 10 min |
| Backup passphrase | **Never stored** | Only used to derive the wrapping key |

Extra rules:

- Exclude vault and secure storage from OS cloud backups (OneAuth uses its own E2E backup). Note: on iOS, Keychain items can persist after uninstall/reinstall with the same bundle ID **[V]** [R59] → on first launch after install, wipe leftover Keychain items.
- No secrets in logs, crash reports, analytics, or notification text.
- Disable keyboard caching/autocorrect on secret-entry fields **[U]** platform flags.

### 9.2 Password hashing (backend)

- **Argon2id**, OWASP minimum 19 MiB memory, 2 iterations, parallelism 1 **[V]** [R44]; tune upward on production hardware.
- bcrypt only for legacy, with a 72-byte input limit **[V]** [R44].
- PHC string storage, rehash on login when parameters change; optional pepper.
- NIST password rules: ≥ 15 characters if password is the only factor, ≥ 8 when used with MFA; no composition rules; no periodic forced change; blocklist check **[V]** [R41]. OneAuth accounts always pair the password with a device factor, but **[R]** use a 12-character minimum for usability + safety.

### 9.3 Refresh token rotation (app ↔ backend)

```mermaid
flowchart TD
    A["App sends refresh token RT1 + device signature"] --> S{"Device signature valid and device active?"}
    S -- No --> R0["Reject, audit device.signature_failed"]
    S -- Yes --> B{"RT1 hash found and bound to this device?"}
    B -- No --> R1["Reject invalid_grant"]
    B -- Yes --> C{"RT1 already used?"}
    C -- "Yes, outside 10 s grace" --> D["Theft suspected: revoke token family, alert user, audit"]
    C -- No --> E{"Expired, revoked, user disabled?"}
    E -- Yes --> R2["Reject invalid_grant"]
    E -- No --> F["Transaction: mark RT1 used, insert RT2 same family"]
    F --> G["Return new access token + RT2"]
```

Follows Auth0's documented rotation + reuse detection **[V]** [R15][R16] and RFC 9700 **[V]** [R33].

### 9.4 Push approval security

| Threat | Control **[R]** |
|---|---|
| MFA fatigue (spamming approvals) | Number matching **[V]** [R8]; max 3 open challenges per user; rate limit; auto-lock after repeated denials |
| Fake approval from cloned app | Response must be signed by registered device key; App Attest/Play Integrity at registration |
| Replay of approval | Signature covers challenge ID + timestamp + nonce; challenge single-use, 2-min expiry |
| Push content leak (lock screen, provider logs) | Payload has only challenge ID; details fetched after unlock **[V]** [R61] for Expo staff visibility note |
| Phishing site relays login to trigger real push | Show requesting app, location, IP-based city, browser; "This wasn't me" path; future: passkeys for phishing resistance |
| Push not delivered | Pull-based pending list; TOTP fallback for admin |

### 9.5 Device binding and attestation (MASVS-RESILIENCE)

- Register device only with a hardware-backed key; record `key_hardware_level`. Android key attestation can prove a key is hardware-backed **[V]** [R65].
- Play Integrity (Android) / App Attest (iOS) via `@expo/app-integrity` **[V]** [R60] at registration and before high-risk actions.
- Policy `attestation_mode`: `off` (dev), `monitor` (log only, first rollout), `enforce` (block).
- Root/jailbreak: rely mainly on platform integrity verdicts; show warning, block sensitive features in `enforce` mode **[R]**.

### 9.6 App lock and on-device protections (MASVS-AUTH, MASVS-PLATFORM)

- Biometric or device PIN required to open the app (default on, user cannot turn off if policy says so).
- Re-lock after short background time; re-prompt for approve, show recovery codes, export/backup, remove account.
- If biometric enrolment changes (new fingerprint added), invalidate biometric-bound keys and require password **[R]** (Keystore/Secure Enclave key options support this **[U]** exact flags).
- Block screenshots and app-switcher previews on code/recovery screens.
- Clipboard auto-clear after ~30 s.

### 9.7 Network security (MASVS-NETWORK)

- HTTPS only (TLS 1.2+, prefer 1.3); platform ATS (iOS) and cleartext disabled (Android) **[U]** config names.
- **Certificate pinning [R]:** optional. Pins reduce MITM risk but can lock users out if certificates change. If used: pin public keys, keep a backup pin, and have a remote kill switch. Decide in Phase 7.
- All requests include app version; backend can force upgrade.

### 9.8 Encrypted backup security

- Vault key: random 256-bit. Encryption: AES-256-GCM with unique nonce per backup.
- Wrapping key: memory-hard KDF (Argon2id preferred; scrypt acceptable) with random salt; parameters stored with backup for future upgrades **[R]**.
- Passphrase strength meter + minimum length; never sent to server.
- Server cannot decrypt: a database breach does not expose TOTP secrets.
- Rate-limit backup downloads; require device signature; audit every download.

### 9.9 Web admin security

| Control | Detail **[R]** |
|---|---|
| Login | Password + push approval from a registered phone (TOTP fallback) |
| Session cookie | `__Host-` prefix, `Secure`, `HttpOnly`, `SameSite=Lax`, opaque value [R47][R57] |
| Timeouts | Idle 15 min, absolute 12 h (NIST AAL3 limits **[V]** [R41]) |
| CSRF | CSRF token + `Origin` check [R46] |
| XSS | Strict CSP, no third-party scripts, React escaping |
| Re-auth | New push approval for disabling users, policy changes, recovery approvals |
| Network | Optional IP allow-list / VPN for admin |

### 9.10 Backend protections (carried over from v1.0)

- Rate limiting per IP, account and device; progressive delays instead of permanent lockout; generic error messages (no user enumeration).
- Breached-password blocklist at signup/reset **[V]** [R41].
- Signing keys and any server-side secrets encrypted with a key-encryption-key (KEK) from a secret manager.
- Audit logging of all security events; never log passwords, OTPs, tokens, secrets.
- Encryption at rest for DB volumes and backups; daily backups + WAL archiving; monthly restore drill.

### 9.11 Release and update security (MASVS-CODE)

- Store builds signed with protected keys (Play App Signing / Apple certificates) **[U]** specifics.
- **OTA updates:** EAS Update can push JavaScript changes without store review. For an authenticator, either disable OTA or enable **end-to-end code signing**, which lets the app verify signatures so that CDNs or even EAS cannot tamper with updates **[V]** [R63]. Code signing is limited to paid EAS plans **[U]** (reported by a third-party guide).
- Dependency scanning, lockfiles, minimal dependencies (supply-chain risk).
- Minimum supported app version enforced by backend.

### 9.12 Common vulnerabilities and prevention

| Vulnerability | OneAuth prevention **[R]** |
|---|---|
| Secrets extracted from a stolen phone | Hardware-backed keys, encrypted vault, app lock, wipe on revocation |
| Malware reading screen / clipboard | Screenshot block, clipboard auto-clear, codes hidden until unlocked |
| Cloned / repackaged app | Play Integrity / App Attest, signed responses |
| Backup database breach | End-to-end encryption, server has no keys |
| Weak backup passphrase | Strength checks, memory-hard KDF, download rate limits |
| MFA fatigue | Number matching, rate limits, deny alerts |
| Account takeover via recovery | Recovery codes, superadmin-assisted flow with delay, notifications, old device revoked |
| SIM swap | No SMS factor |
| Credential stuffing on backend | Rate limits, blocklist, device factor required |
| Refresh token theft | Device-bound + signature required + rotation with reuse detection |
| Malicious OTA update | Code-signed updates or OTA disabled |
| Admin console takeover | Push-approved login, short sessions, CSRF/CSP, IP restriction option |
| Time drift breaking codes | Time-drift warning; TOTP window ±1 step on server-side verifiers |

---

## 10. Application Integration (Future Extension)

Integration with Correm HRMS, CRM, Desk, FMS and Kanban is **not part of the current build**. This section only records what is reserved now so it can be added later without redesign. **[R]** unless marked.

### 10.1 What is reserved in the v2 design

| Reserved item | Where | Why it matters later |
|---|---|---|
| Stable user ID | `users.id` | Becomes the OIDC `sub` for all apps |
| Issuer domain | `auth.correm.com` serves the API now | Future OIDC issuer; never change it |
| Signing key service + JWKS | Module B11 | Same keys can sign ID/access tokens |
| Generic challenge API with `requesting_application` | Module B4 | Apps can request push approvals |
| `application_id` column | `audit_logs` | Per-app audit without migration of old data |
| Empty reserved modules | `oidc`, `applications`, `organizations`, `roles` | Clear place in the codebase |

### 10.2 Three ways apps can connect later

| Option | How it works | Effort for the app | Best for |
|---|---|---|---|
| **A. Standard TOTP** (works today) | App shows `otpauth://` QR; user scans with OneAuth; app verifies 6-digit code | Small (TOTP library in app) | Quick 2FA for any app |
| **B. OneAuth Verify API** (push approval as a service) | App keeps its own login; after password check it calls OneAuth `POST /verify` → OneAuth sends push → app polls/receives result | Medium | Adding push MFA to existing Correm apps without changing their login |
| **C. Full SSO with OIDC** (v1.0 design) | OneAuth becomes the IdP using a certified engine (`oidc-provider` **[V]** [R48]); apps redirect to OneAuth; SSO + push MFA + central roles | Larger (Section 10 of v1.0) | Long-term: one login for all Correm apps |

```mermaid
flowchart LR
    NOW["v2: Authenticator app + backend"] --> A["Option A: TOTP for any app (available immediately)"]
    NOW --> B["Option B: Verify API for push MFA"]
    B --> C["Option C: OIDC SSO for all Correm apps"]
```

### 10.3 What will be needed when integration starts

- Application registry (client IDs, secrets, redirect URIs) and app-level settings.
- Organizations and per-app roles if client companies use OneAuth.
- User linking strategy for existing app users (match by verified email, store `oneauth_sub` in each app).
- Security work for the chosen option (OIDC: PKCE, back-channel logout, RFC 9700 rules **[V]** [R33]).

The full SSO design from v1.0 (OIDC flows, integration steps for a Node.js app, migration plan) remains valid as the starting point for Option C.

---

## 11. Deployment Architecture

All of Section 11 is **[R]** unless marked.

### 11.1 Environments

| Environment | Backend | Mobile app |
|---|---|---|
| **Development** | Docker Compose: API, worker, PostgreSQL, Valkey/Redis, fake SMTP | Expo development builds on real devices (Secure Enclave, biometrics and attestation need **real devices** **[V]** [R59]) |
| **Staging** | Same topology as production, smaller | Internal test builds: TestFlight (iOS), Play internal testing track (Android) **[U]** |
| **Production** | HA setup (11.7) | Public App Store and Play Store releases |

Separate signing keys, push credentials, Firebase projects and API URLs per environment. The app build must point to the matching backend.

### 11.2 Mobile release pipeline

```mermaid
flowchart LR
    C["Code merged"] --> T["Lint, type-check, unit tests"]
    T --> BLD["Cloud build (EAS Build) for Android AAB and iOS IPA"]
    BLD --> INT["Internal testers: TestFlight and Play internal track"]
    INT --> QA["QA on device matrix, security checks"]
    QA --> SUB["Submit for store review"]
    SUB --> REL["Staged rollout (e.g. 10% then 100%)"]
```

| Requirement | Detail |
|---|---|
| Store accounts | Apple Developer Program: 99 USD per membership year **[V]** [R68]; Google Play Console: one-time 25 USD registration fee **[V]** [R68] (third-party summary). An organisation account needs company verification (e.g. D-U-N-S for Apple) **[U]** |
| Build machine | iOS builds need macOS; cloud build services remove that need **[U]** |
| Push credentials | Firebase project + service account for FCM; APNs auth key (.p8) for iOS **[U]** |
| Store listing | Privacy policy, data-safety (Play) and privacy labels (App Store), screenshots |
| Review time | Plan buffer for Apple/Google review on every release |
| Versioning | Semantic version + build number; backend `min_app_version` per platform |
| OTA updates | Off, or EAS Update with end-to-end code signing **[V]** [R63] |

### 11.3 Backend deployment

- One Docker image; runs as **API** and **Worker** containers.
- Nginx/LB with TLS (Let's Encrypt or cloud certificates), HSTS.
- CI/CD: lint → type-check → tests → build image → staging → manual approval → production (rolling).
- DB migrations run before new containers start, backward-compatible (expand → migrate → contract).

### 11.4 Domain structure

| Host | Purpose |
|---|---|
| `auth.correm.com` | OneAuth API (and future OIDC issuer). **Choose once, never change** |
| `admin.auth.correm.com` | Web admin (static) – same-site with the API |
| `auth.staging.correm.com`, `admin.auth.staging.correm.com` | Staging |
| `correm.com/.well-known/...` | Deep-link files for invite links (Android App Links, iOS Universal Links) **[U]** exact paths |

### 11.5 Database and Redis hosting

- **Production PostgreSQL:** managed service with automated backups + point-in-time recovery, or self-hosted primary + streaming replica + WAL archiving if Correm stays on VPS infrastructure.
- **Valkey/Redis:** replica + Sentinel; AOF on for queues; `noeviction` for the queue instance **[U]**.
- Backups encrypted, stored off-server; monthly restore drill. RPO ≤ 15 min, RTO ≤ 2 h.
- Vault backups grow with users: keep inline in PostgreSQL while small (few KB per user); move ciphertext to object storage if it grows.

### 11.6 Environment variables (names only)

| Variable | Purpose |
|---|---|
| `NODE_ENV`, `PUBLIC_BASE_URL` | Runtime + `https://auth.correm.com` |
| `DATABASE_URL`, `REDIS_URL` | Data stores |
| `KEK_SOURCE` / `KEK_ID` | Key-encryption-key reference |
| `COOKIE_SECRETS`, `PASSWORD_PEPPER` | Admin cookies, optional pepper |
| `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT` (secret ref) | Android push |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY` (secret ref), `APNS_BUNDLE_ID`, `APNS_ENV` | iOS push |
| `PLAY_INTEGRITY_*`, `APP_ATTEST_*` | Attestation verification config |
| `EMAIL_PROVIDER`, `EMAIL_FROM`, credentials | Email |
| `TRUST_PROXY_HOPS`, `LOG_LEVEL`, `OTEL_EXPORTER_OTLP_ENDPOINT` | Networking + observability |

Mobile app config (non-secret only): API base URL, environment name, Firebase app config. **No secrets in the app bundle** – anything in an app can be extracted.

### 11.7 Scalability and high availability

```mermaid
flowchart TB
    P["Phones and admin browser"] --> DNS["DNS auth.correm.com"]
    DNS --> LB["Load Balancer with TLS and health checks"]
    LB --> A1["API instance 1"]
    LB --> A2["API instance 2"]
    W1["Worker 1"]
    W2["Worker 2"]
    A1 & A2 --> PGB["PgBouncer"]
    PGB --> PGP[("PostgreSQL primary")]
    PGP -- replication --> PGR[("PostgreSQL standby")]
    A1 & A2 & W1 & W2 --> RDP[("Valkey/Redis primary")]
    RDP -- replication --> RDR[("Replica + Sentinel")]
    W1 & W2 --> PUSH["FCM / APNs"]
    PGP -- "WAL archive + nightly backup" --> BK[("Encrypted off-site backups")]
```

- **Codes keep working if the backend is down** (TOTP is offline). Only push approvals, sign-in, backup and admin need the backend – a strong resilience property.
- Minimum 2 API instances; rolling deploys.
- Main load: push fan-out and token refresh; both are light. Argon2id cost applies only at password login.

### 11.8 Monitoring and logging

| Signal | Example alert |
|---|---|
| API availability | Health endpoint failing 2 min |
| Push delivery | FCM/APNs error rate > 5%; queue lag > 30 s |
| Approvals | Spike in denials or "This wasn't me" |
| Security | Refresh token reuse, attestation failures, signature failures |
| Auth | Failed logins spike |
| App | Crash-free sessions below target (crash reporting tool) |
| Infra | DB connections, replication lag, disk, certificate expiry |

Logs: JSON (pino) with request ID and IDs only; redact tokens, codes, passwords, push tokens. Security audit stays in `audit_logs`.

### 11.9 Multiple organizations and applications

Not in current scope. Single platform with one policy row now. When client companies or Correm apps join: add `organizations` + per-org policies and the application registry (Section 10). No change needed to `users`, `devices` or backups.

---

## 12. Development Roadmap

Durations are **estimates [R]** assuming 2 mobile developers (React Native), 1–2 backend developers, 1 part-time web developer, and part-time QA/security. The original phase list (v1.0) is re-ordered for the mobile authenticator scope; app integration moves to a future phase.

### 12.0 Phase 0 – Technical spike (2 weeks)

| Item | Detail |
|---|---|
| Tasks | Expo dev build on Android + iOS; custom Expo Module creating P-256 keys in Secure Enclave/Keystore and signing; TOTP generation with `otplib` on Hermes; QR scan with `expo-camera`; direct FCM + APNs push to both phones; `@expo/app-integrity` token verified on a test server; KDF speed test on a low-end Android |
| Outcome | Go/no-go on every risky building block with evidence |

### Phase 1 – Backend Core (3 weeks)

| Item | Detail |
|---|---|
| Tasks | NestJS skeleton (TS strict, CI); PostgreSQL schema v1 (`users`, `devices`, `refresh_tokens`, `recovery_codes`, `action_tokens`, `security_policies`, `audit_logs`); Argon2id; email OTP + invite; token service with rotation; rate limiting; audit; worker + email |
| Dependencies | Phase 0 |
| Outcome | API supports sign-up/invite, login, OTP, tokens |
| Considerations | Device-signature check middleware designed now even if keys come in Phase 2 |

### Phase 2 – Mobile App Foundation (3–4 weeks)

| Item | Detail |
|---|---|
| Tasks | App shell, navigation, theming; onboarding (local vs signed-in); sign-in screens; hardware key module; device registration; secure storage; app lock (biometric/PIN); settings + devices screen |
| Dependencies | Phases 0, 1 |
| Outcome | User installs app, signs in, device registered with hardware key, app locked by biometrics |
| Considerations | Test on real devices only for keys/biometrics; handle devices without biometrics (PIN fallback) |

### Phase 3 – Authenticator Core (TOTP/HOTP) (2–3 weeks)

| Item | Detail |
|---|---|
| Tasks | QR scan + strict `otpauth://` parser; manual entry; encrypted vault; code list with countdown; copy + clipboard clear; edit/delete/reorder/search; time-drift warning |
| Dependencies | Phase 2 (vault + app lock) |
| Outcome | App works as a full offline authenticator for any TOTP site (Google, GitHub, AWS, …) |
| Considerations | Test against many real sites' QR codes (SHA-1/256/512, 6/8 digits) |

### Phase 4 – Push Approval (MFA) (3 weeks)

| Item | Detail |
|---|---|
| Tasks | Challenge service (Redis TTL), push gateway (FCM v1 + APNs), number matching UI, signed responses, pending list, deny/"wasn't me", new-device approval flow |
| Dependencies | Phases 1–2 |
| Outcome | Phone approves sign-ins (web admin, new devices) securely |
| Considerations | Push reliability tests (app killed, battery saver, Do Not Disturb); expiry handling |

### Phase 5 – Backup, Recovery and Device Management (3 weeks)

| Item | Detail |
|---|---|
| Tasks | E2E encrypted backup (vault key, KDF, AES-GCM), auto-backup, restore on new phone (Android ↔ iOS), versioning; recovery codes; lost-device flow; remote device removal + wipe-on-reconnect |
| Dependencies | Phases 3–4 |
| Outcome | User can change or lose phone without losing accounts |
| Considerations | Clear UX warnings about passphrase loss; test cross-platform restore |

### Phase 6 – Web Admin + Superadmin (2–3 weeks, can start after Phase 4)

| Item | Detail |
|---|---|
| Tasks | Admin API; React console: login with push approval, users, devices, recovery approvals, policies, audit search, basic stats |
| Dependencies | Phases 1, 4 |
| Outcome | Superadmin can manage the platform without DB access |
| Considerations | Final superadmin feature list to be confirmed by Correm (open item) |

### Phase 7 – Security Hardening (3 weeks)

| Item | Detail |
|---|---|
| Tasks | App attestation (monitor → enforce); root/jailbreak handling; screenshot blocking; certificate pinning decision; force-update; OTA policy; MASVS checklist review; dependency + secret scanning; abuse/risk rules |
| Dependencies | Phases 2–6 |
| Outcome | MASVS-aligned app, ASVS L2 backend |
| Considerations | Roll out attestation in monitor mode first to avoid locking out real users |

### Phase 8 – Testing and Store Release (3 weeks)

| Item | Detail |
|---|---|
| Tasks | Device matrix testing (old/new Android, iPhones, with/without biometrics); load tests for push and refresh; external mobile + API penetration test; store listings, privacy labels, data-safety form; TestFlight/Play internal beta; staged rollout; production HA deployment; runbooks (lost device spike, push outage, key compromise) |
| Dependencies | All |
| Outcome | Public release on App Store and Play Store |
| Considerations | Apple/Google review buffer; support process for recovery requests |

### Phase 9 (Future) – Integration With Correm Applications

| Item | Detail |
|---|---|
| Tasks | Option A guidance (TOTP) → Option B Verify API → Option C OIDC SSO (v1.0 design), application registry, organizations, roles |
| Dependencies | v2 in production |
| Outcome | Correm apps use OneAuth for MFA and later SSO |

### 12.1 Roadmap overview

```mermaid
flowchart LR
    P0["P0 Spike"] --> P1["P1 Backend Core"]
    P1 --> P2["P2 App Foundation"]
    P2 --> P3["P3 Authenticator Core"]
    P2 --> P4["P4 Push Approval"]
    P3 --> P5["P5 Backup and Recovery"]
    P4 --> P5
    P4 --> P6["P6 Web Admin"]
    P5 --> P7["P7 Security Hardening"]
    P6 --> P7
    P7 --> P8["P8 Testing and Store Release"]
    P8 -.-> P9["P9 Future: App Integration"]
```

Indicative total to public release: **~5–6 months** with the assumed team (phases overlap).

### 12.2 MVP feature list

| # | MVP feature | Phase |
|---|---|---|
| 1 | Android + iOS app from one codebase | 2 |
| 2 | Local mode (no account) authenticator | 3 |
| 3 | QR scan + manual entry, TOTP/HOTP codes offline | 3 |
| 4 | App lock with biometrics/PIN | 2 |
| 5 | OneAuth account: invite, password, email OTP | 1–2 |
| 6 | Hardware-bound device registration | 2 |
| 7 | Push approval with number matching (web admin login + new device) | 4 |
| 8 | E2E encrypted backup + cross-platform restore | 5 |
| 9 | Recovery codes + lost-device flow + remote device removal | 5 |
| 10 | Small web admin for superadmin (users, devices, audit, policies) | 6 |
| 11 | Rate limiting, audit logs, refresh token rotation | 1 |
| 12 | Force-update + basic attestation (monitor mode) | 7 |

**Not in MVP:** passkeys, SMS OTP, Google Authenticator import, smartwatch/widgets, organizations, OIDC SSO, Verify API, Correm app integration.

---

## 13. Risks and Challenges

| # | Risk | Impact | Likelihood | Mitigation **[R]** |
|---|---|---|---|---|
| 1 | Security bug in an authenticator exposes users' 2FA secrets | Very high | Medium | Secrets only on phone + E2E backups, MASVS review, external pen test |
| 2 | Custom native key module bugs (two platforms) | High | Medium | Small, audited module; Phase 0 spike; real-device tests |
| 3 | `@expo/app-integrity` is alpha with breaking changes **[V]** [R60] | Medium | High | Pin version, wrap behind interface, monitor mode first |
| 4 | Push delivery delays (battery savers, iOS limits) | Medium | High | Pull-based pending list, TOTP fallback, clear UX |
| 5 | Users lose phone **and** backup passphrase | High (for that user) | Medium | Strong onboarding warnings, recovery codes, reminders to test backup |
| 6 | Account recovery abused via social engineering | High | Medium | Recovery codes first, assisted recovery with delay + notifications |
| 7 | App Store / Play review rejection or delay | Medium | Medium | Follow guidelines, privacy labels, review buffer |
| 8 | Malicious OTA update | Very high | Low | OTA disabled or code-signed **[V]** [R63] |
| 9 | Low-end Android performance (KDF, crypto) | Medium | Medium | Benchmark in Phase 0; tune KDF parameters per device class |
| 10 | Device clock drift breaks codes | Low | Medium | Drift warning, server time check |
| 11 | Team new to mobile security | High | Medium | Training on MASVS/MASTG, security review per PR on crypto code |
| 12 | Superadmin scope undefined | Medium | High | Minimal set now (Section 4.11), finalise before Phase 6 |
| 13 | Future integration needs redesign | Medium | Low | Reserved IDs, issuer, key service, challenge API (Section 10) |
| 14 | Store and push accounts owned by individuals | Medium | Medium | Use company-owned Apple/Google/Firebase accounts from day one |

---

## 14. Final Recommendations

1. **Build OneAuth v2 as a React Native + Expo app** (TypeScript, dev builds), with one small native module for Secure Enclave / Android Keystore keys.
2. **Keep TOTP secrets on the phone.** The server stores only end-to-end encrypted backups it cannot read.
3. **Push approvals must use number matching**, signed by a hardware-bound device key, with a pull-based fallback.
4. **Backend:** Node.js LTS + NestJS + PostgreSQL + Valkey/Redis + BullMQ; direct FCM/APNs; modular monolith.
5. **Web admin:** small React app; superadmin login = password + phone approval; finalise superadmin scope before Phase 6.
6. **Security baseline:** OWASP MASVS (all categories) for the app, ASVS 5.0 L2 for backend, NIST SP 800-63B-4 rules; external pen test before public release.
7. **Release safely:** company-owned store accounts, staged rollouts, force-update support, OTA off or code-signed.
8. **Run Phase 0 first** (2 weeks) to prove hardware keys, push, attestation and TOTP on real devices.
9. **Leave the door open:** fix `auth.correm.com` as the permanent API/issuer domain, keep the key service and generic challenge API, and plan integration as Option A → B → C (Section 10).

---

## 15. References

### 15.1 Sources

Links R1–R57 accessed 4 December 2026; R58–R71 accessed 7 December 2026.

**Authenticator apps**
- [R1] Google Account Help – Get verification codes with Google Authenticator: https://support.google.com/accounts/answer/1066447
- [R2] Google Security Blog – Google Authenticator now supports Google Account synchronization (Apr 2023): https://security.googleblog.com/2023/04/google-authenticator-now-supports.html
- [R3] Google Authenticator Key URI Format: https://github.com/google/google-authenticator/wiki/Key-Uri-Format
- [R4] RFC 6238 – TOTP: https://www.rfc-editor.org/rfc/rfc6238
- [R5] RFC 4226 – HOTP: https://www.rfc-editor.org/rfc/rfc4226
- [R6] Microsoft Support – Changes to Microsoft Authenticator autofill: https://support.microsoft.com/en-us/authenticator/changes-to-microsoft-authenticator-autofill
- [R7] Microsoft Learn – Authenticator app authentication method: https://learn.microsoft.com/entra/identity/authentication/concept-authentication-authenticator-app
- [R8] Microsoft Learn – Number matching in MFA push notifications: https://learn.microsoft.com/entra/identity/authentication/how-to-mfa-number-match

**Identity providers**
- [R9] Microsoft Learn – Entra authentication methods overview: https://learn.microsoft.com/entra/identity/authentication/overview-authentication
- [R10] Microsoft Learn – Conditional Access authentication strength: https://learn.microsoft.com/entra/identity/authentication/concept-authentication-strengths
- [R11] Microsoft Learn – Configurable token lifetimes: https://learn.microsoft.com/entra/identity-platform/configurable-token-lifetimes
- [R12] Microsoft Learn – Refresh tokens in the Microsoft identity platform: https://learn.microsoft.com/entra/identity-platform/refresh-tokens
- [R13] Microsoft Learn – Continuous access evaluation for Microsoft 365: https://learn.microsoft.com/en-us/defender-office-365/zero-trust-continuous-access-evaluation-microsoft-365
- [R14] Microsoft Learn – Conditional Access session lifetime: https://learn.microsoft.com/entra/identity/conditional-access/concept-session-lifetime
- [R15] Auth0 Docs – Refresh Token Rotation: https://auth0.com/docs/secure/tokens/refresh-tokens/refresh-token-rotation
- [R16] Auth0 Docs – Configure Refresh Token Rotation: https://auth0.com/docs/secure/tokens/refresh-tokens/configure-refresh-token-rotation
- [R17] Auth0 Docs – Attack Protection: https://auth0.com/docs/attack-protection and Breached Password Detection: https://auth0.com/docs/secure/attack-protection/breached-password-detection
- [R18] Auth0 Docs – Back-Channel Logout: https://auth0.com/docs/authenticate/login/logout/back-channel-logout
- [R19] Okta – Customer Identity (powered by Auth0): https://www.okta.com/en-in/products/authentication-customer-identity/ and Organizations: https://www.okta.com/products/organizations
- [R20] Firebase Docs – Firebase Authentication: https://firebase.google.com/docs/auth
- [R21] Firebase Docs – Manage User Sessions: https://firebase.google.com/docs/auth/admin/manage-sessions
- [R22] Firebase Docs – Manage Session Cookies: https://firebase.google.com/docs/auth/admin/manage-cookies
- [R23] Google Cloud – Differences between Identity Platform and Firebase Authentication: https://cloud.google.com/identity-platform/docs/product-comparison
- [R24] Keycloak – Server Administration Guide: https://www.keycloak.org/docs/latest/server_admin/index.html
- [R25] Keycloak 26.0.0 release notes (Organizations supported, persistent sessions): https://www.keycloak.org/2024/10/keycloak-2600-released
- [R26] Keycloak 26.4.0 release (passkeys, FAPI 2): https://www.keycloak.org/2025/09/keycloak-2640-released
- [R27] Keycloak 26.8.0 release (Oct 2026): https://www.keycloak.org/2026/10/keycloak-2680-released.html
- [R28] Keycloak latest release notes (26.7 SCIM preview): https://www.keycloak.org/docs/latest/release_notes/index
- [R29] Okta Developer – Policies: https://developer.okta.com/docs/concepts/policies
- [R30] Okta Developer – Configure a global session policy and app sign-in policies: https://developer.okta.com/docs/guides/configure-signon-policy/main
- [R31] Okta Help – Global session policy for Okta FastPass: https://help.okta.com/oie/en-us/content/topics/identity-engine/devices/fp/fp-osop.htm
- [R32] Okta – Universal Directory: https://www.okta.com/sg/platform/directories and Workforce Identity: https://www.okta.com/sg/workforce-identity/

**Standards**
- [R33] RFC 9700 – OAuth 2.0 Security Best Current Practice (BCP 240, Jan 2025): https://www.rfc-editor.org/rfc/rfc9700
- [R34] The OAuth 2.1 Authorization Framework (Internet-Draft): https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/
- [R35] RFC 10017 – OAuth 2.0 for Browser-Based Applications (BCP, Aug 2026): https://www.rfc-editor.org/rfc/rfc10017
- [R36] OpenID Connect Core 1.0: https://openid.net/specs/openid-connect-core-1_0.html
- [R37] OpenID Connect Back-Channel Logout 1.0: https://openid.net/specs/openid-connect-backchannel-1_0.html (RP-Initiated Logout: https://openid.net/specs/openid-connect-rpinitiated-1_0.html)
- [R38] RFC 6749 (OAuth 2.0): https://www.rfc-editor.org/rfc/rfc6749 · RFC 7636 (PKCE): https://www.rfc-editor.org/rfc/rfc7636 · RFC 7519 (JWT): https://www.rfc-editor.org/rfc/rfc7519 · RFC 9068 (JWT access tokens): https://www.rfc-editor.org/rfc/rfc9068 · RFC 7009 (Revocation): https://www.rfc-editor.org/rfc/rfc7009 · RFC 7662 (Introspection): https://www.rfc-editor.org/rfc/rfc7662
- [R39] OASIS SAML 2.0: https://docs.oasis-open.org/security/saml/v2.0/
- [R40] W3C Web Authentication (WebAuthn) Level 3: https://www.w3.org/TR/webauthn-3/
- [R41] NIST SP 800-63B-4 (Final, July 2025): https://pages.nist.gov/800-63-4/sp800-63b.html · Authenticators: https://pages.nist.gov/800-63-4/sp800-63b/authenticators · AALs: https://pages.nist.gov/800-63-4/sp800-63b/aal · CSRC page: https://csrc.nist.gov/pubs/sp/800/63/b/4/final

**OWASP**
- [R42] OWASP ASVS 5.0: https://owasp.org/www-project-application-security-verification-standard/ · GitHub: https://github.com/OWASP/ASVS
- [R43] OWASP Authentication Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html
- [R44] OWASP Password Storage Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- [R45] OWASP Session Management Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- [R46] OWASP CSRF Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html · XSS Prevention: https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html · MFA: https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html · Forgot Password: https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html
- [R47] NIST SP 800-63B-4 Session Management: https://pages.nist.gov/800-63-4/sp800-63b/session

**Libraries and platform**
- [R48] `oidc-provider` (panva): https://github.com/panva/node-oidc-provider · npm: https://www.npmjs.com/package/oidc-provider
- [R49] `otplib`: https://github.com/yeojz/otplib
- [R50] SimpleWebAuthn server docs: https://simplewebauthn.dev/docs/packages/server
- [R51] Node.js Releases: https://nodejs.org/en/about/releases/
- [R52] NestJS migration guide (v11, Express 5 default): https://docs.nestjs.com/migration-guide
- [R53] Express 5.1.0 default on npm + LTS timeline: https://expressjs.com/fr/blog/2025-03-31-v5-1-latest-release
- [R54] Redis AGPLv3 announcement: https://redis.io/blog/agplv3/ · Valkey: https://valkey.io
- [R55] BullMQ docs: https://docs.bullmq.io · Redis + BullMQ guide: https://redis.io/docs/latest/integrate/bullmq/
- [R56] TRAI DLT registration for SMS in India (provider docs): https://www.plivo.com/docs/sms/concepts/dlt-registration-process · https://support.exotel.com/support/solutions/articles/3000096504
- [R57] MDN – Secure cookie configuration: https://developer.mozilla.org/en-US/docs/Web/Security/Practical_implementation_guides/Cookies

**Mobile platform and tooling (added in v2.0)**
- [R58] Expo SDK 58 changelog (15 Oct 2026): https://expo.dev/changelog/sdk-58 · SDK 58 beta (React Native 0.88): https://expo.dev/changelog/sdk-58-beta
- [R59] Expo SecureStore: https://docs.expo.dev/versions/latest/sdk/securestore/
- [R60] Expo AppIntegrity (Play Integrity + App Attest): https://docs.expo.dev/versions/latest/sdk/app-integrity/ · Expo blog: https://expo.dev/blog/expo-app-integrity
- [R61] Expo – Send notifications with FCM and APNs: https://docs.expo.dev/push-notifications/sending-notifications-custom/ · Push FAQ: https://docs.expo.dev/push-notifications/faq/
- [R62] Expo Camera (barcode/QR scanning): https://docs.expo.dev/versions/latest/sdk/camera/
- [R63] EAS Update end-to-end code signing: https://docs.expo.dev/eas-update/code-signing/
- [R64] Apple – Protecting keys with the Secure Enclave: https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave
- [R65] Android Keystore system: https://developer.android.com/privacy-and-security/keystore · Key attestation: https://source.android.com/docs/security/features/keystore/attestation
- [R66] OWASP MASVS: https://mas.owasp.org/MASVS/ · GitHub: https://github.com/OWASP/masvs · Version summary: https://www.appknox.com/cyber-security-jargons/masvs
- [R67] Microsoft Support – Back up / restore in Microsoft Authenticator: https://support.microsoft.com/en-us/account-billing/bb939936-7a8d-4e88-bc43-49bc1a700a40 · https://support.microsoft.com/en-GB/authenticator/restore-account-credentials-from-microsoft-authenticator · How it works: https://techcommunity.microsoft.com/blog/microsoft-entra-blog/how-it-works-backup-and-restore-for-microsoft-authenticator/1006678
- [R68] Apple Developer Program fees: https://developer.apple.com/programs/whats-included/ · Google Play registration fee (third-party summary): https://www.choicely.com/tutorials/how-much-does-it-cost-to-publish-an-app
- [R69] Flutter vs React Native 2026 versions (third-party): https://foresightmobile.com/blog/flutter-vs-react-native-in-2024
- [R71] RFC 9449 – OAuth 2.0 Demonstrating Proof of Possession (DPoP): https://www.rfc-editor.org/rfc/rfc9449 · RFC 8252 – OAuth 2.0 for Native Apps: https://www.rfc-editor.org/rfc/rfc8252

### 15.2 What could not be verified in this research

| Topic | Status |
|---|---|
| React Native/Hermes compatibility of `otplib` v13 | Pure-JS crypto by design; confirm in Phase 0 |
| Libraries: `expo-local-authentication`, `expo-screen-capture`, Argon2 for React Native, Zustand, EAS Build/Submit details | Well-known, not re-checked (**[U]**) |
| Community React Native Secure Enclave/Keystore libraries | Exist but small; quality not audited – hence custom module recommendation |
| Exact iOS/Android flags for biometric-change invalidation, ATS, keyboard caching | Platform docs not re-checked |
| EAS Update code signing plan requirement | Only a third-party guide checked |
| Google Play fee | Third-party summaries (consistent); Apple fee from Apple's page |
| Flutter current version | Third-party source only |
| Google Authenticator export (migration QR) format | Not researched |
| Pricing of EAS, Firebase, email providers | Not researched |
| Superadmin feature scope | Open business decision |
