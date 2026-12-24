# DTIT Owner License Generator — Initial Build

The owner utility is a separate Windows x64 executable. It writes activation-key
hashes directly into the existing license server SQLite database, using the
same `licensing.Store.CreateLicense` implementation as the existing admin tool.
The database schema and activation endpoint remain unchanged.

## Security boundary

The utility does not contain the Ed25519 signing private key. The license server
continues signing activation tokens. The generator stores only a SHA-256 hash
of the activation key, matching the server's activation lookup contract.

This initial build relies on Windows account separation and NTFS ACLs. It is
not yet a hardened Owner vault: application-level password unlock, DPAPI
protection of an owner credential, signed executable distribution, and a
dedicated GUI remain outstanding. Do not distribute this initial build or use
it as the sole production control until those items are completed and tested.

## Build

Run `src/backend/cmd/dtit-owner-license-generator/build-windows.ps1` on a
Windows 10/11 x64 machine with the Go toolchain installed.

## Validation

From `src/backend` run:

```powershell
go test ./licensing -count=1
go test ./cmd/dtit-owner-license-generator -count=1
```

Then use a disposable copy of the license database, generate one test key,
and activate it against a local test license server. Never test against the
production database.
