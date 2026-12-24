# DTIT Repair AI — Central LAN User Guide

## 1. Prepare the Server PC

1. Install **DTIT Central Server Setup** on the Main Windows PC.
2. From Start Menu, run **Initialize DTIT License Server**. It opens a graphical wizard, may request Windows UAC approval, and starts the License Server when provisioning succeeds.
3. The Central Server starts automatically after installation. Use the Start Menu controls only if you need to restart it.
4. Use **Export Central Server Certificate** and **Export License Server Certificate** to export the public `.crt` files.
5. Open the administration site using **Open Central Server Manager**.

## 2. Trust certificates on each Client PC

1. Copy only `central-server.crt` and `license-server.crt` from the Server PC.
2. Compare each SHA-256 fingerprint with the value shown on the Server PC using a separate trusted channel.
3. Install **DTIT AI REPAIR Client Setup**.
4. Start Menu → **Trust DTIT Central Server Certificate**; select `central-server.crt`.
5. Start Menu → **Trust DTIT License Server Certificate**; select `license-server.crt`.
6. Approve trust only if the complete fingerprint matches.

Never copy `central-server.key`, `license-server-tls.key`, or `signing-private.key` to a client.

## 3. Create the first Super Admin

1. On the Server PC, open **Central Server Manager**.
2. On first run, the launcher displays the one-time bootstrap token. Select **Copy setup token**.
3. Paste the token into the first-run setup page.
4. Enter one Super Admin username and a password of at least 12 characters.
5. Select **Create Super Admin account** and sign in.

Initial setup does not require four or five regular users. Create regular users later from the Administration panel.

## 4. Manage configurable multiuser access

After signing in as Super Admin, open **Administration**.

- **Accounts:** create users, enable/disable accounts, and reset passwords.
- **Custom roles & permissions:** create roles, edit permissions on existing custom roles, and assign roles to users.
- **Vault file & folder permissions:** configure read, upload, download, modify, delete, and manage access for a user or role.
- **Activity audit:** view and filter events by username, action, source IP, and result.
- **Vault folder management:** create, move, and delete folders in the server Vault.

Permissions are enforced by the Go server middleware and handlers. Hiding a UI control is not treated as access control.

## 5. Server addresses

If the Server PC Windows computer name is `MAX`:

- Central Server: `https://MAX:8787`
- License Server: `https://MAX:8788`

The License Server connection test uses `/health`. Central Server health is `/api/health`. A 404 from the root `/` path does not by itself mean the service is down.

If an existing certificate does not contain the current LAN IP in its SAN, use the certificate DNS hostname instead of the numeric IP. Use an IP address only when that exact IP is present in the certificate SAN.

## 6. Backup and Restore

From the Server PC Start Menu:

- **Backup Central Server:** choose a destination. The backup workflow verifies the archive by extracting it and rechecking the manifest hashes, then confirms server restart health.
- **Restore Central Server:** choose a backup ZIP and confirm the destructive operation. The workflow validates the manifest and file hashes, retains the previous data directory, starts the restored server, and checks HTTPS health. If the new data fails to start, it attempts to roll back to the previous data.

Keep backups on a separate secure disk/location. Confirm the selected archive before restoring.

## 7. License and key protection

- Do not replace an active Professional Offline License merely to test server connectivity.
- Do not casually delete `dtit-licenses.db`, `signing-private.key`, `signing-public.der.b64`, `license-server-tls.key`, or Central Vault data.
- TLS and signing private keys remain on the Server PC only.
- Do not expose the server to the public internet or configure router port forwarding.

## 8. Release verification

A successful CI build and installer compilation do not replace Windows 10/11 runtime commissioning. Before production use, test server/client connectivity, certificate trust, backup/restore rollback, account permissions, session revocation, and preservation of existing license data on real Windows PCs.
