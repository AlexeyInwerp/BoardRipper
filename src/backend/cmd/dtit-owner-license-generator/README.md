# DTIT Owner License Generator

Windows portable command-line executable for creating activation keys in the
existing DTIT Repair AI license database.

## Build (Windows x64)

From `src/backend`:

```powershell
$env:GOOS = "windows"
$env:GOARCH = "amd64"
go build -trimpath -ldflags="-s -w" -o ..\..\release-artifacts\DTIT-Owner-License-Generator.exe .\cmd\dtit-owner-license-generator
```

## Usage

```powershell
.\DTIT-Owner-License-Generator.exe -db "C:\DTIT\LicenseServer\data\dtit-licenses.db" -plan professional -days 365 -devices 1
```

Optional controls:

- `-plan`: trial, standard, professional, enterprise, or a configured plan.
- `-days 0`: lifetime license.
- `-devices`: maximum device activations.
- `-count`: generate 1–100 keys.
- `-features`: explicit comma-separated feature IDs.

The generator stores only a SHA-256 hash of each activation key. The plaintext
key is displayed once and must be copied into the owner's protected records.

## Security and deployment notes

- Run only under the dedicated Windows Owner account.
- Keep the executable and license database in directories whose NTFS ACL grants
  access only to the Owner and the license-server service identity.
- Do not place the database in a shared customer folder or network share.
- This initial CLI build does not implement a separate application password or
  DPAPI owner-vault unlock. NTFS account ACLs are therefore a required control,
  not an optional hardening step.
- This tool does not generate or export Ed25519 signing keys. The existing
  license server's Ed25519 signing key remains server-side and is not copied
  into this utility.
- Verify the database backup before issuing production keys.
