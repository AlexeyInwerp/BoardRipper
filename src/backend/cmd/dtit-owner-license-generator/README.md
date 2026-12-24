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

## Offline signed license mode (no server or database)

Build the same Owner Generator EXE as above. First, generate an Ed25519 signing
key pair on the Owner's trusted Windows PC:

```powershell
.\DTIT-Owner-License-Generator.exe -generate-signing-key -private-out "C:\DTIT\OwnerKeys\dtit-ed25519-private.key" -public-out "C:\DTIT\OwnerKeys\dtit-ed25519-public.der.b64"
```

Keep the private key outside the repository, installer, shared folders and
customer PCs. On Windows, restrict its NTFS ACL immediately after CLI key
creation (the GUI key-generation button applies this restriction automatically):

```powershell
icacls "C:\\DTIT\\OwnerKeys\\dtit-ed25519-private.key" /inheritance:r
icacls "C:\\DTIT\\OwnerKeys\\dtit-ed25519-private.key" /grant:r "$($env:USERNAME):(F)"
```

Back it up securely. The public key file contains Base64 DER/SPKI and is the
value to provide as `DTIT_LICENSE_PUBLIC_KEY` when building the customer
application. A public key alone is safe to distribute.

Issue one license bound to the customer's 64-character Device ID:

```powershell
.\DTIT-Owner-License-Generator.exe -offline -signing-key "C:\DTIT\OwnerKeys\dtit-ed25519-private.key" -output "C:\DTIT\Issued\Customer-001.dtitlic" -fingerprint "PASTE_64_HEX_DEVICE_ID" -plan professional -days 365
```

The generated `.dtitlic` file is signed, contains the plan/features/expiry and
installation fingerprint, and can be imported in DTIT Repair AI using
**License & Activation → Import offline .dtitlic**. No server, internet
connection or license database is used for this issuance/import path.

For a lifetime license use `-days 0`. The Owner Generator refuses to overwrite
existing key/license files. The desktop verifies the Ed25519 signature against
the public key embedded in the build and rejects another product, expired
license, malformed claims, invalid signature, or a different installation
fingerprint. Offline-issued licenses do not use the online 7-day grace window;
they remain valid until their signed expiry. Clock rollback detection remains
a local best-effort control and cannot provide the same tamper resistance as a
server.

Build the customer app with the public key only:

```powershell
$env:DTIT_LICENSE_PUBLIC_KEY = (Get-Content "C:\DTIT\OwnerKeys\dtit-ed25519-public.der.b64" -Raw).Trim()
Remove-Item Env:DTIT_LICENSE_SERVER_URL -ErrorAction SilentlyContinue
npm run build:win
```

Never set `DTIT_LICENSE_SIGNING_KEY` or copy the private key into a customer
build. The signing key is a high-value Owner secret. Anyone who obtains it can
issue licenses that the distributed application will trust.
