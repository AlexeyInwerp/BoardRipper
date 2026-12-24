# DTIT Repair AI — Configurable Multiuser and GUI Delivery

Branch: `feature/dtit-central-lan-p0`
Implementation status: **SOURCE CHANGES COMMITTED — CI/runtime verification pending**

## User-facing decisions

- First-run setup creates one protected Super Admin account only.
- Regular accounts are added later from the Central Administration panel; no fixed five-account ceiling is used.
- The Super Admin panel already exposes user creation, enable/disable, password reset, custom roles, permission assignment, Vault ACLs, folder management, and activity audit.
- The Go middleware remains the authority for session authentication, role/permission checks, feature entitlements, and audit recording. Hiding a control in the UI is not treated as security enforcement.
- The existing product-license token and Central account/session store remain separate systems.

## Source changes in this iteration

1. `src/backend/centralauth/auth.go`
   - Setup is complete when the Super Admin exists.
   - Bootstrap requires exactly one Super Admin and allows zero or more initial regular users.
   - No exact-five account check remains.
2. `src/backend/centralauth/auth_test.go`
   - Added coverage for Super-Admin-only bootstrap followed by dynamic user creation.
   - Existing five-account bootstrap remains covered as a supported optional setup shape.
3. `src/frontend/src/components/CentralAuthGate.tsx`
   - First-run wizard creates only the Super Admin.
   - The login view confirms successful setup and explains where to add users.
4. `scripts/license-server/*-Certificate-UI.ps1`
   - Added graphical public-certificate export and fingerprint-confirmed Current User trust workflows.
   - The import UI refuses private-key files, non-self-signed certificates, expired/not-yet-valid certificates, certificates without SAN, and certificates without Server Authentication EKU.
5. `installer/central-server.iss` and `installer/central-client.iss`
   - Added Start Menu entries for certificate export and client trust UI.
6. `Initialize-DTIT-License-Server.ps1`
   - New certificate creation includes the detected preferred LAN IPv4 as an IP SAN when available. Existing certificate/key files are never silently overwritten.

## Verification still required

- Go tests, frontend typecheck/build, desktop tests, PowerShell parser validation, Inno Setup compile, and artifact upload on the exact latest commit.
- Windows 10 and Windows 11 runtime validation of the GUI certificate trust workflow and License Server HTTPS connection.
- Confirm `https://MAX:8788/health` returns HTTP 200 after the public certificate is trusted; root `/` returning 404 is expected and is not the health endpoint.
- Verify Super Admin and regular-user direct API access, role changes, session revocation, and Vault ACL enforcement against the installed server.
- Verify existing `dtit-licenses.db`, `signing-private.key`, `signing-public.der.b64`, `license-server-tls.key`, and offline Professional license remain unchanged through upgrade.

The CI workflow uses a latest-revision release concurrency group so stale queued builds are cancelled when a newer source revision is pushed.

## Release rule

A successful CI package is a build artifact, not proof of Windows LAN commissioning. Do not mark production release complete until the runtime and data-preservation checks above are recorded.
