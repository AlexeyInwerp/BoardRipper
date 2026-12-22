# DTIT Repair AI licensing build configuration

The desktop client verifies signed license tokens with an **Ed25519 public key**. The matching private signing key belongs only on the license server.

## Windows desktop build variables

Set these variables in the build environment before running `npm run build:win` from `desktop/`:

- `DTIT_LICENSE_PUBLIC_KEY`: base64-encoded DER/SPKI Ed25519 public key.
- `DTIT_LICENSE_SERVER_URL`: HTTPS URL of the licensing service. HTTP is accepted only for loopback development endpoints.

The build script validates both values and writes a temporary `desktop/licensing-public-config.json` containing only the public key and server URL. That file is packaged into the app and removed from the source tree after packaging. The desktop runtime ignores environment overrides in packaged builds.

For GitHub Actions, configure:
- Repository **Actions secret** `DTIT_LICENSE_PUBLIC_KEY`.
- Repository **Actions variable** `DTIT_LICENSE_SERVER_URL`.

If neither value is supplied, the build remains possible but license activation is intentionally unavailable. Supplying only one value or an invalid key/URL fails the build.

## Server signing key

The license server must receive `DTIT_LICENSE_SIGNING_KEY` as a base64-encoded 64-byte Ed25519 private key through its protected runtime environment. Never put this value in the repository, desktop build variables, frontend, installer, or client configuration.

Generate the key pair in a controlled server environment and retain the private key in a secrets manager. Export only the DER/SPKI public key for `DTIT_LICENSE_PUBLIC_KEY`. Keep a protected backup and plan key rotation before production deployment.

## Local verification

From `desktop/`:

```powershell
node --test license-config.test.js license-token.test.js hardware-identity.test.js
```

From `src/backend/`:

```powershell
go test ./licensing -count=1
```

A successful CI build does not replace testing activation against the deployed HTTPS server and a physical Windows TPM.
