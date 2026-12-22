import { useEffect, useMemo, useState } from 'react';
import { IconBook2, IconKeyboard, IconCpu, IconCircuitBoard, IconFileText, IconSearch, IconSettings, IconShieldCheck, IconHelpCircle, IconX } from '@tabler/icons-react';
import { useT } from '../i18n/react';

type GuideSection = 'start' | 'workspace' | 'board' | 'nets' | 'schematic' | 'library' | 'pdf' | 'settings' | 'shortcuts' | 'troubleshooting' | 'safety';

const sections: { id: GuideSection; title: string; icon: typeof IconBook2 }[] = [
  { id: 'start', title: 'Quick start', icon: IconBook2 },
  { id: 'workspace', title: 'Workspace overview', icon: IconCircuitBoard },
  { id: 'board', title: 'BoardView navigation', icon: IconSearch },
  { id: 'nets', title: 'Net tracing', icon: IconCircuitBoard },
  { id: 'schematic', title: 'AI schematic analysis', icon: IconCpu },
  { id: 'library', title: 'Board library', icon: IconBook2 },
  { id: 'pdf', title: 'PDF viewer', icon: IconFileText },
  { id: 'settings', title: 'Settings and themes', icon: IconSettings },
  { id: 'shortcuts', title: 'Keyboard shortcuts', icon: IconKeyboard },
  { id: 'troubleshooting', title: 'Troubleshooting', icon: IconHelpCircle },
  { id: 'safety', title: 'Data and repair safety', icon: IconShieldCheck },
];

const copy: Record<GuideSection, { intro: string; steps: string[] }> = {
  start: { intro: 'Start a repair session by opening a motherboard BoardView file and, when available, its matching schematic PDF.', steps: ['Choose File → Open Board, or click Open in the toolbar.', 'Select one or more supported board files. The application detects file formats from their contents when possible.', 'Open the matching schematic PDF with Open or drag it into the workspace.', 'Use the Library panel to keep frequently used board files organised.', 'Save your repair notes and measurements in the relevant worklist or notes area.'] },
  workspace: { intro: 'The workspace is divided into a navigation rail, a library/sidebar, document panels and a status bar.', steps: ['The left activity rail switches between Library, History, Tools and Assistant.', 'The sidebar contains the selected area, filters and file lists.', 'The central dock area hosts BoardView, PDF and analysis panels. Panels can be rearranged.', 'The top search field searches parts, nets, PDFs and library entries.', 'The bottom status bar shows document format, version, component/net counts and selection details.'] },
  board: { intro: 'BoardView gives a navigable representation of components, pads, pins and nets from the opened board file.', steps: ['Use Open to load a supported board file.', 'Drag with the configured pan gesture to move the canvas; use the configured zoom gesture to zoom.', 'Select a component to inspect its reference, footprint and available metadata.', 'Select a pin to inspect its pin name and net assignment when the source file provides it.', 'Use Fit Board and the board-side controls to restore a useful view.'] },
  nets: { intro: 'Net tracing visualises connectivity represented by the loaded BoardView data. It does not replace electrical verification on the physical board.', steps: ['Select a component or one of its pins on the board.', 'Enable Net Lines from the board overlay controls.', 'Cycle the available tracing modes to view the selected component nets or a selected pin net.', 'Use the net list/search to isolate a named signal.', 'Treat missing lines as missing or unsupported source data, not proof that a physical connection is absent.'] },
  schematic: { intro: 'The AI Schematic Analyzer links component and net mentions between the active BoardView and an opened schematic PDF.', steps: ['Open the relevant BoardView and its schematic PDF.', 'Click AI Analyzer in the top toolbar.', 'Review component matches and their evidence pages.', 'Use Open + highlight to navigate to a candidate schematic page and search for the reference.', 'Review pin/net matches carefully: text similarity is a candidate match, not proof of electrical connectivity.', 'Enter expected and measured rail voltages only from a trusted board specification and your own meter readings.'] },
  library: { intro: 'The Library panel helps organise board files and PDFs for later sessions.', steps: ['Open Library from the left activity rail.', 'Choose Set Library Folder and select a folder you control.', 'Run the library setup/index action when prompted.', 'Use filters and search to find a board by model or filename.', 'Keep a backup of the library folder before moving or reorganising its contents.'] },
  pdf: { intro: 'The PDF viewer supports schematic documents alongside BoardView panels.', steps: ['Open a PDF using the Open button or drag-and-drop.', 'Use the PDF search field to find component references and net labels.', 'Use page navigation and zoom controls to inspect the schematic.', 'When a schematic match is available, use the analyzer action to open and highlight it.', 'Confirm every candidate against the actual symbol, pin number and connected wire on the page.'] },
  settings: { intro: 'Settings controls the interface, board rendering, input gestures, library and integrations.', steps: ['Open Settings from the lower-left activity rail.', 'Use the Theme tab to select a theme and adjust accent/background/chrome colours.', 'Use Board and Rendering tabs to tune labels, overlays, pin visibility and performance.', 'Use Input to configure pan/zoom gestures and keyboard shortcuts.', 'Use Library and System to configure storage, diagnostics and desktop behaviour.'] },
  shortcuts: { intro: 'The shortcut list in Settings → Input is the authoritative list for the current build.', steps: ['Press ? outside a text field to open the shortcut overlay.', 'Press Escape or click outside the overlay to close it.', 'Use Ctrl+O (or Cmd+O on macOS) to open files.', 'Use the visible keyboard shortcut list for board, PDF and navigation actions; shortcuts can vary by platform and active panel.'] },
  troubleshooting: { intro: 'Use these checks before reporting a problem.', steps: ['If a file does not open, confirm that it is a supported BoardView format or a valid PDF.', 'If the library stays empty, set the correct folder and run the library setup/index action.', 'If a schematic match is missing, check that the PDF contains selectable text; scanned PDFs may need OCR outside the app.', 'If the UI appears stale after an update, close every application window and relaunch the newly installed build.', 'For a reproducible issue, record the app version, file format, exact steps and any visible error text. Do not share private board files unless you intend to.'] },
  safety: { intro: 'Analysis output is decision support. Always validate electrical conclusions with board documentation and physical measurements.', steps: ['Do not treat OCR, text matching or a candidate net match as verified electrical connectivity.', 'Do not replace a component based only on an AI hypothesis or a single voltage reading.', 'Confirm probe ground, meter mode, reference point and board power state before measuring.', 'Use current-limited power and appropriate ESD precautions when working on physical boards.', 'Keep original board files and repair notes backed up. The local desktop build keeps its configured workspace on your machine unless you deliberately connect external services.'] },
};

