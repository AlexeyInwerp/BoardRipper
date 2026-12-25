# DTIT Repair AI

DTIT Repair AI is a DTIT-maintained fork of BoardRipper, a web-based PCB
boardview viewer for board-level repair. It retains the upstream project's
AGPL-3.0 licensing and attribution. This fork may be distributed commercially,
but recipients retain all rights granted by AGPL-3.0. See [NOTICE.md](NOTICE.md),
[CHANGES.md](CHANGES.md), [THIRD_PARTY.md](THIRD_PARTY.md), and [LICENSE](LICENSE).

![Boardview and PDF schematic side by side — instant cross-reference](docs/screenshots/01-board-pdf-lookup.png)

This README is the developer- and operator-facing companion: stack details,
deployment, build instructions, and license notes. Upstream BoardRipper
references and credits are retained where they describe the original project;
they are not DTIT-operated service or support endpoints.

> **Bring your own files.** BoardRipper is the viewer only — it does not ship with any boardview files, schematics, or PDFs. The bundled board database is reference metadata (board numbers and device models), no copyrighted content.

> **Discord:** <https://discord.gg/BYEkKTMNNY> — the RipperDoc server.
>
> You can request features and tools there, or on
> [GitHub](https://github.com/AlexeyInwerp/BoardRipper/issues/new/choose) — whichever you prefer.
> There is also a small repair community on the server.

## Run it in your browser — no install

Besides the Docker build there's a **lite build**: the full viewer/inspector running entirely client-side, no backend. Open your own boardview files and PDFs locally — nothing is uploaded, nothing is stored server-side. There's no shared library, board database, or self-update (those need the backend), but all rendering, inspection, net-highlight, multi-layer, themes, and PDF viewing work.

- **Open it now** — **<https://www.ripperdoc.de/boardripper/web/>**. Runs in the browser; installable as an offline PWA. An **Offline copy** button (top-right) downloads the single-file build.
- **Offline single file** — **[boardripper-lite.html](https://www.ripperdoc.de/boardripper/web/boardripper-lite.html)** (~7 MB). Save it and open it from any browser — fully offline, no server, no internet. Copy it to a USB stick for the bench.

Same codebase as the Docker build — `npm run build:lite` / `npm run build:offline` in `src/frontend/`. See [src/frontend/LITE_BUILD.md](src/frontend/LITE_BUILD.md).

## Features

- **GPU-accelerated rendering** — PixiJS v8 / WebGL, 10,000+ components at 60 fps on a modern GPU. Bench-tested down to Intel HD 4000-era integrated graphics (10–30 fps).
- **Fifteen board formats** — see table below. Both `.cad` and `.brd` are shared extensions; BoardRipper sniffs file content to pick the right parser.
- **PDF schematic, in sync** — pan, zoom, text search, bookmarks, night mode. Right-click a net on the board to search it in the schematic.
- **Multi-board tabs** — open several boards at once, switch between them.
- **Multi-layer support** — show/hide top, bottom, and inner layers independently. Butterfly mode shows top and bottom side by side.
- **Net highlight** — click a pin and the whole net lights up across the board. Chain-adjacent mode walks through neighbouring nets too.
- **VRAM marking decoder** — type what a graphics-memory chip prints (a Micron code like `D8BGX`, a Samsung or SK hynix part number, `?` for a character you cannot read) and get the part, memory type, capacity per chip, speed grade and the total for the number of chips on the board. 349 markings of five manufacturers; 91 of them list boards they were documented on.
- **Part comparison** — put one component's pinout next to the same chip on another open board, pin by pin. Where the net names differ, BoardRipper checks what each net actually touches and reads the naming conventions boards use — a pin marked unused, a rail written two ways — so a board that was only renamed does not read as a fault. Optionally marks the differing pins on the board itself.
- **Touch input** — pinch-zoom, drag-pan, tap to select. Usable on a tablet at the bench.
- **Customizable colors** — per-net rules by name pattern (e.g. `GND`, `VCC`, `PP*`), per-component-type fills (R / C / L / U / Q / D / J), per-layer colors, label / pin / outline tuning. Live preview before applying.
- **Multi-line search** — each line is an extra AND-filter, useful when a component carries value and voltage on separate label lines (`20uF` ⨯ `10V` ⨯ `C12*`).
- **Drag-and-drop import** — drop a board file or a folder onto the window and it loads. To persist drops across container restarts, mount a writable folder at `/library/incoming` (see Docker setup).
- **Board library** — scan folders, browse by board number or model. Filenames are auto-sorted; board numbers, manufacturers, and revisions are parsed automatically.
- **Board database with heuristics** — a bundled reference DB maps board numbers to manufacturer / ODM / laptop or phone model and groups boards by device.
- **PDF auto-link** — boards and their schematics get matched up automatically when both are present in the same library.
- **IndexedDB cache** — re-open without re-parsing.
- **Self-update** — one-click signed update from the toolbar. No GitHub token required; updates are signed with an offline Ed25519 key and verified by the running container before install.

![Multi-layer Allegro BRD with layer sidebar — toggle signal, power, and ground planes independently](docs/screenshots/03-multi-layer.png)

- **Panel system** — Dockview: dockable, floating, and popout-to-new-window panels.
  - Board viewer, with a sidebar for part info, layers, search, revisions, notes and the worklist
  - PDF Viewer
  - Library, History and Tools (calculators, VRAM marking decoder, part comparison, worklists)
  - Settings (live preview mockup, per-net color rules, label/pin/outline tuning)
  - Debug Panel (scoped log viewer, frame-time)
- **Electron desktop wrapper** — standalone macOS (universal + legacy) and Windows builds.

![Multiple boards of different formats open simultaneously in tabs — BVR, BRD, FZ, TVW, XZZ](docs/screenshots/02-format-support.png)

## Supported file formats

| Format | Extension(s) | Description | Spec |
|---|---|---|---|
| **BVR1** | `.bvr` / `.bv` | Tab-delimited boardview, coordinates ×1000 → mils | [BVR_FORMAT.md](docs/formats/BVR_FORMAT.md) |
| **BVR3** | `.bvr` / `.bv` | Keyword-value boardview, relative pin coordinates | [BVR_FORMAT.md](docs/formats/BVR_FORMAT.md) |
| **BRD** | `.brd` | Apple / Mac repair, bit-rotation obfuscated binary | [BRD_FORMAT.md](docs/formats/BRD_FORMAT.md) |
| **BDV** | `.brd` / `.bdv` | Plain-text boardview (BRDOUT / NETS / PARTS / PINS / NAILS) | [BDV_FORMAT.md](docs/formats/BDV_FORMAT.md) |
| **BDV ASC** | `.bdv` | Honhan / Tebo-ICT obfuscated multi-section ASC (line-key cipher) | [BDV_ASC_FORMAT.md](docs/formats/BDV_ASC_FORMAT.md) |
| **FZ** | `.fz` | ASUS, RC6-encrypted, zlib-compressed | [FZ_FORMAT.md](docs/formats/FZ_FORMAT.md) |
| **CAE** | `.cae` | ASRock PCBRepair Pro; same container and cipher as FZ, different key. Not yet verified against a real file | [FZ_FORMAT.md](docs/formats/FZ_FORMAT.md) |
| **GenCAD** | `.cad` | GenCAD 1.4 PCB interchange (text) | [CAD_FORMAT.md](docs/formats/CAD_FORMAT.md) |
| **Mentor Neutral** | `.cad` | Mentor Boardstation neutral file (Samsung / Quanta / Compal exports) | [MENTOR_NEUTRAL_FORMAT.md](docs/formats/MENTOR_NEUTRAL_FORMAT.md) |
| **XZZ** | `.pcb` | XZZ PCB, DES-encrypted boardview | [XZZ_FORMAT.md](docs/formats/XZZ_FORMAT.md) |
| **TVW** | `.tvw` | Teboview binary, multi-layer + traces + drill data | [TVW_FORMAT.md](docs/formats/TVW_FORMAT.md) |
| **Cadence Allegro BRD** | `.brd` | Cadence Allegro PCB binary, v16.x / v17.x / v18.x | [ALLEGRO_BRD_FORMAT.md](docs/formats/ALLEGRO_BRD_FORMAT.md) |
| ↳ Allegro v15.x | `.brd` | Same parser family, partial coverage, still in beta | [ALLEGRO_V15_FORMAT.md](docs/formats/ALLEGRO_V15_FORMAT.md) |
| **Altium PCB** | `.PcbDoc` / `.CMPcbDoc` / `.CSPcbDoc` | Altium Designer 6.0+, Circuit Maker / Circuit Studio; binary CFB + ASCII v5.0 | [ALTIUM_PCB_FORMAT.md](docs/formats/ALTIUM_PCB_FORMAT.md) |
| **KiCad** | `.kicad_pcb` | KiCad 4–9 board file: parts, pins, nets, outline with cutouts, tracks, vias, copper pours | [KICAD_PCB_FORMAT.md](docs/formats/KICAD_PCB_FORMAT.md) |
| **EAGLE** | `.brd` | Autodesk / CadSoft EAGLE 6.0+ XML board; parts resolved through library packages | [EAGLE_BRD_FORMAT.md](docs/formats/EAGLE_BRD_FORMAT.md) |

![Obscure CAD file with multiple boards stacked into one document — all outlines and components rendered correctly alongside the matching PDF](docs/screenshots/04-stacked-boards.png)

## Keyboard shortcuts

The full, always-current list lives in **Settings ▸ Input ▸ Keyboard Shortcuts** (and on the home-screen Getting Started card). The headline shortcuts:

| | |
|---|---|
| **Open board / PDF** | `⌘O` / `⌘P` (Mac) · `Ctrl+O` / `Ctrl+P` (Win/Linux) |
| **Find** (selection-aware) | `⌘F` / `Ctrl+F` — prefills PDF search with the selected component or net |
| **Pan board / PDF** | `W A S D` or `Alt+arrows` |
| **Rotate board** | `Q` / `E` (CCW / CW) or `⌘←` / `⌘→` |
| **Mirror board** | `⌘↑` / `Ctrl+↑` |
| **Flip layer** (top ↔ bottom) | `Space` |
| **Zoom in / out** | `Shift+W` / `Shift+S` (centred on canvas) |
| **Toggle Library sidebar** | `~` — the physical key left of `1` (`Backquote` / `IntlBackslash`); works on US, German, and most other layouts |
| **Jump board ↔ PDF** | `Tab` |
| **PDF page nav** | `PgUp` / `PgDn`, or `↑` / `↓` while a PDF panel is active and has no search matches (`Home` / `End` for first / last) |

The keyboard pan and zoom step sizes are configurable in **Settings ▸ Input ▸ Navigation ▸ Keyboard pan / zoom**. The right-click context menu adds a top-row icon strip with **Copy net / Copy part / Search net / Search part** (board) and **Copy / Search Web** (PDF text) — search opens Google in a new tab.

> **Layout note.** WSAD/QE/Shift+WS bind to the printed letter on your keyboard, so on AZERTY layouts the keys are physically Z/Q/S/D rather than the W/A/S/D positions — a layout-aware remapping is on the roadmap. The `~` library toggle is layout-independent.

## Stack

| Layer | Technology |
|---|---|
| Rendering | PixiJS v8 + pixi-viewport v6 (WebGL) |
| Frontend | React 19 + TypeScript + Vite 7 |
| Panels | Dockview v5 |
| Backend | Go (`net/http` stdlib) |
| Container | Docker multi-stage, scratch-based, ~28 MB image / ~14 MB compressed |
| Desktop | Electron (macOS universal + Windows) |
| Tests | Playwright (Chromium headless) |

## Quick start

BoardRipper is primarily a **server** you run on a NAS or host machine and access from any browser on your network. Standalone binaries and desktop Electron wrappers are available as alternatives.

### Docker (typical deployment)

```bash
docker compose up -d      # the checked-in compose file BUILDS the image from source (build: .)
# → http://localhost:8081
```

It mounts `./library`, which starts empty — put your board folders in there or edit the
`volumes:` block to mount them read-only (see Docker setup). On first visit the app asks to
index the library and offers automatic board↔PDF linking and the OpenBoardData download.

Or pull directly:

```bash
docker pull ghcr.io/alexeyinwerp/boardripper:latest
```

Mount your board-file folders under `/library` to expose them in the Library panel — see Docker Setup below.

### Build from source

```bash
git clone https://github.com/digitaltestkolkata/DTIT_BoardRipper.git
cd DTIT_BoardRipper

# Build the frontend bundle:
cd src/frontend && npm install && npm run build && cd ../..

# Run the Go server pointing at the built bundle (go.mod lives in src/backend):
cd src/backend
STATIC_DIR=../frontend/dist DATA_DIR=../../data LIBRARY_DIR=/path/to/boards go run .
# → http://localhost:8080
```

The released artifact is the Docker image (above) — no per-platform standalone binaries are published. If you need a portable binary, build the Go server with `cd src/backend && CGO_ENABLED=0 go build -o boardripper .` and ship it next to the `dist/` directory and a `STATIC_DIR=` env var. Set `LIBRARY_DIR` to the folder to index — without it the server indexes `DATA_DIR`. Set `BIND_HOST=127.0.0.1` to listen on this machine only (unset = every interface). Self-update only works in Docker (it needs the host's Docker socket).

### Development

```bash
# Frontend (hot reload)
cd src/frontend && npm install && npm run dev    # http://localhost:8082

# Backend (separate terminal) — the Vite dev proxy targets port 1336
cd src/backend && PORT=1336 go run .             # http://localhost:1336
```

## Docker setup

### docker-compose.yml

```yaml
services:
  boardripper:
    image: ghcr.io/alexeyinwerp/boardripper:latest    # the repo's own docker-compose.yml says `build: .` instead
    # The image ships USER 65532:65532 (distroless `nonroot`) so a hypothetical
    # RCE doesn't own your bind-mounted /data. The default `docker compose up`
    # flow creates ./data as root on Linux hosts (Docker daemon runs as root),
    # which UID 65532 can't then write — the container exits at databank.Open
    # with "unable to open database file". Override to root for the compose
    # path, matching what NASdeploy.sh already does. Alternatively, remove this
    # line and either (a) `chown -R 65532:65532 ./data` before `up -d`, or
    # (b) switch ./data to a named volume — Docker initializes named volumes
    # from /data inside the image (pre-chowned to 65532 in the Dockerfile).
    user: "0:0"
    ports:
      - "8081:8080"              # access at http://your-host:8081
    volumes:
      - ./data:/data             # uploaded board files + cache persist here
      # Your library: mount EVERYTHING read-only (:ro) by default.
      - /path/to/MacBooks:/library/MacBooks:ro
      - /path/to/iPhones:/library/iPhones:ro
      - /path/to/Schematics:/library/Schematics:ro
      # The ONLY writable mount the container should ever see:
      - /path/to/incoming:/library/incoming:rw
      # Docker socket (required for self-update — see Self-Update below):
      - /var/run/docker.sock:/var/run/docker.sock
    environment:
      - PORT=8080
    restart: unless-stopped
    mem_limit: 2g               # hard cap; 512M boot-fails with SQLite OOM at databank open
    # environment also accepts:
    #   - PDFINDEX_POOL_MAX=2   # max concurrent pdfium/wazero PDF-index workers;
    #                           # reduce to 1 on a NAS with <1 GB free RAM
```

### Volume mounting

The Library panel browses the `/library` directory inside the container. Mount your board-file folders as **subdirectories** of `/library`:

```
-v /nas/boards/MacBooks:/library/MacBooks:ro
-v /nas/boards/iPhones:/library/iPhones:ro
-v /nas/schematics:/library/Schematics:ro
-v /nas/incoming:/library/incoming:rw
```

These appear as top-level folders in the Library panel. Use `:ro` for read-only by default. `/library/incoming` is the only path BoardRipper needs to be able to write to — that's where drag-dropped files land. The container does not need write access to your existing board folders, your schematics, or anything else.

### Synology NAS (DSM 7.2+)

1. Download `boardripper-<version>.tar.gz` (or `latest.tar.gz`) from <https://www.ripperdoc.de/boardripper/releases/>
2. SSH into your NAS and load the image:
   ```bash
   docker load < boardripper-<version>.tar.gz
   ```
3. Create the container. `--user 0:0` is needed because DSM creates the data folder
   root-owned and the image runs as UID 65532 otherwise (the container would exit with
   "unable to open database file"); `/library/incoming` is where drag-dropped files land:
   ```bash
   docker run -d \
     --name boardripper \
     --user 0:0 \
     -p 8090:8080 \
     --memory 2g \
     -v /volume1/docker/boardripper/data:/data \
     -v /volume1/your-boards/MacBooks:/library/MacBooks:ro \
     -v /volume1/your-boards/iPhones:/library/iPhones:ro \
     -v /volume1/docker/boardripper/incoming:/library/incoming:rw \
     -v /var/run/docker.sock:/var/run/docker.sock \
     -e PORT=8080 \
     --restart unless-stopped \
     ghcr.io/alexeyinwerp/boardripper:latest
   ```
4. Open `http://your-nas-ip:8090`

## Deep links

A server install opens a library board straight from a URL, so a ticket, a chat
message or a wiki page can point at a board, a net or a pin:

```
http://<host>:1336/?board=820-02016
http://<host>:1336/?board=820-02016&net=PP3V3_S5_AON
http://<host>:1336/?board=820-02016&part=U7800&pin=B12&side=bottom
http://<host>:1336/?q=MacBook%20Pro%20A2338&brand=Apple
http://<host>:1336/?file=1482&net=GND
```

`board` is a board number in any spelling, a model code or a library folder; a
board with several files opens the first one and offers the rest. `q` is model
data or any text: one board opens, several are listed in the search. `net`,
`part`, `pin` and `side` are optional and matched without regard to case or
`_`/`-`.

## Connecting another program

A ticket system or a script can ask the server which board a device has
(`GET /api/lookup?q=MacBook Pro A2338&brand=Apple`) and read worklists. The
server describes this API itself, so its address is all you need:

```
curl http://<host>:1336/api        # version, features, endpoints (JSON)
curl http://<host>:1336/api/docs   # the full description (Markdown)
```

The same address is shown under Settings ▸ Integrations ▸ Other programs.
Design notes: [docs/specs/2026-12-19-ticket-links-and-board-lookup.md](docs/specs/2026-12-19-ticket-links-and-board-lookup.md).

## Self-update

BoardRipper can update itself when running in Docker:

1. Click the **version badge** in the toolbar to check for updates.
2. If an update is available, click **Update & Restart**.
3. The container pulls the new image and restarts automatically.

Requires:
- Docker socket mounted (`-v /var/run/docker.sock:/var/run/docker.sock`).

The signed release manifest is fetched from <https://www.ripperdoc.de/boardripper/manifest.json> and verified against an Ed25519 public key **compiled into the running binary** before any I/O on the body — a hijacked mirror cannot deliver a forged update. Once the manifest verifies, the image itself is pulled by content-addressed digest from `ghcr.io/alexeyinwerp/boardripper@sha256:…`; the [signed tarball mirror](https://www.ripperdoc.de/boardripper/releases/) is the fallback if GHCR is unreachable. The pipeline also enforces a monotonic counter (replay defence), a 30-day freshness window, a 90-day expiry, and a `min_supported_version` downgrade defence. See [docs/RELEASE_RUNBOOK.md](docs/RELEASE_RUNBOOK.md) for the maintainer-side release procedure.

### Drop-to-update fallback

For installs that can't reach the registry or the mirror (firewalled networks, air-gapped shops, recovery from a broken self-update):

1. Download `latest-update.tar` from <https://www.ripperdoc.de/boardripper/releases/latest-update.tar> (signed bundle: manifest + signature + image, ~13 MB).
2. Drag the file anywhere on the BoardRipper UI.
3. Confirm the prompt; the running container verifies the signature, applies the update, and restarts.
4. The browser reloads after ~30 s.

Same trust envelope as the in-app updater — the manifest signature is what grants trust, the file itself is treated as untrusted bytes until verification passes.

### Manual update

```bash
docker pull ghcr.io/alexeyinwerp/boardripper:latest
docker compose down && docker compose up -d
```

Or with a downloaded tarball:

```bash
docker load < boardripper-docker-<new-version>.tar.gz
docker compose down && docker compose up -d
```

### Older versions

Historical releases live at **<https://www.ripperdoc.de/boardripper/archive.html>** — Docker tarballs and signed drop-bundles for v0.19.0 onward, with per-version source links for everything older. The GitHub Releases page intentionally lists only the current release; the archive is the canonical "give me an older version" landing page.

A handful of versions are also kept on GHCR (`v0.19.0`, `v0.19.5`, `v0.20.5`, `v0.20.8`) for direct `docker pull` — see the archive table for which ones are still pull-able vs. tarball/source-only.

## Electron desktop wrapper (optional)

Prebuilt Electron wrappers are published with every release (`BoardRipper-macOS-universal-<version>.zip`, `BoardRipper-Windows-x64-<version>.zip`). They run the same React frontend inside an Electron shell; the Go backend is bundled but runs only while **Settings ▸ Integrations ▸ MCP** is enabled, and then also brings the library database, board database, OBD and PDF search to the desktop. The Docker / server path is the primary way to deploy BoardRipper; the desktop wrapper is here for single-machine use.

The wrappers are **unsigned**, so macOS Gatekeeper and Windows SmartScreen will warn on first launch:

- **macOS** — after unzipping, run `xattr -cr /Applications/BoardRipper.app` (or wherever you extracted it), then double-click. On macOS < 15 you can also right-click → Open → Open once, or use System Settings → Privacy & Security → Open Anyway after the first failed launch.
- **Windows** — SmartScreen shows "Windows protected your PC". Click **More info → Run anyway**.

### Building the wrappers locally

```bash
cd desktop
npm install
node build-all.mjs           # builds macOS universal + legacy + Windows
node build-all.mjs --mac     # macOS only
node build-all.mjs --win     # Windows only
```

Output in `desktop/out/` (macOS), `desktop/out-legacy/` (macOS legacy), `desktop/out-win/` (Windows).

## License and commercial distribution

DTIT Repair AI is distributed under the **GNU Affero General Public License
v3.0 (AGPL-3.0)**. The complete license text is in [LICENSE](LICENSE).
The DTIT fork copyright notice applies only to DTIT's own modifications and
original contributions; it does not replace upstream copyrights or third-party
notices.

**Commercial sale is permitted by AGPL-3.0.** Charging for the program, copies,
support, or warranty services does not make the software proprietary and does
not remove the recipient's AGPL rights. Do not add an EULA, activation
restriction, or other term that limits rights granted by AGPL-3.0.

When distributing a binary, provide the Corresponding Source in a manner
permitted by AGPL-3.0 §6, including the applicable source revision and the
scripts required to build, install, and run the covered work. If users interact
with a modified version over a network, AGPL-3.0 §13 requires a prominent
opportunity to obtain the Corresponding Source at no charge. For every release,
publish a source link to the exact matching tag or immutable commit; do not
point only to a moving branch.

- Fork notices and modification record: [NOTICE.md](NOTICE.md) and
  [CHANGES.md](CHANGES.md).
- Third-party licenses and attribution: [THIRD_PARTY.md](THIRD_PARTY.md).
- Source repository: <https://github.com/digitaltestkolkata/DTIT_BoardRipper>
- Current development branch: `feature/unified-settings-editor-backup`.
  This branch URL is not a substitute for a release-specific source link.

This project incorporates code derived from KiCad — the Cadence Allegro BRD reader in [`src/frontend/src/parsers/allegro/`](src/frontend/src/parsers/allegro/), transliterated from KiCad's `pcbnew/pcb_io/allegro/` (GPL-3.0), and the Altium reader in [`src/frontend/src/parsers/altium/`](src/frontend/src/parsers/altium/), transliterated from `pcbnew/pcb_io/altium/` (GPL-2.0+, one file GPL-3.0+) — which is why AGPL-3.0 was chosen: it is compatible with GPL-3.0 and additionally closes the "SaaS loophole" by requiring source availability to users who interact with a hosted instance over a network.

For a complete list of third-party sources, libraries, and attributions, see [THIRD_PARTY.md](THIRD_PARTY.md).

## Credits & references

BoardRipper exists because of the reverse-engineering work already done by the boardview community. Each entry below was consulted during development; full attribution and license details are in [THIRD_PARTY.md](THIRD_PARTY.md).

**Community reverse engineering incorporated into BoardRipper**

- **Sean Johnson** ([@sjohnson1021](https://github.com/sjohnson1021)) — XZZ format
  work, reverse-engineered independently and reported with full evidence:
  the through-hole **drill diameter** in the pin sub-block and the slot
  geometry for oblong through-holes ([#32](https://github.com/AlexeyInwerp/BoardRipper/issues/32)),
  the **component value** carried in a part's second label block
  ([#27](https://github.com/AlexeyInwerp/BoardRipper/issues/27)), the fact that
  the oblong-pad pen is the shorter axis rather than a fixed field, the via
  layer-span correction, and the `isOblongRoundPad` / `drawPinShape` /
  `emitPartOutlineShape` refactor that unified seven copies of one decision.
  Attribution is repeated at each site in the source. He also maintains
  [XZZPCB-Layer-Viewer](https://github.com/sjohnson1021/XZZPCB-Layer-Viewer)
  and an ImHex pattern for the format.

- **Roger Barbara and Rogério Pires, 2R Tools**
  ([@reparomac](https://github.com/reparomac)) — run a customised BoardRipper
  inside their Scanner Diagnostic Suite and published it under the AGPL in
  [boardripper-2r](https://github.com/reparomac/boardripper-2r). Reviewed
  from it and re-implemented in v0.51.0: loose name search, N / Shift+N
  result stepping, the pin-table filter and sort, the pin colour legend, the
  supplement-mode diode-reading declutter and the loopback-only desktop
  backend.
- **[@pigeon-labs-stack](https://github.com/pigeon-labs-stack)** — MCP board
  actions that report a missing part or net instead of claiming success
  ([#44](https://github.com/AlexeyInwerp/BoardRipper/pull/44)).
- **[@IvanLev](https://github.com/IvanLev)** — from the fork
  [IvanLev/BoardRipper](https://github.com/IvanLev/BoardRipper): the Altium
  `Regions6` vertex-encoding fix (boards with cutouts failed to open) and the
  rule that pads on paste, mask and overlay layers are not pins, both
  cherry-picked; the `PrimitiveParameters` stream (part number and
  manufacturer from the schematic parameters), the Search-tab sort and group
  with its `part-list-order.ts`, and the "routing follows the shown side"
  rule, adapted.
- **[@rilya888](https://github.com/rilya888)** — the `?board=&net=` deep link
  that opens a library board on a net from a URL, cherry-picked and extended.
- **[@ampereFX](https://github.com/ampereFX)** — position markers on the
  board; their board identity (file key plus a geometry hash that survives
  re-exports and XZZ packs) and sub-board extraction became the worklist's
  **spot rows**. A calibrated photo-overlay branch is under review
  ([spec](docs/specs/2026-12-03-photo-overlay-design.md)).

**Parser references**

- [KiCad](https://gitlab.com/kicad/code/kicad) *(GPL-3.0 / GPL-2.0+)* — Cadence Allegro BRD and Altium PcbDoc readers, transliterated to TypeScript. The reason BoardRipper as a whole is AGPL-3.0.
- [OpenBoardView](https://github.com/OpenBoardView/OpenBoardView) *(MIT)* — reference implementations for BVR1/BVR3, BRD (Apple), BDV (plain-text), BDV ASC (Honhan / Tebo-ICT), FZ (ASUS), GenCAD, XZZ.
- [eagleview](https://github.com/nitrocaster/eagleview) by Pavel Kovalenko *(MIT)* — TVW / Teboview parser source.
- [brd_parser](https://github.com/bernayigit/brd_parser) by Jeff Wheeler *(MIT)* — cross-validation reference for Allegro block layout.
- [piernov's Honhan BDV gist](https://gist.github.com/piernov/37849a3b92375e18515160b8a1efde18) & [OpenBoardView issue #2](https://github.com/OpenBoardView/OpenBoardView/issues/2) — identified the BDV ASC signature and line-key cipher.
- Mentor Boardstation Neutral — original reverse engineering, no third-party code or text incorporated.
- **Cryptographic standards** — [RC6](https://people.csail.mit.edu/rivest/pubs/RRSY98.pdf) by Rivest/Robshaw/Sidney/Yin (FZ), [DES / FIPS PUB 46-3](https://csrc.nist.gov/pubs/fips/46-3/final) (XZZ). GenCAD 1.4 has no canonical online specification — see [docs/formats/CAD_FORMAT.md](docs/formats/CAD_FORMAT.md) for the BoardRipper interpretation.

**Rendering & runtime**

- [PixiJS](https://pixijs.com/) *(MIT)* — WebGL renderer
- [pixi-viewport](https://github.com/davidfig/pixi-viewport) *(MIT)* — pan/zoom/culling
- [React](https://react.dev/) *(MIT)* — UI framework
- [Vite](https://vitejs.dev/) *(MIT)* — build pipeline
- [Dockview](https://dockview.dev/) *(MIT)* — dockable / floating / popout panel system
- [pdf.js](https://mozilla.github.io/pdf.js/) *(Apache-2.0)* — PDF rendering and text extraction
- [pdf-lib](https://pdf-lib.js.org/) *(MIT)* — PDF manipulation
- [opentype.js](https://opentype.js.org/) *(MIT)* — font glyph extraction
- [Tabler Icons](https://tabler.io/icons) *(MIT)* — icon set

**Backend**

- [Go standard library](https://pkg.go.dev/std) *(BSD-3-Clause)*
- [modernc.org/sqlite](https://gitlab.com/cznic/sqlite) *(BSD-3-Clause)* — pure-Go SQLite driver
- [github.com/klippa-app/go-pdfium](https://github.com/klippa-app/go-pdfium) *(MIT)* — PDF text extraction for the FTS5 index (embedded `pdfium.wasm`)
- [github.com/tetratelabs/wazero](https://github.com/tetratelabs/wazero) *(Apache-2.0)* — pure-Go WebAssembly runtime hosting `pdfium.wasm`
- [aead.dev/minisign](https://github.com/aead/minisign) *(MIT)* — Ed25519 update-manifest signature verification
- [golang.org/x/text](https://pkg.go.dev/golang.org/x/text) *(BSD-3-Clause)* — Unicode NFKC normalisation for watermark matching

**Desktop**

- [Electron](https://www.electronjs.org/) *(MIT)*, [@electron/packager](https://github.com/electron/packager) *(MIT)*, [@electron/universal](https://github.com/electron/universal) *(MIT)*

Corrections and missing attributions are welcome — open an issue, or email <mail@ripperdoc.de>.

## About this software

BoardRipper is not hand-written. The codebase — parsers, renderer, panels, backend — was generated with [Claude Code](https://www.anthropic.com/claude-code), working from format specs and reference implementations from the boardview community. I review, test, and direct it; the lines of code came out of an LLM.

Treat that as you would any AI-assisted software: it works on the boards I've tested, it has bugs I haven't found yet, and the right level of trust is "a useful viewer, not a forensic tool." Bug reports welcome.

## Feedback

- Discord: **@inwerp** on the [RipperDoc server](https://discord.gg/BYEkKTMNNY) — feature requests, questions about deployment or file formats, and a small repair community.
- Bugs and feature requests: [file an issue](https://github.com/AlexeyInwerp/BoardRipper/issues/new/choose) on GitHub, or ask on Discord.
- Email: <mail@ripperdoc.de>.

If BoardRipper saves you time, [buy me a coffee](https://buymeacoffee.com/inwerp).


## Windows desktop installer (DTIT Repair AI)

The feature branch includes a Windows x64 desktop installer pipeline for Windows 10 and Windows 11.

### Build locally

Prerequisites: Node.js 22, Go 1.25, and Inno Setup 6.

```powershell
cd src/frontend
npm ci
cd ../../desktop
npm ci
npm run build:win
cd ..
& "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" /DAppVersion=0.56.0 installer/DTIT-Repair-AI.iss
```

The setup executable is written to `dist-installer/DTIT-Repair-AI-Setup-x64.exe`.
The installer creates a Start Menu shortcut, offers an optional Desktop shortcut,
and registers a standard Windows uninstaller. Application data is kept in the
current user's Electron user-data directory and is not removed by uninstall.

### GitHub Actions

Open **Actions → Windows Setup Installer → Run workflow** on
`feature/unified-settings-editor-backup`. The workflow validates the packaged
Electron executable, Go sidecar, frontend bundle, and board reference database,
then uploads `DTIT-Repair-AI-Windows-Setup-x64` as a workflow artifact.

This is an x64 installer. Code signing is not configured; Windows SmartScreen
may show an unknown-publisher warning until a trusted code-signing certificate
is configured. The app's existing in-window title and some upstream credits
still use the BoardRipper name.
