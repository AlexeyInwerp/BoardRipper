# DTIT Repair AI — L9 Security Audit & Release Gate

**Audit baseline:** L8 branch commit `d32c21b0bcea3d8c50325600fdf6c3e6b9f8adab`  
**Scope:** source-level review of hybrid licensing, local token storage, TPM identity, trial state, Electron security configuration, backend exposure, feature permissions and Windows packaging.  
**Status:** IN PROGRESS — this document records source observations, not a passed production certification.

## Release decision

**NO-GO pending remediation and validation.** Do not publish or promote a production installer until every Critical/High finding is closed, all automated CI stages pass on the exact release commit, and Windows 10/11 hardware commissioning is recorded.

## Findings

### L9-F01 — Chromium sandbox disabled on Windows
- **Severity:** HIGH
- **Evidence:** `desktop/main.js` appends Chromium's `no-sandbox` command-line switch on every Windows launch. It also disables the GPU sandbox.
- **Impact:** Disabling the Chromium sandbox removes an important renderer isolation boundary. Context isolation and disabled Node integration are positive controls but do not replace the Chromium sandbox.
- **Remediation committed on L9 branch:** removed both global `no-sandbox` and `disable-gpu-sandbox` switches; explicitly set `sandbox: true` for main and PDF pop-out BrowserWindows; added `desktop/electron-security-config.test.js` to guard this configuration.
- **Status:** REMEDIATED IN SOURCE — pending Windows CI and packaged-runtime verification.
- **Verification:** inspect effective Chromium command line in packaged build; confirm sandbox enabled for main and pop-out renderers; execute renderer crash and PDF pop-out regression tests.

### L9-F02 — Trial anti-reset control not proven in desktop path
- **Severity:** HIGH
- **Evidence:** confirmed source inspection: `desktop/main.js` does not call `/v1/trial/register`; `licensing:get-trial-status` reads only the local `trialEngine.getStatus()`. The server exposes `POST /v1/trial/register`, but the desktop first-run path does not use it. The local trial-engine comments explicitly state that server registration is required to prevent profile-reset/reinstall trial renewal.
- **Impact:** A local profile reset or reinstall may obtain another local trial if server-side device registration is not part of the activation/trial decision path.
- **Required action:** Trace the shipped desktop first-run path. Integrate server registration and verify its signed response if absent; fail closed when production registration is required but unavailable. Preserve an explicit offline policy rather than silently granting a fresh trial.
- **Verification:** repeat registration using same TPM public key after deleting local app data; server must return the existing registration and original expiry.

### L9-F03 — Backend API authorization is feature-only, not user authentication
- **Severity:** HIGH for legacy/container network exposure; mitigated in Central LAN source
- **Evidence:** The Windows Central LAN server path enables `centralauth` middleware at the API boundary. It validates session tokens, applies server-side role permissions and Vault ACLs, and audits administrative actions. The desktop sidecar remains intended to bind to loopback. The legacy/container deployment path without `CENTRAL_SERVER_MODE=1` retains documented trusted-LAN API behavior.
- **Impact:** Central LAN users are authenticated and permission-checked in source. Legacy/container deployments remain unsuitable for untrusted/shared networks unless isolated by VPN/firewall. Packaged desktop sidecar binding and all API paths still require runtime verification.
- **Required action:** Verify Central LAN middleware coverage on every API route, direct API bypass tests, packaged desktop loopback binding, and firewall posture. Keep legacy/container exposure restricted to a trusted isolated network until separately remediated.
- **Verification:** Go middleware tests cover unauthenticated denial, default-deny permissions, explicit Vault download permission, and Super Admin role management. Windows runtime and LAN isolation tests remain pending.

### L9-F04 — Windows code-signing and installer trust not established
- **Severity:** HIGH for public distribution
- **Evidence:** `desktop/build-win.mjs` describes code signing as optional; Windows workflow packages portable ZIP and Inno Setup installer but does not demonstrate a trusted Authenticode signature or timestamp.
- **Impact:** Windows SmartScreen/publisher trust is not established and executable integrity is harder for customers to verify.
- **Required action:** Decide the production publisher certificate and signing process; sign the EXE and installer, timestamp signatures, and verify signatures after packaging. If signing is intentionally deferred, mark the build as an unsigned internal/test build and do not label it production-ready.
- **Verification:** `Get-AuthenticodeSignature` returns Valid with the expected publisher on both artifacts.