function MiniWorkspace() {
  return <div className="help-mock" aria-label="Illustrative application workspace">
    <div className="help-mock-top"><b>DTIT Repair AI</b><span>Open　 AI Analyzer</span><span>Search parts, nets, PDFs</span><span>2-Window</span></div>
    <div className="help-mock-body"><div className="help-mock-rail">▤<br/>Library<br/><br/>◷<br/>History<br/><br/>⚙<br/>Settings</div><div className="help-mock-side"><b>Library</b><div className="help-mock-line"/>Board files<div className="help-mock-chip">820-01814.brd</div><div className="help-mock-chip">LA-B171P.brd</div>PDF documents<div className="help-mock-chip">820-01814.pdf</div></div><div className="help-mock-board"><div className="help-mock-board-head">BoardView　 /　 U7000 selected</div><div className="help-mock-pcb"><span className="help-mock-part p1">U7000</span><span className="help-mock-part p2">Q7010</span><span className="help-mock-part p3">C7021</span><span className="help-mock-part p4">R7020</span><i className="help-mock-trace t1"/><i className="help-mock-trace t2"/><i className="help-mock-trace t3"/></div><div className="help-mock-status">Board format　|　Components: 428　|　Nets: 96</div></div></div>
  </div>;
}

export function HelpCenter() {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<GuideSection>('start');
  const [query, setQuery] = useState('');
  const t = useT();
  const filtered = useMemo(() => sections.filter(s => s.title.toLowerCase().includes(query.toLowerCase()) || copy[s.id].intro.toLowerCase().includes(query.toLowerCase())), [query]);
  useEffect(() => {
    const openHelp = (section?: string) => {
      if (section && sections.some(s => s.id === section)) setActive(section as GuideSection);
      setOpen(true);
    };
    const listener = (event: Event) => openHelp((event as CustomEvent<string>).detail);
    window.addEventListener('dtit:open-help', listener);
    const unsubscribe = window.electronAPI?.onOpenHelp?.((section) => openHelp(section));
    return () => { window.removeEventListener('dtit:open-help', listener); unsubscribe?.(); };
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  const current = copy[active];
  return <div className="help-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}>
    <section className="help-dialog" role="dialog" aria-modal="true" aria-label="DTIT Repair AI User Guide">
      <header className="help-header"><div><div className="help-kicker">DTIT REPAIR AI · HELP CENTER</div><h2>User Guide & Help</h2><p>Learn the workspace, inspect boards and troubleshoot common issues.</p></div><button className="help-close" onClick={() => setOpen(false)} aria-label="Close help"><IconX size={18}/></button></header>
      <div className="help-search"><IconSearch size={16}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search the user guide…"/></div>
      <div className="help-layout"><nav className="help-nav" aria-label="Guide sections">{filtered.map(s => { const I=s.icon; return <button key={s.id} className={active===s.id?'active':''} onClick={() => setActive(s.id)}><I size={16}/><span>{s.title}</span></button>; })}{filtered.length===0&&<p>No matching guide sections.</p>}</nav>
        <article className="help-content"><div className="help-section-tag">USER MANUAL / {active.toUpperCase()}</div><h3>{sections.find(s=>s.id===active)?.title}</h3><p className="help-intro">{current.intro}</p>{active==='workspace'&&<MiniWorkspace/>}<ol>{current.steps.map((step,i)=><li key={i}>{step}</li>)}</ol>{active==='shortcuts'&&<div className="help-callout">Tip: press <kbd>?</kbd> anywhere outside an input to see the shortcut overlay.</div>}{active==='schematic'&&<div className="help-callout">Evidence rule: exact text matches and OCR candidates are not the same as confirmed electrical connectivity.</div>}{active==='safety'&&<div className="help-callout">Never use an unverified AI suggestion as the sole basis for powering a board or replacing a component.</div>}<div className="help-footer"><span>DTIT Repair AI · Help Center</span><button onClick={()=>setActive('start')}>Back to Quick Start</button></div></article>
      </div>
    </section>
  </div>;
}
