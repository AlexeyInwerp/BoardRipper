# DTIT Repair AI — Complete User Guide

**Platform:** Windows 10 / Windows 11 desktop; web/offline modes where enabled  
**Purpose:** BoardView inspection, schematic navigation, net tracing, repair documentation and evidence-led analysis.

> Feature availability depends on the installed build, file format and optional connected services. Analysis output is decision support. Verify electrical conclusions against the original schematic, board documentation and physical measurements.

## 1. First launch and quick start

1. Install the Windows package or extract the portable ZIP to a writable folder.
2. Launch **DTIT Repair AI.exe**.
3. Open **Library** from the left activity rail.
4. Select **Set Library Folder** and choose a folder containing your board files and PDFs.
5. Choose **Open** to load a BoardView file directly, or drag a supported file into the application.
6. Open the matching schematic PDF.
7. Save repair notes and measurements in the relevant worklist or notes area.

## 2. Workspace overview

- **Top toolbar:** Open, AI Analyzer, global search, 2-Window mode, Help and About.
- **Activity rail:** Library, History, Tools, Assistant, Debug and Settings.
- **Sidebar:** file filters, library contents, board tabs and PDF entries.
- **Central workspace:** dockable BoardView, PDF and analysis panels.
- **Status bar:** document format/version, component and net counts, selection and memory information.

### Workspace UI mock

The Help Center includes a realistic workspace mock showing the toolbar, library sidebar, BoardView canvas, selected components, net traces and status bar. It is an orientation mock, not a live board rendering.

## 3. Opening and managing BoardView files

1. Click **Open** or use **File → Open Board**.
2. Select one or more board files.
3. The parser detects the supported format from file content and extension.
4. Switch between open boards using board tabs and History.
5. Use the sidebar filter to narrow the file list.
6. Keep original files backed up before changing folder structures.

Supported formats depend on the installed parser registry. Examples include BRD, BDV, BVR, CAD, FZ, ASC, TVW, CST, GR, PCB and KiCad PCB formats. Unsupported or partially supported variants may expose incomplete metadata.

## 4. BoardView navigation

- **Pan:** use the configured drag gesture shown in Settings → Input.
- **Zoom:** use the configured wheel/gesture binding.
- **Fit Board:** restore the complete board to the viewport.
- **Component selection:** select a component to inspect its reference and available metadata.
- **Pin selection:** select a pin to inspect its pin label and source net assignment.
- **Board side/view:** use the board ribbon controls to change the displayed side or view mode.
- **Overlay controls:** enable labels, pin visibility, net lines and other supported overlays.

Gesture bindings can be changed in **Settings → Input**. Exact controls vary by platform and pointer type.

## 5. Net tracing and connection visualization

1. Open a BoardView file.
2. Select a component or a specific pin.
3. Enable **Net Lines** from the board overlay controls.
4. Cycle the available tracing modes.
5. Select a net from the net list/search to isolate it.
6. Use zoom and pan to inspect pad-to-pad paths.

**Important:** lines are generated from connectivity data in the BoardView file. Missing lines do not prove that a physical copper connection is absent. A net name or text match is not a substitute for board-level verification.

## 6. Schematic PDF workflow

1. Open the schematic PDF.
2. Use PDF search to find a component reference or net label.
3. Navigate pages and zoom to inspect the relevant circuit.
4. Keep the matching BoardView open to cross-reference components.
5. Confirm the symbol, pin number, net label and drawn wire on the original schematic page.

Scanned PDFs may contain images rather than selectable text. Search and cross-probing may be limited when the source has no text layer.

## 7. AI Schematic Analyzer

1. Open the BoardView and matching PDF.
2. Click **AI Analyzer** in the toolbar.
3. Review component and net candidates.
4. Inspect the evidence page and evidence type for every candidate.
5. Use **Open + highlight** to navigate to the candidate schematic location.
6. Confirm the electrical connection visually on the PDF.

The analyzer distinguishes exact reference matches, lexical pin candidates and explicit/manual connectivity. A lexical match is not proof of electrical connectivity. Do not treat candidate matches as confirmed circuit facts.

## 8. Power rail assessment

1. Open the AI Schematic Analyzer.
2. Select a detected rail candidate.
3. Enter expected minimum and maximum voltage only when supported by a trusted board specification.
4. Enter the voltage measured with a meter at a clearly identified test point.
5. Review the assessment status: unconfigured, not measured, below range, within range, above range or invalid input.
6. Record the measurement conditions and board power state in repair notes.

The tool compares entered values. It does not automatically establish the correct voltage, identify a failed component or prove a short circuit.

## 9. Library management

1. Open **Library** from the activity rail.
2. Click **Set Library Folder**.
3. Choose a folder that you own and can access.
4. Run the library setup/index action.
5. Use search and filters to find board files.
6. Back up the folder periodically.

If the library does not index, verify folder permissions, that the path exists and that files are not locked by another application.

## 10. PDF viewer and two-window mode

- Open a PDF through the Open button or drag-and-drop.
- Use the PDF search field and page controls.
- Enable **2-Window** mode to detach the PDF viewer when supported.
- Use the dock/re-dock control to return the PDF panel to the main workspace.
- Some devices and offline builds may not support separate windows.

## 11. Settings, themes and input

- **Theme:** choose a preset and adjust accent, background and chrome colours.
- **Board:** configure board labels, overlays and board-specific presentation.
- **Rendering:** tune rendering quality and performance.
- **Input:** configure pan/zoom gestures and review keyboard shortcuts.
- **Library:** configure local library paths and indexing.
- **System:** review diagnostics and application behaviour.
- **Integrations:** configure optional connected services where available.

## 12. Keyboard shortcuts

Press **?** outside a text field to open the shortcut overlay. Press **Esc** or click outside it to close. **Ctrl+O** opens the file dialog on Windows. Use Settings → Input → Keyboard Shortcuts for the authoritative list in the installed build. Some shortcuts are panel-specific.

## 13. Troubleshooting

| Symptom | Checks |
|---|---|
| Board file will not open | Confirm the file is complete and its format is supported. |
| Library remains empty | Re-select the library folder and run indexing/setup. |
| PDF search finds nothing | Check whether the PDF has selectable text or is a scanned image. |
| Analyzer has no matches | Confirm the correct PDF and BoardView are open; inspect page text quality. |
| Net lines are missing | Check source net data, selected component/pin and overlay mode. |
| UI does not show the latest version | Close all app windows and launch the newly installed build. |
| Desktop app cannot start | Record the exact error, app version and Windows version; inspect the application log. |

## 14. Data, privacy and repair safety

- Keep original BoardView and PDF files unchanged; work from copies when practical.
- Back up your library and repair notes.
- Do not treat AI-generated hypotheses, OCR text or candidate matches as confirmed measurements.
- Confirm meter mode, probe reference, board power state and test-point identity before measurement.
- Follow ESD precautions and use suitable current limiting when powering repair boards.
- Never replace a component solely because an AI suggestion or one voltage reading points to it.
- Optional integrations may send data to the connected service. Review each integration's permissions before enabling it.

## 15. Getting useful support

When reporting an issue, include:
- DTIT Repair AI version and Windows version.
- Board file format and whether the PDF has selectable text.
- Exact steps to reproduce the issue.
- Error message or log excerpt.
- Whether the issue occurs with another known-good file.

Do not attach confidential customer board files unless you have permission to share them.
