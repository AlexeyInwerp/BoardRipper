# Windows installer

The Inno Setup definition in this directory packages the existing Electron desktop
application together with its Go sidecar, built frontend, and bundled board
reference database.

Build prerequisites:
- Node.js 22
- Go 1.25
- Inno Setup 6

From the repository root, install frontend and desktop dependencies, run
`npm run build:win` in `desktop`, then compile
`installer/DTIT-Repair-AI.iss` with Inno Setup 6. The GitHub Actions workflow
`Windows Setup Installer` performs these steps and uploads the x64 installer.

The installer registers a normal Windows uninstaller and Start Menu shortcut.
It intentionally leaves the per-user Electron data directory intact when the
application is uninstalled.