### L9-F05 — L8 CI result and PR integration not yet accepted
- **Severity:** RELEASE BLOCKER
- **Evidence:** At audit start, Windows CI run #138 was still in progress; prior L8 runs included cancelled jobs. The L8 PR is draft and must not be treated as merged/accepted.
- **Required action:** Obtain a successful run for the exact final L8 commit, inspect every step and uploaded artifact, then perform L9 on top of that accepted commit. Never infer success from a queued or in-progress workflow.
- **Verification:** backend tests, frontend tests, desktop tests, TypeScript build, portable package, installer and artifact verification all pass on the exact SHA.

## Positive controls observed

- License tokens use Ed25519 signature verification and bind product/device claims.
- Feature claims reject missing, unknown and duplicate feature IDs.
- License/trial local state uses Electron `safeStorage` and fails closed when secure storage is unavailable or state is corrupt.
- TPM identity uses the Microsoft Platform Crypto Provider with a non-exportable P-256 signing key; server verifies the P-1363 signature format.
- Electron BrowserWindows set `contextIsolation: true` and `nodeIntegration: false`.
- License server defaults to loopback and configures HTTP server timeouts.
- Desktop backend comments and sidecar configuration indicate loopback binding; this must be verified in packaged integration tests.

## Required automated test matrix

| Area | Required cases | Gate |
|---|---|---|
| License token | wrong signature, wrong product/device, expired token, malformed claims, duplicate/unknown features | All pass |
| Offline grace | online activation, within grace, grace boundary, beyond grace, clock rollback | All pass |
| Local storage | DPAPI unavailable, corrupt ciphertext, partial write, restart persistence | All pass |
| TPM | TPM present, absent, disabled, permission denied, key persistence, challenge replay | All pass |
| Trial | first run, repeat registration after profile reset, expiry, rollback, server unavailable | All pass |
| Permissions | each plan × each feature; direct API bypass; unknown route; restart after activation | All pass |
| Electron | sandbox, navigation allowlist, pop-outs, preload API surface, renderer crash | All pass |
| Backend | loopback bind, CSRF/security headers, unauthenticated LAN exposure documented/blocked | All pass |
| Windows | Windows 10 and 11 x64 clean install, upgrade, uninstall, non-admin install/runtime, offline launch | All pass |
| Artifacts | ZIP contents, installer contents, hashes, Authenticode signatures, version metadata | All pass |

## Release artifacts and evidence

Before L9 can be marked complete, attach:
1. Exact source commit SHA and successful CI run URL.
2. Windows 10 and Windows 11 test records, including TPM and DPAPI status.
3. Authenticode verification output or an explicit unsigned internal-build classification.
4. Portable ZIP and installer SHA-256 hashes.
5. License/permission regression report and backend security test report.
6. Updated user manual, installation guide, recovery/uninstall instructions and release checklist.

## Sign-off

- [ ] Critical/High findings closed or explicitly risk-accepted by product owner.
- [ ] Exact-commit CI fully green.
- [ ] Windows 10 x64 commissioning passed.
- [ ] Windows 11 x64 commissioning passed.
- [ ] TPM/DPAPI validation passed on real hardware.
- [ ] License server production HTTPS and secret handling verified.
- [ ] Installer and portable artifacts verified and signed (or clearly classified unsigned).
- [ ] User manual and release package complete.

**Final status: NO-GO until all release gates are satisfied.**

**Latest L9 source changes:** Electron sandbox hardening and a static regression test are committed in the L9 branch. Server-backed trial registration remains a confirmed HIGH finding and is not yet remediated.


## Latest exact-commit CI evidence (2026-12-24)

- Commit: `59402176d4b4614e96902115674cd5f83970bcd4`.
- Workflow run #234: https://github.com/digitaltestkolkata/DTIT_BoardRipper/actions/runs/51576446079 — conclusion `success`.
- Frontend typecheck/Vite build, Go backend tests, and Windows server/client installer job all passed. The Windows job also passed desktop unit tests, PowerShell syntax parsing, Inno Setup compilation, required output checks, SHA-256 manifest generation, and artifact upload.
- Artifact: `DTIT-Central-LAN-Windows-x64`, SHA-256 `05d7e3190deb372b514769b2f5a804b00318c94d99fe55218a2fa2be2a70e6f9`.

**Interpretation:** the exact commit has a successful automated CI/package build. This does not close L9-F02 (desktop trial registration is still absent from `desktop/main.js`), L9-F04 (Authenticode signing is not established), or the physical Windows 10/11, TPM/DPAPI, LAN, backup/restore, and installer lifecycle acceptance tests. Production release remains **NO-GO** until those gates have evidence.
