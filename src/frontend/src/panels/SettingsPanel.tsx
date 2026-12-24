import { useState, useCallback, useRef, useMemo, useEffect, useSyncExternalStore, createContext, useContext } from 'react';
import { setWatermarkTerms } from '../store/pdf-filter-actions';
import { IconPalette, IconLayoutBoardSplit, IconKeyboard, IconBooks, IconSettings, IconPlug, IconClick, IconGauge } from '@tabler/icons-react';
import { themeStore, THEMES, ACCENT_PRESETS, themeDisplayName } from '../store/themes';
import { isHdrCapable, onHdrCapabilityChange } from '../renderer/hdr-selection-outline';
import { resizeModeStore } from '../store/resize-mode-store';
import type { Theme } from '../store/themes';
import { renderSettingsStore, DEFAULTS, computeOverrides, partTypeDisplayName } from '../store/render-settings';
import { colorToHex, hexToColor } from '../store/layer-store';
import { StandaloneCollapsibleSection } from './settings/StandaloneCollapsibleSection';
import {
  SettingsSearchProvider,
  SettingsSearchBar,
  useFieldSearchState,
  useSectionSearchState,
  useSettingsSearch,
  recordRenderedField,
} from './settings/SettingsSearch';
import type { RenderSettings, PartType, PadShape, BodyShape, PinGroup, PinGroupRule, LightSelectionStyle } from '../store/render-settings';
import { SettingsMockup } from './SettingsMockup';
import { QualityPresetCard } from '../components/QualityPresetCard';
import { resetLocalSettings } from '../store/reset-local-settings';
import { InterfaceScaleSlider } from '../components/InterfaceScaleSlider';
import { SidebarNavSwitch } from '../components/SidebarNavSwitch';
import { LanguageSelect } from '../components/LanguageSelect';
import { useLanguage, useT } from '../i18n/react';
import { msg, type MessageRef } from '../i18n';
import { fmtDate, fmtDateTime } from '../i18n/format';
import type { MockupSectionId } from './SettingsMockup';
import { shortcuts, formatShortcut, CATEGORY_LABELS, CATEGORY_ORDER } from '../store/keyboard-shortcuts';
import { boardStore } from '../store/board-store';
import { IntegrationsSection } from './settings/IntegrationsSection';
import { useDatabank } from '../hooks/useDatabank';
import { databankStore } from '../store/databank-store';
import { PDF_INERTIA_KEY, loadPdfInertia } from './PdfViewerPanel';
import { PDF_QUALITY_LABELS, PDF_RENDER_QUALITY_OPTIONS, getPdfQualityConfig, pdfQualityDescription, setPdfQuality } from '../store/pdf-quality';
import { usePdfQuality } from '../components/PdfQualityCard';
import {
  ACTION_COLOR, ACTION_LABEL, SLOT_LABEL, SHIFT_SCROLL_NOTE, SCROLL_ACTIONS, SCROLL_SLOTS, SCROLL_BINDINGS_EVENT,
  DEFAULT_SCROLL_BINDINGS, DEFAULT_BOARD_SCROLL_BINDINGS, BOARD_SCROLL_ACTIONS, isMacPlatform,
  loadScrollBindings, saveScrollBindings, sameScrollBindings, nextAction, boardScrollBindings, boardScrollSettings,
  type ScrollAction, type ScrollBindings, type ScrollSlot, type BoardScrollSettings,
} from '../store/scroll-bindings';
import { ensureDatabaseEditorPanel } from '../store/dockview-api';
import { useObdForBoard } from '../store/obd-store';
import { LibrarySyncSection, SoftwareUpdateSection } from './LibrarySyncSection';
import { welcomeStore } from '../store/welcome-store';
import { OverlayCustomizer } from './settings/OverlayCustomizer';
import { RangeControl } from '../components/RangeControl';
import { AutoBindSection } from './settings/AutoBindSection';
import { firstRunStore } from '../store/first-run-store';
import { pdfIndexClient } from '../pdf/pdf-index-client';
import type { PdfIndexProgress } from '../pdf/pdf-index-client';
import { fmtIndexEta } from './LibraryPanel';
import { isElectron, hasBackend } from '../store/databank-store';
import { isLiteBuild } from '../store/build-mode';

const subscribeBoardName = (cb: () => void) => boardStore.subscribe(cb);
const getBoardFileName = () => boardStore.fileName;

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

/** Inline markup inside a translated sentence: `t('k', '… {path} …', { path: slot('path') })`
 *  then `rich(text, { path: <code>…</code> })` — the translation keeps the marker, the
 *  split puts the element back where that language wants it. */
const slot = (name: string) => `\uE000${name}\uE000`;   // U+E000: private use, never in interface text
function rich(text: string, slots: Record<string, React.ReactNode>): React.ReactNode[] {
  return text.split(/\uE000([^\uE000]+)\uE000/).map((piece, i) => (i % 2 === 1 ? <span key={i}>{slots[piece] ?? null}</span> : piece));
}

/** The library mount inside the container; the folder field's placeholder and the value it starts from. */
const DEFAULT_LIBRARY_DIR = '/library';

/** Silently disable the SettingsMockup render preview without removing
 *  it from the tree. Flip to true to bring the preview back in one line. */
const SHOW_MOCKUP_PREVIEW = false;

/** Context that provides per-field override info to Slider/Toggle children */
interface OverrideCtx {
  isBoardMode: boolean;
  globalSettings: RenderSettings;
  draft: RenderSettings;
}
const OverrideContext = createContext<OverrideCtx | null>(null);

function useOverride(field: keyof RenderSettings) {
  const ctx = useContext(OverrideContext);
  if (!ctx || !ctx.isBoardMode) return { isOverride: false, resetValue: undefined };
  const gv = ctx.globalSettings[field];
  const dv = ctx.draft[field];
  const isOverride = typeof gv === 'object'
    ? JSON.stringify(gv) !== JSON.stringify(dv)
    : gv !== dv;
  return { isOverride, resetValue: gv as number & boolean };
}

type SectionId = MockupSectionId | 'zoomLod' | 'netLines' | 'navigation' | 'performance' | 'shortcuts' | 'partTypeOverrides' | 'server' | 'dbinfo' | 'pdf' | 'boardOverlay';

export type SettingsTabId = 'theme' | 'board' | 'rendering' | 'input' | 'library' | 'system' | 'integrations';

const TAB_ORDER: SettingsTabId[] = (['theme', 'board', 'rendering', 'input', 'library', 'system', 'integrations'] as SettingsTabId[])
  .filter(it => !(isLiteBuild() && (it === 'library' || it === 'integrations')));

const TAB_ICONS: Record<SettingsTabId, typeof IconPalette> = {
  theme:        IconPalette,
  board:        IconLayoutBoardSplit,
  rendering:    IconGauge,
  input:        IconKeyboard,
  library:      IconBooks,
  system:       IconSettings,
  integrations: IconPlug,
};

const TAB_LABELS: Record<SettingsTabId, MessageRef> = {
  // i18n: Settings tab name — colours and interface look
  theme:        msg('settings.tab.theme', 'Theme'),
  // i18n: Settings tab name — how the board is drawn
  board:        msg('settings.tab.board', 'Board'),
  // i18n: Settings tab name — render quality and performance
  rendering:    msg('settings.tab.rendering', 'Rendering'),
  // i18n: Settings tab name — mouse, keyboard, touch
  input:        msg('settings.tab.input', 'Input'),
  // i18n: Settings tab name — the file library (scanning, indexing)
  library:      msg('settings.tab.library', 'Library'),
  // i18n: Settings tab name — PDF viewer, updates, troubleshooting
  system:       msg('settings.tab.system', 'System'),
  // i18n: Settings tab name — MCP server and other external connections
  integrations: msg('settings.tab.integrations', 'Integrations'),
};

/** Maps each section id to the tab that owns it. Used by focusSection deep-links. */
export const SECTION_TO_TAB: Record<SectionId, SettingsTabId> = {
  // Board tab
  outline:           'board',
  parts:             'board',
  pins:              'board',
  partTypeOverrides: 'board',
  netColors:         'board',
  selection:         'board',
  netLines:          'board',
  boardOverlay:      'board',
  // Input tab
  zoomLod:    'input',
  navigation: 'input',
  shortcuts:  'input',
  // Rendering tab (2026-10-10): board and PDF quality, text renderer,
  // diagnostics — it was two levels down as System ▸ Performance & Debug.
  // The section id stays `performance` for deep links and saved open state.
  performance: 'rendering',
  // System tab
  pdf:         'system',
  // Library folder + auto-scan + scan/index controls live on the Library tab.
  // The internal section id is still `server` for localStorage continuity
  // (`boardripper-settings-open-sections-*`) and focus refs. `dbinfo` is the
  // split-out database stats / dedup / reset block.
  server:      'library',
  dbinfo:      'library',
};

const ACTIVE_TAB_KEY = 'boardripper-settings-active-tab';

function loadActiveTab(): SettingsTabId {
  try {
    const raw = localStorage.getItem(ACTIVE_TAB_KEY);
    if (raw && TAB_ORDER.includes(raw as SettingsTabId)) return raw as SettingsTabId;
  } catch { /* ignore */ }
  return 'board';
}

function saveActiveTab(id: SettingsTabId) {
  try { localStorage.setItem(ACTIVE_TAB_KEY, id); } catch { /* ignore */ }
}

function openSectionsKey(tab: SettingsTabId): string {
  return `boardripper-settings-open-sections-${tab}`;
}

function loadOpenSections(tab: SettingsTabId): Set<SectionId> {
  // First visit to the Library tab: the everyday section (Scanning & Indexing)
  // starts open instead of a wall of collapsed headers.
  const fallback = (): Set<SectionId> =>
    tab === 'library' ? new Set<SectionId>(['server'])
      : tab === 'rendering' ? new Set<SectionId>(['performance'])   // its only section
      : new Set();
  try {
    const raw = localStorage.getItem(openSectionsKey(tab));
    if (!raw) return fallback();
    const parsed = JSON.parse(raw) as SectionId[];
    return new Set(parsed);
  } catch {
    return fallback();
  }
}

function saveOpenSections(tab: SettingsTabId, sections: Set<SectionId>) {
  try {
    localStorage.setItem(openSectionsKey(tab), JSON.stringify(Array.from(sections)));
  } catch { /* ignore */ }
}

type DraftUpdater = (partial: Partial<RenderSettings>) => void;

// ---- Collapsible section ----

function CollapsibleSection({
  id, title, children, isOpen, onToggle, sectionRef, isFocused,
}: {
  id: SectionId;
  title: string;
  children: React.ReactNode;
  isOpen: boolean;
  onToggle: (id: SectionId) => void;
  sectionRef: React.RefObject<HTMLDivElement | null>;
  isFocused: boolean;
}) {
  // Section IDs are typed as SectionId but the search index uses the same
  // string set (plus a few extras for non-main-tab sections). Cast is safe
  // because the section ids are the same strings.
  const { hidden, forceOpen } = useSectionSearchState(id as Parameters<typeof useSectionSearchState>[0]);
  if (hidden) return null;
  const effectiveOpen = forceOpen || isOpen;
  return (
    <div
      ref={sectionRef}
      className={`settings-section${isFocused ? ' settings-section-focused' : ''}`}
    >
      <button className="settings-section-header" onClick={() => onToggle(id)}>
        <span className="settings-section-title">{title}</span>
        <span className="settings-section-chevron">{effectiveOpen ? '▾' : '▸'}</span>
      </button>
      {effectiveOpen && <div className="settings-section-body">{children}</div>}
    </div>
  );
}

// ---- Primitive controls ----

interface SliderProps {
  label: string; value: number; min: number; max: number; step: number;
  field: keyof RenderSettings; onUpdate: DraftUpdater; title?: string;
  /** Boolean setting this slider also switches: the thumb toggles on click,
   *  the row name toggles on click, and the row greys out while off. One
   *  row for "show it" and "how big" (RangeControl in on/off mode). */
  toggleField?: keyof RenderSettings;
  unit?: string;
}

function Slider({ label, value, min, max, step, field, onUpdate, title, toggleField, unit }: SliderProps) {
  const t = useT();
  const [dragging, setDragging] = useState(false);
  const { isOverride, resetValue: ovReset } = useOverride(field);
  const ctx = useContext(OverrideContext);
  const defaultValue = ovReset ?? DEFAULTS[field] as number;
  const pct = ((value - min) / (max - min)) * 100;
  const isModified = Math.abs(value - defaultValue) > step * 0.5;
  useEffect(() => { recordRenderedField(field); if (toggleField) recordRenderedField(toggleField); }, [field, toggleField]);
  const fs = useFieldSearchState(field);
  const ts = useFieldSearchState(toggleField ?? field);
  const hidden = fs.hidden && ts.hidden, matched = fs.matched || ts.matched;
  const on = toggleField ? (ctx?.draft[toggleField] as boolean | undefined ?? true) : true;
  if (hidden) return null;
  const readout = <span className="settings-value">{Number(value.toFixed(2))}{unit ? ` ${unit}` : ''}</span>;
  return (
    <div className={`settings-row${isOverride ? ' settings-override' : ''}${matched ? ' settings-search-match' : ''}${toggleField && !on ? ' settings-row-off' : ''}`} title={title} data-field={field}>
      {toggleField ? (
        <button type="button" className="settings-label settings-label-btn" aria-pressed={on}
          onClick={() => onUpdate({ [toggleField]: !on })}>
          {label}{readout}
        </button>
      ) : (
        <label className="settings-label">{label}{readout}</label>
      )}
      <div className="settings-slider-wrap">
        <RangeControl
          value={value} min={min} max={max} step={step}
          onChange={(v) => onUpdate({ [field]: v })}
          on={toggleField ? on : undefined}
          onToggle={toggleField ? (next) => onUpdate({ [toggleField]: next }) : undefined}
          defaultValue={defaultValue}
          ariaLabel={label}
          onDragChange={setDragging}
          className={isOverride ? 'slider-override' : undefined}
          testId={`range-${field}`}
        />
        <div className={`settings-slider-tooltip${dragging ? ' is-visible' : ''}`} style={{ left: `${pct}%` }}>
          {dragging
            ? <span className="settings-slider-reset-hint">{isModified
              ? /* i18n: tooltip while dragging a slider; {value} is the default it resets to */ t('settings.slider.resetHintDefault', 'dbl-click track to reset ({value})', { value: Number(defaultValue.toFixed(2)) })
              : t('settings.slider.resetHint', 'dbl-click track to reset')}</span>
            : <>{Number(value.toFixed(2))}{toggleField ? <span className="settings-slider-reset-hint">{/* i18n: slider tooltip; the row also switches a feature on/off — {next} is what a click would do */ t('settings.slider.toggleHint', ' · click thumb or name: {next, select, off {off} other {on}}', { next: on ? 'off' : 'on' })}</span> : null}</>
          }
        </div>
      </div>
    </div>
  );
}

interface ToggleProps {
  label: string; value: boolean; field: keyof RenderSettings; onUpdate: DraftUpdater; title?: string;
}

function Toggle({ label, value, field, onUpdate, title }: ToggleProps) {
  const { isOverride, resetValue: ovReset } = useOverride(field);
  useEffect(() => { recordRenderedField(field); }, [field]);
  const { hidden, matched } = useFieldSearchState(field);
  if (hidden) return null;
  return (
    <div className={`settings-row settings-toggle-row${isOverride ? ' settings-override' : ''}${matched ? ' settings-search-match' : ''}`} title={title}>
      <label className="settings-label">{label}</label>
      <input type="checkbox" checked={value}
        onChange={(e) => onUpdate({ [field]: e.target.checked })}
        onDoubleClick={() => { const rv = ovReset ?? DEFAULTS[field] as boolean; onUpdate({ [field]: rv }); }}
      />
    </div>
  );
}


// ---- Part types (grouped component categories, issue #10) ----

type PartTypeActions = {
  update: (id: string, patch: Partial<PartType>) => void;
};

const PAD_SHAPES: PadShape[]  = ['natural', 'round', 'square'];
const BODY_SHAPES: BodyShape[] = ['natural', 'rect', 'square'];

function PartTypeRow({ type: pt, actions, hideShapes }: { type: PartType; actions: PartTypeActions; hideShapes?: boolean }) {
  const t = useT();
  // Track the prefix text locally so the user can type commas/spaces freely.
  const [editPrefixes, setEditPrefixes] = useState(pt.prefixes.join(', '));

  // Keep local text in sync if the parent list changes (e.g. reset). This is
  // the "Storing information from previous renders" pattern from the React
  // docs (https://react.dev/reference/react/useState#storing-information-from-previous-renders):
  // calling setState during render with a different value is allowed and
  // causes React to discard this render before commit — strictly better than
  // either an effect (cascading render) or a ref read (forbidden by R19).
  const joined = pt.prefixes.join(', ');
  const [prevJoined, setPrevJoined] = useState(joined);
  if (prevJoined !== joined) {
    setPrevJoined(joined);
    setEditPrefixes(joined);
  }

  const commitPrefixes = () => {
    const parsed = editPrefixes
      .split(/[\s,]+/)
      .map(p => p.trim().toUpperCase())
      .filter(p => p.length > 0);
    // Deduplicate while preserving order.
    const seen = new Set<string>();
    const unique = parsed.filter(p => seen.has(p) ? false : (seen.add(p), true));
    if (unique.join(',') !== pt.prefixes.join(',')) {
      actions.update(pt.id, { prefixes: unique });
    }
    setEditPrefixes(unique.join(', '));
  };

  return (
    <div className="part-type-row">
      {(() => { const ref = partTypeDisplayName(pt); return ref ? <span className="pt-label" title={pt.id}>{t(ref)}</span> : <span className="pt-label" title={pt.id} translate="no">{pt.label}</span>; })()}
      <input
        className="pt-prefixes-input"
        value={editPrefixes}
        onChange={e => setEditPrefixes(e.target.value)}
        onBlur={commitPrefixes}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        title={t('settings.partTypeOverrides.prefixesTitle', 'Comma-separated prefixes (e.g. R, PR, PH)')}
        placeholder="R, PR, PH"
        translate="no"
      />
      {!hideShapes && (
      <div className="pt-col-pad settings-btn-group">
        {PAD_SHAPES.map(shape => (
          <button key={shape}
            className={`settings-btn-option${pt.padShape === shape ? ' active' : ''}`}
            onClick={() => actions.update(pt.id, { padShape: shape })}
            title={shape}
          >
            {shape === 'natural' ? '~' : shape === 'round' ? '●' : '■'}
          </button>
        ))}
      </div>
      )}
      {!hideShapes && (
      <div className="pt-col-body settings-btn-group">
        {BODY_SHAPES.map(shape => (
          <button key={shape}
            className={`settings-btn-option${pt.bodyShape === shape ? ' active' : ''}`}
            onClick={() => actions.update(pt.id, { bodyShape: shape })}
            title={shape}
          >
            {shape === 'natural' ? '~' : shape === 'rect' ? '▭' : '□'}
          </button>
        ))}
      </div>
      )}
      <span className="pt-col-color">
        <input type="color" className="pto-color-input"
          value={pt.color || '#000000'}
          onChange={e => actions.update(pt.id, { color: e.target.value })}
        />
      </span>
      <span className="pt-col-hide">
        <input type="checkbox" checked={pt.hidden}
          onChange={e => actions.update(pt.id, { hidden: e.target.checked })}
        />
      </span>
      <span className="pt-col-bridge" title={t('settings.partTypeOverrides.bridgeRowTitle', 'Bridge nets through this type in hierarchical (chain + adjacent) net lines, even with more than 2 pins — e.g. 4-pin current-sense resistors, transistors.')}>
        <input type="checkbox" checked={pt.hierarchyBridge}
          onChange={e => actions.update(pt.id, { hierarchyBridge: e.target.checked })}
        />
      </span>
    </div>
  );
}

function PartTypesSection({ types, actions, hideShapes }: { types: PartType[]; actions: PartTypeActions; hideShapes?: boolean }) {
  const t = useT();
  return (
    <div className={`part-types${hideShapes ? ' compact' : ''}`}>
      <div className="part-types-header">
        <span>{/* i18n: column header of the part-type table: the type's name (Resistor, Capacitor…) */ t('settings.partTypeOverrides.colType', 'Type')}</span>
        <span>{/* i18n: column header: the designator prefixes (R, C, U…) that select this type */ t('settings.partTypeOverrides.colPrefixes', 'Prefixes')}</span>
        {!hideShapes && <span>{/* i18n: column header: pad shape */ t('settings.partTypeOverrides.colPads', 'Pads')}</span>}
        {!hideShapes && <span>{/* i18n: column header: body shape */ t('settings.partTypeOverrides.colBody', 'Body')}</span>}
        <span>{/* i18n: column header: body fill colour */ t('settings.partTypeOverrides.colFill', 'Fill')}</span>
        <span>{/* i18n: column header: a checkbox that hides parts of this type */ t('settings.partTypeOverrides.colHide', 'Hide')}</span>
        <span title={t('settings.partTypeOverrides.bridgeTitle', 'Bridge nets through this type in hierarchical net lines, even with >2 pins.')}>{/* i18n: column header: a checkbox — net lines may pass through this part type */ t('settings.partTypeOverrides.colBridge', 'Bridge')}</span>
      </div>
      {types.map(it => (
        <PartTypeRow key={it.id} type={it} actions={actions} hideShapes={hideShapes} />
      ))}
      <div className="color-rule-hint">{t('settings.partTypeOverrides.longestPrefixHint', 'Longest prefix wins across all types (e.g. FB beats F for FB1).')}</div>
      <div className="color-rule-hint">{t('settings.partTypeOverrides.bridgeHint', 'Bridge: carry hierarchical (chain + adjacent) net lines through >2-pin parts of this type (e.g. current-sense resistors, transistors).')}</div>
    </div>
  );
}


// ---- Library folder setting (Docker mode) ----

function LibraryFolderSetting() {
  const t = useT();
  const { libraryPath, backendAvailable } = useDatabank();
  const [editing, setEditing] = useState(false);
  const [inputVal, setInputVal] = useState(libraryPath ?? '');
  const [saving, setSaving] = useState(false);

  // Don't show on desktop — it has its own native folder picker (LibraryPanel).
  if (isElectron()) return null;

  const handleSave = async () => {
    setSaving(true);
    const ok = await databankStore.setLibraryDir(inputVal.trim());
    setSaving(false);
    if (ok) {
      setEditing(false);
      // Trigger rescan with new library dir
      databankStore.triggerFileScan();
    }
  };

  if (!backendAvailable) {
    return (
      <div className="color-rule-hint">{t('settings.server.backendUnavailable', 'Backend not available. Start the Docker container to configure the library folder.')}</div>
    );
  }

  return (
    <div className="settings-library-folder">
      <div className="color-rule-hint" style={{ marginBottom: 6 }}>
        {rich(t('settings.server.libraryFolderHint', 'Path inside the container to scan for board/PDF files. Mount a NAS folder with {cmd}.', { cmd: slot('cmd') }), { cmd: <code translate="no">docker -v /host/path:/library</code> })}
      </div>
      {editing ? (
        <div className="settings-library-edit">
          <input
            type="text"
            className="settings-library-input"
            value={inputVal}
            onChange={e => setInputVal(e.target.value)}
            placeholder={DEFAULT_LIBRARY_DIR}
            translate="no"
            autoFocus
            onKeyDown={e => { if (e.key === 'Enter') handleSave(); if (e.key === 'Escape') setEditing(false); }}
          />
          <button className="settings-action-btn settings-apply-btn" onClick={handleSave} disabled={saving}>
            {saving ? '...' : t('settings.server.save', 'Save')}
          </button>
          <button className="settings-action-btn" onClick={() => setEditing(false)}>{t('settings.server.cancel', 'Cancel')}</button>
        </div>
      ) : (
        <div className="settings-row settings-toggle-row">
          <label className="settings-label">{t('settings.server.libraryFolder.title', 'Library Folder')}</label>
          <span
            className="settings-library-path"
            onClick={() => { setInputVal(libraryPath ?? DEFAULT_LIBRARY_DIR); setEditing(true); }}
            title={t('settings.server.clickToEdit', 'Click to edit')}
            translate="no"
          >
            {libraryPath || <em>{t('settings.server.notConfigured', 'Not configured')}</em>}
          </span>
        </div>
      )}
    </div>
  );
}

// ---- Auto-scan toggle ----

function AutoScanToggle() {
  const t = useT();
  const { backendAvailable, electronMode } = useDatabank();
  const [autoScan, setAutoScan] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (electronMode || !backendAvailable) return;
    fetch('/api/config')
      .then(r => r.ok ? r.json() : null)
      .then(cfg => {
        if (cfg && typeof cfg.auto_scan === 'string') {
          setAutoScan(cfg.auto_scan === 'true');
        }
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [backendAvailable, electronMode]);

  if (electronMode || !loaded) return null;

  const handleToggle = async (checked: boolean) => {
    setAutoScan(checked);
    try {
      await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'auto_scan', value: checked ? 'true' : '' }),
      });
    } catch { /* ignore */ }
  };

  return (
    <div className="settings-row settings-toggle-row">
      <label className="settings-label">{t('settings.server.autoScan.title', 'Auto-scan on startup')}</label>
      <input type="checkbox" checked={autoScan} onChange={e => handleToggle(e.target.checked)} />
    </div>
  );
}

// ---- Database info section ----

function DatabaseInfoSection() {
  const t = useT();
  const lang = useLanguage();
  const { stats, scanStatus, backendAvailable, electronMode, pdfIndexStats, pdfIndexProgress, dedupProgress, dedupStats } = useDatabank();
  const [resetting, setResetting] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const reclaimable = stats?.reclaimable_bytes ?? 0;
  // Nudge Optimize only when there's a meaningful amount to reclaim (≥64 MiB),
  // matching the backend's boot auto-compaction gate.
  const worthOptimizing = reclaimable >= 64 * 1024 * 1024;

  useEffect(() => {
    if (!electronMode && backendAvailable) {
      databankStore.fetchStats();
      // Refresh PDF-index stats + progress on open (one-shot stats at boot go
      // stale otherwise). fetchPdfIndexStats also starts the 1.5s poll if a
      // bulk index is currently running, so the indicator stays live.
      databankStore.fetchPdfIndexStats();
      // Same for dedup: refresh stats on open and resume polling if a pass is
      // already running so the panel re-attaches to live progress.
      databankStore.fetchDedupStats();
    }
  }, [backendAvailable, electronMode]);

  if (electronMode || !backendAvailable) return null;

  const isRunning = scanStatus?.running;

  const formatDate = (ts: number) => {
    if (!ts) return /* i18n: "Last file scan: Never" — no scan has run yet */ t('settings.dbinfo.never', 'Never');
    return fmtDateTime(ts * 1000, lang);
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  };

  const handleResetPdf = async () => {
    if (!confirm(t('settings.dbinfo.confirmResetPdf', 'Reset all extracted PDF text? You will need to re-run PDF extraction.'))) return;
    setResetting(true);
    await databankStore.resetPdf();
    setResetting(false);
  };

  const handleResetAll = async () => {
    if (!confirm(t('settings.dbinfo.confirmResetAll', 'Wipe ALL scan data (files, bindings, PDF text)? This cannot be undone.'))) return;
    setResetting(true);
    await databankStore.resetAll();
    setResetting(false);
  };

  const handleOptimize = async () => {
    if (optimizing) return;
    setOptimizing(true);
    try {
      const r = await databankStore.optimizeDatabase();
      if (r) {
        boardStore.addToast(t('settings.dbinfo.compactedToast', 'Database compacted — reclaimed {size}', { size: formatBytes(r.reclaimed_bytes) }), 'info');
      }
    } finally {
      setOptimizing(false);
    }
  };

  return (
    <div className="settings-db-info">
      {stats && (
        <>
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{t('settings.dbinfo.boardFiles', 'Board files')}</label>
            <span>{stats.boards}</span>
          </div>
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{t('settings.dbinfo.pdfFiles', 'PDF files')}</label>
            <span>{stats.pdfs}</span>
          </div>
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{/* i18n: count of board↔PDF links in the library database */ t('settings.dbinfo.bindings', 'Bindings')}</label>
            <span>{stats.bindings}</span>
          </div>
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{t('settings.dbinfo.pdfPagesIndexed', 'PDF pages indexed')}</label>
            <span>{pdfIndexStats?.pages ?? 0}</span>
          </div>
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{t('settings.dbinfo.pdfIndexStatus', 'PDF index status')}</label>
            <span>
              {pdfIndexProgress?.running
                ? t('settings.dbinfo.indexing', 'Indexing {done}/{total}', { done: pdfIndexProgress.done, total: pdfIndexProgress.total })
                  + (pdfIndexProgress.workers > 0 ? t('settings.dbinfo.threads', ' · {active}/{workers} threads', { active: pdfIndexProgress.active_workers, workers: pdfIndexProgress.workers }) : '')
                  + (pdfIndexProgress.errors > 0 ? /* i18n: short error count appended to a status line; "err" = errors */ t('settings.dbinfo.errCount', ' ({n} err)', { n: pdfIndexProgress.errors }) : '')
                  + (fmtIndexEta(pdfIndexProgress) ? ` · ${fmtIndexEta(pdfIndexProgress)}` : '')
                : pdfIndexStats
                  ? t('settings.dbinfo.idle', 'Idle — {indexed} indexed, {pending} pending', { indexed: pdfIndexStats.indexed, pending: pdfIndexStats.pending })
                  : '—'}
            </span>
          </div>
          {pdfIndexProgress?.running && pdfIndexProgress.current_file && (
            <div className="settings-row settings-toggle-row">
              <label className="settings-label">{t('settings.dbinfo.currentFile', 'Current file')}</label>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '60%', direction: 'rtl' }} title={pdfIndexProgress.current_file} translate="no">
                {pdfIndexProgress.current_file}
              </span>
            </div>
          )}
          {(pdfIndexStats?.failed ?? 0) > 0 && (
            <div className="settings-row settings-toggle-row">
              <label className="settings-label">{t('settings.dbinfo.pdfIndexErrors', 'PDF index errors')}</label>
              <span>{pdfIndexStats!.failed}</span>
            </div>
          )}
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{t('settings.dbinfo.duplicateContent', 'Duplicate content')}</label>
            <span>
              {dedupProgress?.running
                ? t('settings.dbinfo.findingDuplicates', 'Finding duplicates {done}/{total}', { done: dedupProgress.done, total: dedupProgress.total })
                  + (dedupProgress.errors > 0 ? t('settings.dbinfo.errCount', ' ({n} err)', { n: dedupProgress.errors }) : '')
                : dedupStats
                  ? t('settings.dbinfo.dedupSummary', '{groups, plural, one {# duplicate group} other {# duplicate groups}} · {files, plural, one {# redundant copy} other {# redundant copies}}', { groups: dedupStats.groups, files: dedupStats.duplicate_files })
                  : '—'}
            </span>
          </div>
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{t('settings.dbinfo.databaseSize', 'Database size')}</label>
            <span>
              {formatBytes(stats.db_size_bytes)}
              {worthOptimizing && (
                <span style={{ color: 'var(--warn, #b8730a)' }}>
                  {/* i18n: appended to the database size; {size} is e.g. "120 MB" that a compaction would free */ t('settings.dbinfo.reclaimable', ' · {size} reclaimable', { size: formatBytes(reclaimable) })}
                </span>
              )}
            </span>
          </div>
          <div className="settings-row settings-toggle-row">
            <label className="settings-label">{t('settings.dbinfo.lastFileScan', 'Last file scan')}</label>
            <span>{formatDate(stats.last_file_scan_at)}</span>
          </div>
        </>
      )}
      <div className="settings-db-actions" style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          className="settings-action-btn"
          onClick={ensureDatabaseEditorPanel}
          title={t('settings.dbinfo.openEditorTitle', 'Open the read-only Database Editor in a Dockview panel')}
        >
          {t('settings.dbinfo.openEditor.title', 'Open Database Editor')}
        </button>
        {dedupProgress?.running ? (
          <button
            className="settings-action-btn"
            onClick={() => databankStore.stopDedup()}
            title={t('settings.dbinfo.stopDedupTitle', 'Stop the duplicate-finding pass')}
          >
            {t('settings.dbinfo.stopDedup', 'Stop ({done}/{total})', { done: dedupProgress.done, total: dedupProgress.total })}
          </button>
        ) : (
          <button
            className="settings-action-btn"
            onClick={() => databankStore.runDedup()}
            disabled={!!isRunning}
            title={t('settings.dbinfo.findDuplicatesTitle', 'Hash size-colliding files and group byte-identical duplicates')}
          >
            {t('settings.dbinfo.findDuplicates.title', 'Find duplicates')}
          </button>
        )}
        <button
          className={`settings-action-btn${worthOptimizing ? ' active' : ''}`}
          onClick={handleOptimize}
          disabled={optimizing || !!isRunning}
          title={t('settings.dbinfo.optimizeTitle', 'Compact the database (VACUUM) to reclaim free pages left by past scans and index changes. Runs automatically at boot when badly bloated; safe to run any time.')}
        >
          {optimizing ? t('settings.dbinfo.optimizing', 'Optimizing…') : worthOptimizing ? t('settings.dbinfo.optimizeReclaim', 'Optimize (reclaim {size})', { size: formatBytes(reclaimable) }) : t('settings.dbinfo.optimize', 'Optimize database')}
        </button>
        <button
          className="settings-action-btn"
          onClick={handleResetPdf}
          disabled={resetting}
          title={t('settings.dbinfo.resetPdfTitle', 'Wipe extracted PDF text — keeps file index and bindings. Independent of the file scan; the backend stops the indexer before wiping.')}
        >
          {t('settings.dbinfo.resetPdfText.title', 'Reset PDF Text')}
        </button>
        <button
          className="settings-action-btn"
          onClick={handleResetAll}
          disabled={!!isRunning || resetting}
          title={t('settings.dbinfo.resetDatabaseTitle', 'Wipe ALL scan data')}
          style={{ color: '#e55' }}
        >
          {t('settings.dbinfo.resetDatabase.title', 'Reset Database')}
        </button>
      </div>
    </div>
  );
}

// ---- Library settings (auto-pdf, history depth, clear history) ----

/** One line for the index compaction: running, failed, or what it did. */
function compactLine(c: PdfIndexProgress['compact'], startError: string | null, t: TFn, lang: string): string {
  // i18n: a file size; {n} is a number with one decimal
  const gb = (n?: number) => t('settings.server.gb', '{n} GB', { n: ((n ?? 0) / 2 ** 30).toFixed(1) });
  const at = (ts?: number) => (ts ? fmtDate(ts * 1000, lang, { hour: '2-digit', minute: '2-digit' }) : '');
  if (startError) return t('settings.server.couldNotStart', 'Could not start: {error}', { error: startError });
  if (!c) return '';
  if (c.running) return t('settings.server.compactRunning', 'Compacting since {time} ({size}). Search keeps working; indexing resumes afterwards.', { time: at(c.started_at), size: gb(c.size_before) });
  if (c.error) return t('settings.server.compactFailed', 'Compaction failed: {error}', { error: c.error });
  const mins = Math.max(1, Math.round(((c.finished_at ?? 0) - (c.started_at ?? 0)) / 60));
  return t('settings.server.compactDone', 'Compacted {before} → {after} in {mins} min.', { before: gb(c.size_before), after: gb(c.size_after), mins });
}

type LibraryFileExtension = {
  extension: string;
  file_type: 'board' | 'pdf' | 'bios' | 'image';
  enabled: boolean;
  read_only: boolean;
};

function LibraryFileExtensionsEditor() {
  const [items, setItems] = useState<LibraryFileExtension[]>([]);
  const [draft, setDraft] = useState('');
  const [fileType, setFileType] = useState<LibraryFileExtension['file_type']>('board');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/file-extensions', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) {
        if (response.status === 403) throw new Error('Super Admin access required to manage supported file extensions.');
        if (response.status === 404) throw new Error('Extension management is available on the authenticated Central LAN server. This installation does not expose that API.');
        throw new Error('Could not load file extensions (HTTP ' + response.status + ').');
      }
      const body = await response.json() as { extensions?: LibraryFileExtension[] };
      if (!Array.isArray(body.extensions)) throw new Error('The server returned an invalid extension list.');
      setItems(body.extensions);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load file extensions.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const add = useCallback(() => {
    const raw = draft.trim().toLowerCase();
    const extension = raw.startsWith('.') ? raw : '.' + raw;
    if (!/^\.[a-z0-9][a-z0-9._-]{0,15}$/.test(extension)) {
      setError('Enter a valid extension, for example .brd or .kicad_pcb.');
      return;
    }
    if (['.exe','.dll','.com','.msi','.bat','.cmd','.ps1','.vbs','.js','.jse','.wsf','.scr','.sh','.php','.html','.htm','.svg'].includes(extension)) {
      setError('Executable or active-content file extensions are not allowed.');
      return;
    }
    if (items.some(item => item.extension.toLowerCase() === extension)) {
      setError(extension + ' is already in the list.');
      return;
    }
    setItems(current => [...current, {
      extension, file_type: fileType, enabled: true,
      read_only: fileType === 'pdf' || fileType === 'bios' || fileType === 'image',
    }].sort((a, b) => a.extension.localeCompare(b.extension)));
    setDraft(''); setError(''); setNotice('Extension added to the pending changes. Click Save to apply it.');
  }, [draft, fileType, items]);

  const save = useCallback(async () => {
    setSaving(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/file-extensions', {
        method: 'PUT', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extensions: items }),
      });
      if (!response.ok) {
        const message = await response.text();
        throw new Error(message || 'Could not save file extensions (HTTP ' + response.status + ').');
      }
      const body = await response.json() as { saved?: boolean };
      if (!body.saved) throw new Error('The server did not confirm the save.');
      setNotice('Supported file extensions saved. Run Scan now to index newly included files.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save file extensions.');
    } finally { setSaving(false); }
  }, [items]);

  return (
    <div className="settings-subsection" data-testid="library-file-extensions">
      <div className="settings-subsection-label">Supported File Extensions</div>
      <p className="settings-hint">Choose which file types the Library scanner indexes. Adding an extension does not install a parser; board files still need a compatible format parser.</p>
      {loading ? <div className="settings-pdfindex-stats">Loading extension registry…</div> : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0' }}>
            {items.map(item => (
              <span key={item.extension} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 8px', borderRadius: 6, background: 'var(--surface-2, #263449)', fontSize: 12 }}>
                <code>{item.extension}</code>
                <span style={{ opacity: .7 }}>{item.file_type}{item.read_only ? ' · read-only' : ''}</span>
                <button type="button" aria-label={'Remove ' + item.extension} title={'Remove ' + item.extension}
                  onClick={() => { setItems(current => current.filter(entry => entry.extension !== item.extension)); setNotice('Pending change — click Save to apply.'); }}
                  style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '0 2px' }}>×</button>
              </span>
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <input aria-label="New file extension" data-testid="new-file-extension" value={draft}
              onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
              placeholder=".brd" style={{ minWidth: 130, flex: '1 1 150px' }} />
            <select aria-label="File type" value={fileType} onChange={e => setFileType(e.target.value as LibraryFileExtension['file_type'])}>
              <option value="board">Board</option><option value="pdf">PDF</option>
              <option value="bios">BIOS (read-only)</option><option value="image">Image (read-only)</option>
            </select>
            <button type="button" className="settings-action-btn" onClick={add} disabled={!draft.trim()}>＋ Add Extension</button>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
            <button type="button" className="settings-action-btn" onClick={() => void load()} disabled={saving}>Reload</button>
            <button type="button" className="settings-action-btn active" onClick={() => void save()} disabled={saving || items.length === 0}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </>
      )}
      {error && <div className="settings-pdfindex-stats settings-pdfindex-err" role="alert">{error}</div>}
      {notice && <div className="settings-pdfindex-stats" role="status">{notice}</div>}
    </div>
  );
}

function LibrarySettingsSection() {
  const t = useT();
  const lang = useLanguage();
  const { autoPdf, historyDepth, recentItems, scanStatus, pdfIndexProgress, pdfIndexStats, pdfIndexState, pdfIndexReason, libraryLoadMode } = useDatabank();
  // Why the last "Index all / Continue" did not start a sweep, if it didn't.
  const [runError, setRunError] = useState<string | null>(null);
  const compact = pdfIndexProgress?.compact;
  const compactRunning = !!compact?.running;
  const [compactError, setCompactError] = useState<string | null>(null);
  const [depthDraft, setDepthDraft] = useState<string>(String(historyDepth));
  const scanRunning = scanStatus?.running ?? false;
  const pdfIndexRunning = pdfIndexProgress?.running ?? false;
  const hasPending = (pdfIndexStats?.pending ?? 0) > 0;
  const [forcing, setForcing] = useState(false);

  // Background auto-resume toggle (default ON server-side; null while loading).
  const [autoResume, setAutoResumeState] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void pdfIndexClient.getAutoResume().then((r) => { if (alive && r) setAutoResumeState(r.enabled); });
    return () => { alive = false; };
  }, []);
  const toggleAutoResume = useCallback(async (next: boolean) => {
    setAutoResumeState(next); // optimistic
    const r = await pdfIndexClient.setAutoResume(next);
    if (r) {
      setAutoResumeState(r.enabled);
      if (r.enabled) databankStore.startPdfIndexPolling();
    }
  }, []);

  const handleRestart = useCallback(async () => {
    await pdfIndexClient.restart();
    databankStore.startPdfIndexPolling();
  }, []);

  // Live indexer numbers. `pdfIndexProgress` is the running snapshot
  // (done/total/active workers/current file/started_at); `pdfIndexStats`
  // is the steady-state aggregate (indexed/pages/failed/pending). Show
  // both depending on running state.
  const indexPct = pdfIndexProgress && pdfIndexProgress.total > 0
    ? Math.round((pdfIndexProgress.done / pdfIndexProgress.total) * 100)
    : 0;
  const indexEta = pdfIndexProgress ? fmtIndexEta(pdfIndexProgress) : '';

  const handleForceReindex = useCallback(async () => {
    if (forcing) return;
    if (!confirm(t('settings.server.confirmForce', 'Force re-index ALL PDFs?\n\nThis resets every status row (indexed / empty / failed) back to "pending" and re-extracts text from scratch. Use this only after changing the watermark term list or upgrading the indexer. It takes hours on a large library and is NOT what you want for a regular rescan — for that, "Index all PDFs" is already additive.'))) return;
    setForcing(true);
    try {
      await pdfIndexClient.reindex('all');
      databankStore.startPdfIndexPolling();
    } finally {
      setForcing(false);
    }
  }, [forcing, t]);

  // Keep local draft in sync when the stored value changes externally
  useEffect(() => {
    setDepthDraft(String(historyDepth));
  }, [historyDepth]);

  const commitDepth = () => {
    const n = Math.floor(Number(depthDraft));
    if (!Number.isFinite(n) || n < 1) { setDepthDraft(String(historyDepth)); return; }
    databankStore.setHistoryDepth(n);
  };

  return (
    <div className="settings-subsection">
      <div className="settings-subsection-label">{t('settings.server.library', 'Library')}</div>

      {/* Scan / index actions — moved from the Library panel statsbar so the
       *  panel chrome stays focused on browsing. */}
      <LibraryFileExtensionsEditor />

      <div className="settings-row-field">
        <span>{t('settings.server.scanBoardsPdfs', 'Scan boards & PDFs')}</span>
        {scanRunning ? (
          <button
            className="settings-action-btn"
            onClick={() => databankStore.stopScan()}
          >
            {t('settings.server.stopScan', 'Stop scan')}
          </button>
        ) : (
          <button
            className="settings-action-btn"
            onClick={() => databankStore.triggerFileScan()}
          >
            {t('settings.server.scanNow', 'Scan now')}
          </button>
        )}
      </div>

      {/* Library load transport. Streaming = progressive gzipped NDJSON (rows
       *  appear as they arrive). Bulk API = one gzipped JSON download — often
       *  faster on slow connections, no progressive rows. Switching reloads. */}
      <div className="settings-row-field">
        <span title={t('settings.server.loadModeTitle', 'How the full library list is fetched. Streaming shows rows as they arrive; Bulk API downloads one compressed file (often faster on slow links). The stream also auto-falls-back to Bulk on failure. Changing this reloads the library.')}>
          {t('settings.server.loadMode', 'Library load mode')}
        </span>
        <span className="settings-pdfindex-actions">
          <button
            className={`settings-action-btn${libraryLoadMode === 'stream' ? ' active' : ''}`}
            onClick={() => databankStore.setLibraryLoadMode('stream')}
          >
            {/* i18n: library load transport: rows arrive progressively */ t('settings.server.streaming', 'Streaming')}
          </button>
          <button
            className={`settings-action-btn${libraryLoadMode === 'bulk' ? ' active' : ''}`}
            onClick={() => databankStore.setLibraryLoadMode('bulk')}
          >
            {/* i18n: library load transport: one compressed download */ t('settings.server.bulkApi', 'Bulk API')}
          </button>
        </span>
      </div>

      {/* PDF text indexing — verbose status when running, summary when idle.
       *  The "Index all PDFs" trigger is additive (processes only `pending`
       *  rows); the separate Force row below resets every row first. */}
      <div className="settings-pdfindex-card">
        <div className="settings-pdfindex-header">
          <span className="settings-pdfindex-label">{t('settings.server.pdfIndexing', 'PDF text indexing')}</span>
          <span className="settings-pdfindex-actions">
            {pdfIndexRunning ? (
              <button
                className="settings-action-btn settings-pdfindex-stop"
                onClick={() => pdfIndexClient.stop()}
                title={t('settings.server.stopIndexerTitle', 'Stop the indexer. Files already in progress finish their current page; the rest stay pending and resume when you continue.')}
              >
                {t('settings.server.stop', 'Stop')}
              </button>
            ) : (
              <button
                className="settings-action-btn"
                onClick={async () => { setRunError(await databankStore.runPdfIndex()); }}
                title={hasPending
                  ? t('settings.server.continueTitle', 'Continue indexing the remaining pending PDFs from where it left off.')
                  : t('settings.server.indexAllTitle', 'Index all PDFs (extract searchable text).')}
              >
                {hasPending ? /* i18n: button: resume PDF indexing where it stopped */ t('settings.server.continue', 'Continue') : t('settings.server.indexAll', 'Index all PDFs')}
              </button>
            )}
            <button
              className="settings-action-btn"
              onClick={handleRestart}
              title={t('settings.server.restartTitle', 'Stop the current sweep and start a fresh pass over all pending PDFs. Keeps already-indexed files (not a reset).')}
            >
              {t('settings.server.restart', 'Restart')}
            </button>
          </span>
        </div>

        {pdfIndexState === 'unavailable' ? (
          <div className="settings-pdfindex-stats settings-pdfindex-err" data-testid="pdf-index-unavailable">
            {t('settings.server.notAvailable', 'Not available: {reason}.', { reason: pdfIndexReason ?? '' })}
          </div>
        ) : runError ? (
          <div className="settings-pdfindex-stats settings-pdfindex-err">{t('settings.server.couldNotStart', 'Could not start: {error}', { error: runError })}</div>
        ) : null}
        {pdfIndexRunning && pdfIndexProgress && pdfIndexProgress.total === 0 && pdfIndexProgress.done === 0 ? (
          // The server lists the library before it knows the total; "0 / 0"
          // there read as "nothing to do" while it was counting.
          <div className="settings-pdfindex-stats">{t('settings.server.counting', 'Counting files to index…')}</div>
        ) : pdfIndexRunning && pdfIndexProgress ? (
          <>
            <div className="settings-pdfindex-bar">
              <div className="settings-pdfindex-fill" style={{ width: `${indexPct}%` }} />
            </div>
            <div className="settings-pdfindex-stats">
              <span>{t('settings.server.progress', '{done, number} / {total, number} ({pct}%)', { done: pdfIndexProgress.done, total: pdfIndexProgress.total, pct: indexPct })}</span>
              {pdfIndexProgress.workers > 0 && (
                <span>{t('settings.server.threads', ' · {active}/{workers} threads', { active: pdfIndexProgress.active_workers, workers: pdfIndexProgress.workers })}</span>
              )}
              {pdfIndexProgress.errors > 0 && (
                <span className="settings-pdfindex-err">{/* i18n: short error count appended to a status line; "err" = errors */ t('settings.server.errCount', ' · {n} err', { n: pdfIndexProgress.errors })}</span>
              )}
              {indexEta && <span> · {indexEta}</span>}
            </div>
            {pdfIndexProgress.current_file && (
              <div className="settings-pdfindex-file" title={pdfIndexProgress.current_file} translate="no">
                {pdfIndexProgress.current_file}
              </div>
            )}
          </>
        ) : pdfIndexStats ? (
          <div className="settings-pdfindex-stats">
            <span>{t('settings.server.indexed', '{n, number} indexed', { n: pdfIndexStats.indexed })}</span>
            <span>{t('settings.server.pages', ' · {n, number} pages', { n: pdfIndexStats.pages })}</span>
            {pdfIndexStats.pending > 0 && <span>{t('settings.server.pending', ' · {n, number} pending', { n: pdfIndexStats.pending })}</span>}
            {pdfIndexStats.failed > 0 && (
              <span className="settings-pdfindex-err">{t('settings.server.failed', ' · {n} failed', { n: pdfIndexStats.failed })}</span>
            )}
            {(pdfIndexStats.given_up ?? 0) > 0 && (
              <span title={t('settings.server.givenUpTitle', "Files that failed three times are no longer retried automatically. Retry them from the Library's failed list, or they are retried when the file changes.")}>
                {t('settings.server.givenUp', ' ({n} no longer retried)', { n: pdfIndexStats.given_up })}
              </span>
            )}
          </div>
        ) : null}
      </div>

      <div className="settings-row-field">
        <span title={t('settings.server.forceTitle', 'Resets every PDF status row back to pending and re-extracts text from scratch. Hours on a large library — use only after changing the watermark term list or upgrading the indexer.')}>
          {t('settings.server.forceLabel', 'Force re-index everything')}
        </span>
        <button
          className="settings-action-btn settings-action-danger"
          disabled={forcing || pdfIndexRunning}
          onClick={handleForceReindex}
        >
          {forcing ? '…' : t('settings.server.forceBtn', 'Force re-index')}
        </button>
      </div>

      <div className="settings-row-field">
        <span title={t('settings.server.compactTitle', "Rewrites the index file into one fresh, contiguous copy. Keeps every indexed page — nothing is extracted again. Use it when search or the index counters are slow on a NAS: on btrfs (Synology's default) the file fragments over time and every read pays for it. Needs free space for a second copy; indexing pauses meanwhile, search keeps working.")}>
          {t('settings.server.compactLabel', 'Compact index file')}
        </span>
        <button
          className="settings-action-btn"
          data-testid="pdf-index-compact"
          disabled={compactRunning}
          onClick={async () => { setCompactError(await databankStore.compactPdfIndex()); }}
        >
          {compactRunning ? t('settings.server.compacting', 'Compacting…') : /* i18n: button: rewrite the search-index file into one contiguous copy */ t('settings.server.compact', 'Compact')}
        </button>
      </div>
      {(compactRunning || compactError || compact?.finished_at) && (
        <div className="settings-pdfindex-stats" data-testid="pdf-index-compact-state">
          {compactLine(compact, compactError, t, lang)}
        </div>
      )}

      <label className="settings-row-toggle">
        <input
          type="checkbox"
          checked={autoResume ?? true}
          disabled={autoResume === null}
          onChange={(e) => void toggleAutoResume(e.target.checked)}
        />
        <span title={t('settings.server.autoResumeTitle', 'When on, the indexer continues any pending PDFs automatically — on server start and after a scan finds new PDFs — without pressing anything.')}>
          {t('settings.server.autoResume', 'Auto-index PDFs in the background')}
        </span>
      </label>

      <label className="settings-row-toggle">
        <input
          type="checkbox"
          checked={autoPdf}
          onChange={(e) => databankStore.setAutoPdf(e.target.checked)}
        />
        <span>{t('settings.server.autoPdf', 'Auto-load bound PDFs when opening a board')}</span>
      </label>

      <label className="settings-row-field">
        <span>{t('settings.server.recentHistoryDepth.title', 'Recent history depth')}</span>
        <input
          type="number"
          min={1}
          max={100}
          step={1}
          value={depthDraft}
          onChange={(e) => setDepthDraft(e.target.value)}
          onBlur={commitDepth}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      </label>

      <div className="settings-row-field">
        <span>{t('settings.server.recentHistory', 'Recent history ({n, plural, one {# item} other {# items}})', { n: recentItems.length })}</span>
        <button
          className="settings-action-btn"
          disabled={recentItems.length === 0}
          onClick={() => databankStore.clearHistory()}
        >
          {/* i18n: button: empties the recent-files history */ t('settings.server.clear', 'Clear')}
        </button>
      </div>
    </div>
  );
}

// ---- Scroll bindings editor (click a pill to cycle its action) ----
//
// One editor for both surfaces. Slots are independent — two of them may hold
// the same action — so this is a per-slot picker, not the old drag-to-swap
// permutation (which is what forced Shift+Scroll onto zoom whenever bare
// scroll panned, issue #40). Mirrored on the home dashboard in
// components/home/HomeBackdrop.tsx; labels and colours come from
// store/scroll-bindings.ts so the two cannot drift.

function SlotBindingsEditor<A extends ScrollAction>({ surface, slots, actions, value, onChange, onReset }: {
  surface: 'board' | 'pdf';
  slots: readonly ScrollSlot[];
  actions: readonly A[];
  value: Record<ScrollSlot, A>;
  onChange: (slot: ScrollSlot, action: A) => void;
  /** Present while the layout differs from the default. */
  onReset?: () => void;
}) {
  const t = useT();
  return (
    <div className="scroll-bindings-editor" data-testid={`scroll-bindings-${surface}`}>
      <div className="scroll-bindings-grid">
        {slots.map(slot => {
          const action = value[slot];
          return (
            <div key={slot} className="scroll-binding-slot">
              <span className="scroll-binding-modifier">{t(SLOT_LABEL[slot])}</span>
              <button
                type="button"
                className="scroll-binding-pill"
                style={{ '--pill-color': ACTION_COLOR[action] } as React.CSSProperties}
                data-testid={`scroll-slot-${surface}-${slot}`}
                data-action={action}
                title={t('scroll.pill.title', '{slot}: {action} — click to change', { slot: t(SLOT_LABEL[slot]), action: t(ACTION_LABEL[action]) })}
                onClick={() => onChange(slot, nextAction(actions, action))}
              >
                {t(ACTION_LABEL[action])}
              </button>
            </div>
          );
        })}
      </div>
      {value.shift !== 'pan' && (
        <p className="settings-hint scroll-bindings-note" data-testid={`scroll-note-${surface}`}>{t(SHIFT_SCROLL_NOTE)}</p>
      )}
      {onReset && (
        <button className="scroll-bindings-reset" onClick={onReset}>{t('settings.navigation.resetDefault', 'Reset to default')}</button>
      )}
    </div>
  );
}

function ScrollBindingsEditor() {
  const [bindings, setBindings] = useState<ScrollBindings>(loadScrollBindings);

  // Re-sync when any other surface (HomeBackdrop, WelcomeSetup, DebugPanel,
  // PDF toolbar swap) changes the bindings while this editor is mounted.
  useEffect(() => {
    const onChange = () => setBindings(loadScrollBindings());
    window.addEventListener(SCROLL_BINDINGS_EVENT, onChange);
    return () => window.removeEventListener(SCROLL_BINDINGS_EVENT, onChange);
  }, []);

  const save = useCallback((next: ScrollBindings) => {
    setBindings(next);
    saveScrollBindings(next);
  }, []);

  const isDefault = sameScrollBindings(bindings, DEFAULT_SCROLL_BINDINGS);
  return (
    <SlotBindingsEditor
      surface="pdf"
      slots={SCROLL_SLOTS}
      actions={SCROLL_ACTIONS}
      value={bindings}
      onChange={(slot, action) => save({ ...bindings, [slot]: action })}
      onReset={isDefault ? undefined : () => save(DEFAULT_SCROLL_BINDINGS)}
    />
  );
}

// ---- PDF render quality selector ----
// The same four presets as the start page's PDF card (store/pdf-quality.ts).

function PdfQualitySelector() {
  const t = useT();
  const quality = usePdfQuality();
  const cfg = getPdfQualityConfig(quality);
  return (
    <div className="pdf-quality-selector">
      <div className="settings-btn-group">
        {PDF_RENDER_QUALITY_OPTIONS.map(q => (
          <button
            key={q}
            className={`settings-btn-option${quality === q ? ' active' : ''}`}
            onClick={() => setPdfQuality(q)}
            title={pdfQualityDescription(q)}
            data-testid={`settings-pdf-quality-${q}`}
          >
            {t(PDF_QUALITY_LABELS[q])}
          </button>
        ))}
      </div>
      <p className="settings-hint">{pdfQualityDescription(quality)}</p>
      <div className="pdf-quality-details" translate="no">
        <span>{/* i18n: technical readout under the PDF quality preset: render scale of the page and its neighbours, and the page cache size; "MP" = megapixels */ t('settings.pdf.presetDetail', 'Page up to {main}× · neighbours {near}× near, {far}× far · cache {pages} pages / {mp} MP', { main: cfg.maxMainTier, near: cfg.maxAdjTier, far: cfg.neighbourFarTier, pages: cfg.cacheMaxEntries, mp: Math.round(cfg.cacheMaxPixels / 1_000_000) })}</span>
      </div>
    </div>
  );
}

// ---- Selected pins on the light schemes ----

const LIGHT_SELECTION_OPTIONS: { id: LightSelectionStyle; label: MessageRef; title: MessageRef }[] = [
  // i18n: how the selected net's pins are marked on a light colour scheme — like a highlighter pen
  { id: 'highlighter', label: msg('settings.selection.lightSelection.highlighter', 'Highlighter'), title: msg('settings.selection.lightSelection.highlighterHint', 'A yellow halo behind each pin, the pin in its own colour, a thin ink ring') },
  // i18n: pins filled solid, like ink
  { id: 'ink', label: msg('settings.selection.lightSelection.ink', 'Ink pins'), title: msg('settings.selection.lightSelection.inkHint', 'Each pin filled solid ink with a white rim') },
  // i18n: both: solid pins on a highlighter halo
  { id: 'inkHighlighter', label: msg('settings.selection.lightSelection.inkHighlighter', 'Ink on highlighter'), title: msg('settings.selection.lightSelection.inkHighlighterHint', 'Each pin filled solid ink on a yellow halo') },
];

/** How the selected net's pins are marked on Light and Atari, where a coloured
 *  glow does not show on paper. Other schemes keep their glow. */
function LightSelectionStyleRow({ value, onUpdate }: { value: LightSelectionStyle; onUpdate: DraftUpdater }) {
  const t = useT();
  useEffect(() => { recordRenderedField('lightSelectionStyle'); }, []);
  const { hidden, matched } = useFieldSearchState('lightSelectionStyle');
  if (hidden) return null;
  return (
    <div className={`settings-row${matched ? ' settings-search-match' : ''}`}
      title={t('settings.selection.lightSelectionStyle.hint', 'How the pins of the selected net are marked on the light schemes (Light, Atari)')}>
      <label className="settings-label">{t('settings.selection.lightSelectionStyle.label', 'Selected pins on light schemes')}</label>
      <div className="settings-btn-group">
        {LIGHT_SELECTION_OPTIONS.map(o => (
          <button key={o.id} type="button" title={t(o.title)}
            className={`settings-btn-option${value === o.id ? ' active' : ''}`}
            data-testid={`settings-light-sel-${o.id}`}
            onClick={() => onUpdate({ lightSelectionStyle: o.id })}>
            {t(o.label)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Bottom-side flip: which way a board turns over (after IvanLev/BoardRipper
 *  36aef600; the default stays top–bottom, what every install had). */
function LayersOnOpenRow({ value, onUpdate }: { value: 'auto' | 'all' | 'outer' | 'none'; onUpdate: DraftUpdater }) {
  const t = useT();
  useEffect(() => { recordRenderedField('layersOnOpen'); }, []);
  const { hidden, matched } = useFieldSearchState('layersOnOpen');
  if (hidden) return null;
  const options: { id: 'auto' | 'all' | 'outer' | 'none'; label: string; title: string }[] = [
    { id: 'auto', label: t('settings.layersOnOpen.auto', 'Auto'), title: t('settings.layersOnOpen.autoTitle', 'Every layer; inner layers off while routing follows the side') },
    { id: 'all', label: t('settings.layersOnOpen.all', 'All'), title: t('settings.layersOnOpen.allTitle', 'Every copper layer on') },
    { id: 'outer', label: t('settings.layersOnOpen.outer', 'Outer'), title: t('settings.layersOnOpen.outerTitle', 'Top and bottom copper only') },
    { id: 'none', label: t('settings.layersOnOpen.none', 'None'), title: t('settings.layersOnOpen.noneTitle', 'No copper layer; switch them on in the Layers tab') },
  ];
  return (
    <div className={`settings-row${matched ? ' settings-search-match' : ''}`}
      title={t('settings.layersOnOpen.title', 'Which copper layers show when a layered board opens. A board whose layers you switched keeps its own while "Remember layers per board" is on.')}>
      <label className="settings-label">{t('settings.layersOnOpen.label', 'Layers on open')}</label>
      <div className="settings-btn-group">
        {options.map(o => (
          <button key={o.id} type="button" title={o.title}
            className={`settings-btn-option${value === o.id ? ' active' : ''}`}
            data-testid={`settings-layers-on-open-${o.id}`}
            onClick={() => onUpdate({ layersOnOpen: o.id })}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function BottomFlipRow({ value, onUpdate }: { value: 'horizontal' | 'vertical'; onUpdate: DraftUpdater }) {
  const t = useT();
  useEffect(() => { recordRenderedField('bottomFlip'); }, []);
  const { hidden, matched } = useFieldSearchState('bottomFlip');
  if (hidden) return null;
  const options: { id: 'horizontal' | 'vertical'; label: string; title: string }[] = [
    { id: 'vertical', label: t('settings.bottomFlip.vertical', 'Top–bottom'), title: t('settings.bottomFlip.verticalTitle', 'Turn the board over top to bottom: the bottom view is mirrored up and down') },
    { id: 'horizontal', label: t('settings.bottomFlip.horizontal', 'Left–right'), title: t('settings.bottomFlip.horizontalTitle', 'Turn the board over like a page: the bottom view is mirrored left to right') },
  ];
  return (
    <div className={`settings-row${matched ? ' settings-search-match' : ''}`}
      title={t('settings.bottomFlip.title', "How the board turns over when you switch to the bottom side. Applies to boards opened from now on; the ⋯ menu's flip-axis item still changes it for one board.")}>
      <label className="settings-label">{t('settings.bottomFlip.label', 'Bottom side flip')}</label>
      <div className="settings-btn-group">
        {options.map(o => (
          <button key={o.id} type="button" title={o.title}
            className={`settings-btn-option${value === o.id ? ' active' : ''}`}
            data-testid={`settings-bottom-flip-${o.id}`}
            onClick={() => onUpdate({ bottomFlip: o.id })}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- PDF render mode selector ----

const RENDER_MODE_LABELS: Record<'auto' | 'standard' | 'always-tile', MessageRef> = {
  // i18n: PDF render mode: the viewer decides between tiles and one full page
  auto: msg('settings.pdf.renderModeOption.auto', 'Auto'),
  // i18n: PDF render mode: always one full-page canvas
  standard: msg('settings.pdf.renderModeOption.standard', 'Standard'),
  // i18n: PDF render mode: always draw the page as 1024-px tiles
  'always-tile': msg('settings.pdf.renderModeOption.alwaysTile', 'Always tile'),
};

const RENDER_MODE_DESCRIPTIONS: Record<'auto' | 'standard' | 'always-tile', MessageRef> = {
  auto: msg('settings.pdf.renderModeOption.autoHint', 'Tile above 1.05× zoom for crisp text at deep zoom. Full page below.'),
  standard: msg('settings.pdf.renderModeOption.standardHint', 'Always render the full page into one canvas (Firefox-style). Smoother during pinch/zoom; pixels go soft past ~5–6× zoom on A4. Default.'),
  'always-tile': msg('settings.pdf.renderModeOption.alwaysTileHint', 'Always tile. Mostly an escape hatch for debugging — rarely useful.'),
};

function PdfRenderModeSelector() {
  const t = useT();
  const mode = useSyncExternalStore(
    cb => renderSettingsStore.subscribe(cb),
    () => renderSettingsStore.settings.pdfRenderMode,
  );

  const handleChange = useCallback((next: 'auto' | 'standard' | 'always-tile') => {
    renderSettingsStore.setPdfRenderMode(next);
  }, []);

  return (
    <div className="pdf-quality-selector">
      <div className="settings-btn-group">
        {(['auto', 'standard', 'always-tile'] as const).map(m => (
          <button
            key={m}
            className={`settings-btn-option${mode === m ? ' active' : ''}`}
            onClick={() => handleChange(m)}
            title={t(RENDER_MODE_DESCRIPTIONS[m])}
          >
            {t(RENDER_MODE_LABELS[m])}
          </button>
        ))}
      </div>
      <p className="settings-hint">{t(RENDER_MODE_DESCRIPTIONS[mode])}</p>
    </div>
  );
}

/** Format the stored filter array into a textarea-friendly string (one term per line). */
function formatWatermarkFilter(terms: string[]): string {
  return terms.join('\n');
}

/** Parse a textarea value into normalised filter terms (split on newline OR comma). */
function parseWatermarkFilter(raw: string): string[] {
  return raw.split(/[\n,]/).map(it => it.trim()).filter(it => it.length > 0);
}

function PdfWatermarkFilterEditor() {
  const t = useT();
  const storedTerms = renderSettingsStore.globalSettings.pdfWatermarkFilter;
  const [value, setValue] = useState(() => formatWatermarkFilter(storedTerms));
  // Track the terms that were committed while this editor instance was mounted.
  // Used to detect when the list changed so we can surface the reindex prompt.
  const committedRef = useRef<string[]>(storedTerms);
  const [showReindex, setShowReindex] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  // Dirty when the textarea would commit to a different terms list than what's stored.
  const pendingTerms = parseWatermarkFilter(value);
  const dirty =
    pendingTerms.length !== storedTerms.length ||
    pendingTerms.some((term, i) => term !== storedTerms[i]);

  const commit = useCallback(() => {
    const next = parseWatermarkFilter(value);
    // Also pushes the list to the backend so the pdfium indexer uses it.
    setWatermarkTerms(next);
    // Normalise the textarea to the canonical form so the dirty flag clears.
    setValue(formatWatermarkFilter(next));

    // Detect whether the committed terms changed vs the last commit.
    const prev = committedRef.current;
    const changed = next.length !== prev.length || next.some((term, i) => term !== prev[i]);
    committedRef.current = next;
    if (changed) setShowReindex(true);
  }, [value]);

  const revert = useCallback(() => {
    setValue(formatWatermarkFilter(storedTerms));
  }, [storedTerms]);

  const handleReindex = useCallback(async () => {
    setReindexing(true);
    try {
      await pdfIndexClient.reindexWatermark();
      databankStore.startPdfIndexPolling();
      boardStore.addToast(t('settings.pdf.reindexToast', 'Re-indexing PDFs with updated watermark terms…'), 'info');
    } catch {
      boardStore.addToast(t('settings.pdf.reindexFailedToast', 'Failed to start reindex — check backend connection.'), 'error');
    } finally {
      setReindexing(false);
      setShowReindex(false);
    }
  }, [t]);

  return (
    <div className="pdf-watermark-filter">
      <textarea
        className="settings-text-input pdf-watermark-textarea"
        rows={4}
        value={value}
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => {
          // Ctrl / Cmd + Enter = save (plain Enter inserts a newline)
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            commit();
          }
        }}
        placeholder={t('settings.pdf.watermarkPlaceholder', 'One term per line\n(commas also accepted)')}
        spellCheck={false}
      />
      <div className="pdf-watermark-actions">
        <button
          type="button"
          className="settings-btn-option pdf-watermark-save"
          onClick={commit}
          disabled={!dirty}
          title={dirty ? t('settings.pdf.watermarkSaveTitle', 'Save watermark filter (Ctrl/Cmd + Enter)') : t('settings.pdf.noUnsaved', 'No unsaved changes')}
        >
          {dirty ? t('settings.pdf.save', 'Save') : /* i18n: button state after saving: nothing left to save */ t('settings.pdf.saved', 'Saved')}
        </button>
        {dirty && (
          <button
            type="button"
            className="settings-btn-option pdf-watermark-revert"
            onClick={revert}
            title={t('settings.pdf.discardTitle', 'Discard changes')}
          >
            {t('settings.pdf.revert', 'Revert')}
          </button>
        )}
      </div>
      {showReindex && hasBackend() && (
        <div className="pdf-watermark-reindex-prompt">
          <span className="pdf-watermark-reindex-hint">
            {t('settings.pdf.reindexPrompt', 'Watermark terms changed — reindex PDFs to apply?')}
          </span>
          <button
            type="button"
            className="settings-btn-option pdf-watermark-reindex-btn"
            onClick={handleReindex}
            disabled={reindexing}
            title={t('settings.pdf.reindexTitle', 'Reset and re-run PDF text indexing with the new watermark terms')}
          >
            {reindexing ? t('settings.pdf.starting', 'Starting…') : t('settings.pdf.reindexPdfs', 'Reindex PDFs')}
          </button>
          <button
            type="button"
            className="settings-btn-option pdf-watermark-reindex-dismiss"
            onClick={() => setShowReindex(false)}
            title={t('settings.pdf.dismissTitle', 'Dismiss — reindex later')}
          >
            {t('settings.pdf.dismiss', 'Dismiss')}
          </button>
        </div>
      )}
      <p className="settings-hint">
        {t('settings.pdf.watermarkHint', 'One term per line (or comma-separated). Matches ignore case and whitespace, so "www.chinafix.com" catches "w w w . c h i n a f i x . c o m". Matching text is erased before rendering. Press Ctrl/Cmd + Enter to save.')}
      </p>
    </div>
  );
}

// ---- Board scroll bindings editor ----
//
// The board's slots live in three render-settings keys (twoFingerPan is the
// bare slot). The ⌘ slot is shown on macOS only: elsewhere `metaKey` is the
// Windows key, and Ctrl is the pinch/fast-zoom path that cannot be
// reassigned.

const BOARD_SLOTS: readonly ScrollSlot[] = isMacPlatform ? ['bare', 'shift', 'meta'] : ['bare', 'shift'];

function BoardScrollBindingsEditor({ draft, onUpdate }: { draft: BoardScrollSettings; onUpdate: DraftUpdater }) {
  const bindings = boardScrollBindings(draft);
  const isDefault = bindings.bare === DEFAULT_BOARD_SCROLL_BINDINGS.bare
    && bindings.shift === DEFAULT_BOARD_SCROLL_BINDINGS.shift
    && bindings.meta === DEFAULT_BOARD_SCROLL_BINDINGS.meta;
  return (
    <SlotBindingsEditor
      surface="board"
      slots={BOARD_SLOTS}
      actions={BOARD_SCROLL_ACTIONS}
      value={bindings}
      onChange={(slot, action) => onUpdate(boardScrollSettings({ ...bindings, [slot]: action }))}
      onReset={isDefault ? undefined : () => onUpdate(boardScrollSettings(DEFAULT_BOARD_SCROLL_BINDINGS))}
    />
  );
}

// ---- Board drag bindings editor ----

type BoardDragAction = 'pan' | 'zoom';
const BOARD_DRAG_ACTIONS: BoardDragAction[] = ['pan', 'zoom'];

const BOARD_DRAG_MODIFIER_KEYS = ['bare', 'shift'] as const;
type BoardDragModifier = typeof BOARD_DRAG_MODIFIER_KEYS[number];
const BOARD_DRAG_MODIFIER_LABELS: Record<BoardDragModifier, MessageRef> = {
  // i18n: mouse gesture: dragging with the left button held
  bare: msg('settings.navigation.leftDrag', 'Left-drag'),
  // i18n: mouse gesture: Shift held while dragging with the left button
  shift: msg('settings.navigation.shiftLeftDrag', 'Shift + Left-drag'),
};

function BoardDragBindingsEditor({ dragToZoom, onUpdate }: { dragToZoom: boolean; onUpdate: DraftUpdater }) {
  const t = useT();
  // Derive bindings: bare=zoom when dragToZoom, else bare=pan
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bindings: Record<BoardDragModifier, BoardDragAction> = {
    bare: dragToZoom ? 'zoom' : 'pan',
    shift: dragToZoom ? 'pan' : 'zoom',
  };

  const [dragging, setDragging] = useState<BoardDragAction | null>(null);
  const [dragOver, setDragOver] = useState<BoardDragModifier | null>(null);

  const handleDragStart = useCallback((e: React.DragEvent, action: BoardDragAction) => {
    setDragging(action);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', action);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, slot: BoardDragModifier) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(slot);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent, targetSlot: BoardDragModifier) => {
    e.preventDefault();
    setDragOver(null);
    setDragging(null);
    const action = e.dataTransfer.getData('text/plain') as BoardDragAction;
    if (!BOARD_DRAG_ACTIONS.includes(action)) return;
    const sourceSlot = BOARD_DRAG_MODIFIER_KEYS.find(k => bindings[k] === action);
    if (!sourceSlot || sourceSlot === targetSlot) return;
    // Swapping bare and shift means toggling dragToZoom
    onUpdate({ dragToZoom: targetSlot === 'bare' && action === 'zoom' });
  }, [bindings, onUpdate]);

  const handleDragEnd = useCallback(() => { setDragging(null); setDragOver(null); }, []);

  return (
    <div className="scroll-bindings-editor">
      <div className="scroll-bindings-grid">
        {BOARD_DRAG_MODIFIER_KEYS.map(slot => {
          const action = bindings[slot];
          const isOver = dragOver === slot;
          return (
            <div key={slot} className={`scroll-binding-slot${isOver ? ' drag-over' : ''}`}
              onDragOver={e => handleDragOver(e, slot)}
              onDragLeave={() => setDragOver(null)}
              onDrop={e => handleDrop(e, slot)}>
              <span className="scroll-binding-modifier">{t(BOARD_DRAG_MODIFIER_LABELS[slot])}</span>
              <span
                className={`scroll-binding-pill${dragging === action ? ' dragging' : ''}`}
                style={{ '--pill-color': ACTION_COLOR[action] } as React.CSSProperties}
                draggable onDragStart={e => handleDragStart(e, action)} onDragEnd={handleDragEnd}>
                {t(ACTION_LABEL[action])}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---- PDF inertia toggle ----

function PdfInertiaToggle() {
  const t = useT();
  const [enabled, setEnabled] = useState(loadPdfInertia);
  const toggle = useCallback(() => {
    const next = !enabled;
    setEnabled(next);
    try { localStorage.setItem(PDF_INERTIA_KEY, String(next)); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('pdf-inertia-changed'));
  }, [enabled]);
  return (
    <div className="settings-row settings-toggle-row" title={t('settings.pdf.inertia.hint', 'Continue panning with momentum after releasing the drag. When disabled, panning stops immediately on release. Note: trackpad scroll momentum is controlled by your OS settings and cannot be disabled by the app')}>
      <label className="settings-label">{/* i18n: the PDF keeps gliding after a drag is released */ t('settings.pdf.inertia.label', 'Inertia')}</label>
      <input type="checkbox" checked={enabled} onChange={toggle} />
    </div>
  );
}

// ---- Main panel ----

type SettingsMode = 'global' | 'board';

/**
 * Prominent cache-control bar at the top of the Settings panel. Three
 * scoped actions so the user doesn't have to wipe the whole database to
 * see the effect of a parser fix or a stale render.
 */
function CacheControlBar({ hasBoard }: { hasBoard: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState<null | 'reparse' | 'boards' | 'pdf'>(null);

  const run = async (tag: 'reparse' | 'boards' | 'pdf', fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(tag);
    try { await fn(); } finally { setBusy(null); }
  };

  return (
    <div className="settings-cache-bar" role="group" aria-label={t('settings.troubleshooting.cacheLabel', 'Cache control')}>
      <div className="settings-cache-bar-title">{/* i18n: heading of the cache-reset buttons */ t('settings.troubleshooting.cache', 'Cache')}</div>
      <div className="settings-cache-bar-buttons">
        <button
          className="settings-cache-btn"
          onClick={() => run('reparse', () => boardStore.reparseActiveBoard())}
          disabled={!hasBoard || busy !== null}
          title={t('settings.troubleshooting.reparseTitle', "Delete the cache entry for the current board and re-run the parser on it. Fastest way to pick up a parser fix on the file you're looking at.")}
        >
          {busy === 'reparse' ? t('settings.troubleshooting.reparsing', 'Re-parsing…') : t('settings.troubleshooting.reparse', 'Re-parse current')}
        </button>
        <button
          className="settings-cache-btn"
          onClick={() => run('boards', () => boardStore.resetBoardCaches())}
          disabled={busy !== null}
          title={t('settings.troubleshooting.resetBoardsTitle', 'Clear all cached parsed boards from IndexedDB and re-parse every open tab. PDF caches are left alone.')}
        >
          {busy === 'boards' ? t('settings.troubleshooting.clearing', 'Clearing…') : t('settings.troubleshooting.resetBoards', 'Reset board caches')}
        </button>
        <button
          className="settings-cache-btn"
          onClick={() => run('pdf', () => boardStore.resetPdfCaches())}
          disabled={busy !== null}
          title={t('settings.troubleshooting.resetPdfTitle', 'Clear cached PDF text, tile bitmaps, font glyphs, and watermark skip sets. Board parses are left alone.')}
        >
          {busy === 'pdf' ? t('settings.troubleshooting.clearing', 'Clearing…') : t('settings.troubleshooting.resetPdf', 'Reset PDF caches')}
        </button>
      </div>
    </div>
  );
}

/**
 * Wipes every preference this browser stored and reloads — the way back from
 * a setting that broke the board, without clearing site data by hand. Two
 * clicks: the first arms it, the second (within 5 s) runs it.
 */
function LocalSettingsResetBar() {
  const t = useT();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <div className="settings-cache-bar" role="group" aria-label={t('settings.troubleshooting.localSettings', 'Local settings')}>
      <div className="settings-cache-bar-title">{t('settings.troubleshooting.localSettings', 'Local settings')}</div>
      <div className="settings-cache-hint">
        {t('settings.troubleshooting.localSettingsHint', 'Every setting this browser saved — view, theme, layout, panels — back to its default, then the page reloads. Recent files, favourites, history, worklists, bookmarks and cached boards are kept.')}
      </div>
      <div className="settings-cache-bar-buttons">
        <button
          className={`settings-cache-btn${armed ? ' settings-cache-btn-danger' : ''}`}
          data-testid="reset-local-settings"
          onClick={() => { if (armed) resetLocalSettings(); else setArmed(true); }}
        >
          {armed ? t('settings.troubleshooting.resetArmed', 'Click again to reset and reload') : t('settings.troubleshooting.resetLocal', 'Reset all local settings')}
        </button>
      </div>
    </div>
  );
}

export function SettingsPanel() {
  const t = useT();
  // The active file name only, not the whole board snapshot.
  const activeFileName = useSyncExternalStore(subscribeBoardName, getBoardFileName);
  const hasBoard = !!activeFileName;

  // Mode: global settings vs per-board overrides
  const [mode, setMode] = useState<SettingsMode>('global');
  // Force mode to global when no board is open
  const effectiveMode = hasBoard ? mode : 'global';
  const isBoardMode = effectiveMode === 'board';

  const baselineRef = useRef<RenderSettings>(
    isBoardMode ? renderSettingsStore.boardSnapshot() : renderSettingsStore.globalSnapshot()
  );
  const [draft, setDraft] = useState<RenderSettings>(() =>
    isBoardMode ? renderSettingsStore.boardSnapshot() : renderSettingsStore.globalSnapshot()
  );
  const [previewing, setPreviewing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const previewingRef = useRef(previewing);
  previewingRef.current = previewing;
  // What the draft stands for: global⊕board in board mode, global otherwise.
  // The store layers board overrides / the theme on top accordingly.
  const previewLayer = isBoardMode ? 'board' as const : 'global' as const;
  const previewLayerRef = useRef(previewLayer);
  previewLayerRef.current = previewLayer;

  // Reset draft/baseline when mode changes
  useEffect(() => {
    const snap = isBoardMode ? renderSettingsStore.boardSnapshot() : renderSettingsStore.globalSnapshot();
    baselineRef.current = structuredClone(snap);
    setDraft(structuredClone(snap));
    setDirty(false);
    if (previewing) { renderSettingsStore.endPreview(); setPreviewing(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveMode, activeFileName]);

  // Tabs + collapsible sections
  const [activeTab, setActiveTabState] = useState<SettingsTabId>(() => loadActiveTab());
  const [openSections, setOpenSections] = useState<Set<SectionId>>(() => loadOpenSections(loadActiveTab()));

  // Persist open sections per tab whenever they change.
  useEffect(() => {
    saveOpenSections(activeTab, openSections);
  }, [activeTab, openSections]);

  const setActiveTab = useCallback((id: SettingsTabId) => {
    setActiveTabState(id);
    saveActiveTab(id);
    setOpenSections(loadOpenSections(id));
  }, []);

  const [focusedSection, setFocusedSection] = useState<SectionId | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Section scroll refs
  const outlineRef = useRef<HTMLDivElement>(null);
  const partsRef = useRef<HTMLDivElement>(null);
  const pinsRef = useRef<HTMLDivElement>(null);
  const netColorsRef = useRef<HTMLDivElement>(null);
  const selectionRef = useRef<HTMLDivElement>(null);
  const netLinesRef = useRef<HTMLDivElement>(null);
  const navigationRef = useRef<HTMLDivElement>(null);
  const performanceRef = useRef<HTMLDivElement>(null);
  const shortcutsRef = useRef<HTMLDivElement>(null);
  const partTypeOverridesRef = useRef<HTMLDivElement>(null);
  const zoomLodRef = useRef<HTMLDivElement>(null);
  const serverRef = useRef<HTMLDivElement>(null);
  const dbinfoRef = useRef<HTMLDivElement>(null);
  const pdfRef = useRef<HTMLDivElement>(null);
  const boardOverlayRef = useRef<HTMLDivElement>(null);

  const sectionRefsMapRef = useRef<Record<SectionId, React.RefObject<HTMLDivElement | null>>>({
    outline: outlineRef, parts: partsRef, pins: pinsRef,
    netColors: netColorsRef, selection: selectionRef, zoomLod: zoomLodRef, netLines: netLinesRef, navigation: navigationRef,
    performance: performanceRef, shortcuts: shortcutsRef,
    partTypeOverrides: partTypeOverridesRef, server: serverRef, dbinfo: dbinfoRef, pdf: pdfRef,
    boardOverlay: boardOverlayRef,
  });

  const toggleSection = useCallback((id: SectionId) => {
    setOpenSections(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const focusSection = useCallback((id: SectionId) => {
    const targetTab = SECTION_TO_TAB[id];
    if (targetTab && targetTab !== activeTab) {
      setActiveTab(targetTab);
    }
    setOpenSections(prev => { const next = new Set(prev); next.add(id); return next; });
    requestAnimationFrame(() => {
      sectionRefsMapRef.current[id]?.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    setFocusedSection(id);
    focusTimerRef.current = setTimeout(() => setFocusedSection(null), 1400);
  }, [activeTab, setActiveTab]);

  // External deep-link: other panels dispatch 'settings-focus-section' with a
  // SectionId (e.g. the Library empty state pointing at the scan controls).
  // The sidebar tab itself is switched by the caller via showSidebarTab.
  useEffect(() => {
    const onFocus = (e: Event) => {
      const id = (e as CustomEvent<SectionId>).detail;
      if (id && SECTION_TO_TAB[id]) focusSection(id);
    };
    window.addEventListener('settings-focus-section', onFocus);
    return () => window.removeEventListener('settings-focus-section', onFocus);
  }, [focusSection]);

  const updateDraft: DraftUpdater = useCallback((partial) => {
    setDraft(prev => {
      const next = { ...prev, ...partial };
      if (previewingRef.current) renderSettingsStore.previewSettings(next, previewLayerRef.current);
      return next;
    });
    setDirty(true);
  }, []);

  // Immediate global commit for input-behavior / system fields (Input +
  // System tabs). No draft, no Apply — matches what QuickSettings on the
  // home screen already does for the same fields. The draft + Apply
  // pipeline is reserved for the Board tab (visual render settings +
  // per-board overrides). Baseline is advanced too so these edits never
  // show up in the board-tab dirty diff.
  // applyGlobal notifies synchronously, which fires the re-sync subscriber
  // below. In Board mode that subscriber would rebuild the draft from the
  // *effective* (global+override) snapshot and corrupt the baselines of
  // other override-carrying global-only fields. Guard against our own notify.
  const selfUpdateRef = useRef(false);
  const updateGlobal: DraftUpdater = useCallback((partial) => {
    selfUpdateRef.current = true;
    try {
      renderSettingsStore.applyGlobal({ ...renderSettingsStore.globalSettings, ...partial });
    } finally {
      selfUpdateRef.current = false;
    }
    baselineRef.current = { ...baselineRef.current, ...partial };
    setDraft(prev => ({ ...prev, ...partial }));
  }, []);

  // HDR capability drives only the *hint text* on the glow toggle — the control
  // stays visible and usable either way, so docking to an SDR monitor explains
  // itself instead of silently doing nothing.
  const [hdrCapable, setHdrCapable] = useState(isHdrCapable);
  useEffect(() => onHdrCapabilityChange(setHdrCapable), []);

  // Re-sync draft + baseline when the store changes underneath us (e.g.
  // QuickSettings on the home screen, theme poke) while nothing is being
  // edited here — otherwise a later Apply would clobber those changes with
  // a stale snapshot. Skipped while dirty, previewing, or for our own
  // updateGlobal-originated notifies.
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    return renderSettingsStore.subscribe(() => {
      if (selfUpdateRef.current || dirtyRef.current || previewingRef.current) return;
      const snap = isBoardMode ? renderSettingsStore.boardSnapshot() : renderSettingsStore.globalSnapshot();
      baselineRef.current = structuredClone(snap);
      setDraft(structuredClone(snap));
    });
  }, [isBoardMode]);

  // Pin-colour rules, NC patterns and component fills moved to the Theme tab
  // (carried by the theme), so their Board-tab edit handlers were removed.

  const handleApply = () => {
    if (isBoardMode) {
      // Compute sparse diff against global and store as board overrides
      const global = renderSettingsStore.globalSettings;
      const overrides = computeOverrides(global, draft);
      renderSettingsStore.setBoardOverrides(activeFileName, overrides);
    } else {
      // Surgical apply: merge only the fields the user actually edited
      // (diff vs baseline) onto the CURRENT global settings, so changes
      // made elsewhere while this panel was open are never clobbered.
      const changed = computeOverrides(baselineRef.current, draft);
      renderSettingsStore.applyGlobal({ ...renderSettingsStore.globalSettings, ...changed });
    }
    baselineRef.current = structuredClone(draft);
    setDirty(false); setPreviewing(false);
  };
  const handleCancel = () => {
    if (previewing) renderSettingsStore.endPreview();
    setDraft(structuredClone(baselineRef.current));
    setDirty(false); setPreviewing(false);
  };
  const handlePreview = () => {
    if (previewing) {
      renderSettingsStore.endPreview();
      setPreviewing(false);
    } else {
      renderSettingsStore.previewSettings(draft, previewLayer);
      setPreviewing(true);
    }
  };
  const handleReset = () => {
    if (isBoardMode) {
      // Reset to global (clear all board overrides)
      const global = renderSettingsStore.globalSnapshot();
      setDraft(global);
      setDirty(true);
      if (previewing) renderSettingsStore.previewSettings(global, 'board');
    } else {
      const defaults = structuredClone(DEFAULTS);
      setDraft(defaults);
      setDirty(true);
      if (previewing) renderSettingsStore.previewSettings(defaults, 'global');
    }
  };

  const overrideCtx = useMemo<OverrideCtx>(() => ({
    isBoardMode,
    globalSettings: renderSettingsStore.globalSettings,
    draft,
  }), [isBoardMode, draft]);

  const panelRef = useRef<HTMLDivElement>(null);

  return (
    <SettingsSearchProvider>
    <div className="panel-content settings-panel" data-testid="settings-panel" ref={panelRef}>
      <div className="settings-top">
        {/* Tab strip — fixed-width icon cells so icons never shift; the open
            tab's name sits underneath its icon, centred. Same library-tab
            base styling as the Library panel's strip. */}
        <div className="library-tabs-row settings-tabs-row">
          <div className="library-tabs" style={{ flex: '1 1 auto', minWidth: 0 }}>
            {TAB_ORDER.map(tab => (
              <TabPill key={tab} tab={tab} activeTab={activeTab} setActiveTab={setActiveTab} />
            ))}
          </div>
        </div>

        {/* ── Search bar (under the tabs) — type or press / to focus, Esc to clear ── */}
        <SettingsSearchBar />

        {/* Mode switch + draft footer govern ONLY the Board tab — every other
            tab commits immediately (updateGlobal / own stores), so rendering
            Apply/Cancel there would act on invisible state. */}
        {activeTab === 'board' && (
          <>
            <InteractiveModeToggle />

            {/* ── Mode switch: Global vs Board ── */}
            <div className="settings-mode-switch">
              <button
                className={`settings-mode-btn${effectiveMode === 'global' ? ' active' : ''}`}
                onClick={() => setMode('global')}
              >{/* i18n: settings scope: these values apply to every board */ t('settings.mode.global', 'Global')}</button>
              <button
                className={`settings-mode-btn${effectiveMode === 'board' ? ' active' : ''}`}
                onClick={() => setMode('board')}
                disabled={!hasBoard}
                title={hasBoard ? t('settings.mode.boardTitle', 'Board overrides for {file}', { file: activeFileName }) : t('settings.mode.openBoard', 'Open a board to edit per-board settings')}
              >{/* i18n: settings scope: overrides for the open board only */ t('settings.mode.board', 'Board')}</button>
            </div>
            <div className="settings-mode-hint">
              {isBoardMode
                ? rich(t('settings.mode.overridesFor', 'Overrides for {file} · {yellow} = overridden', { file: slot('file'), yellow: slot('yellow') }), {
                    file: <strong translate="no">{activeFileName}</strong>,
                    yellow: <span className="settings-override-legend">{/* i18n: the colour that marks an overridden row in the settings list */ t('settings.mode.yellow', 'yellow')}</span>,
                  })
                : t('settings.mode.globalHint', 'Changes apply to all boards')}
            </div>

            {/* Render preview (SettingsMockup) is silently disabled for now —
                kept in the tree via the import so we can flip it back quickly
                by toggling SHOW_MOCKUP_PREVIEW to true. */}
            {SHOW_MOCKUP_PREVIEW && <SettingsMockup settings={draft} onElementClick={focusSection} />}
            <div className="settings-footer">
              <button
                className={`settings-action-btn ${previewing ? 'active' : ''}`}
                onClick={handlePreview} disabled={!dirty}
                title={previewing ? t('settings.footer.stopPreviewTitle', 'Stop preview, revert board to saved') : t('settings.footer.previewTitle', 'Preview changes on the board')}
              >
                {previewing ? t('settings.footer.stopPreview', 'Stop Preview') : t('settings.footer.preview', 'Preview')}
              </button>
              <button className="settings-action-btn settings-apply-btn" onClick={handleApply} disabled={!dirty}>{t('settings.footer.apply', 'Apply')}</button>
              <button className="settings-action-btn" onClick={handleCancel} disabled={!dirty}>{t('settings.footer.cancel', 'Cancel')}</button>
            </div>
          </>
        )}
      </div>
      <OverrideContext.Provider value={overrideCtx}>
      <div className="settings-scroll">

      <SearchEmptyState activeTab={activeTab} goTab={setActiveTab} />

      {activeTab === 'theme' && (
        <ThemeTab />
      )}

      {activeTab === SECTION_TO_TAB.outline && (
      <CollapsibleSection id="outline" title={t('settings.outline.title', 'Board Outline')} isOpen={openSections.has('outline')}
        onToggle={toggleSection} sectionRef={outlineRef} isFocused={focusedSection === 'outline'}>
        <Slider label={t('settings.outline.outlineWidth.label', 'Stroke Width')} value={draft.outlineWidth} min={0.5} max={20} step={0.5} field="outlineWidth" onUpdate={updateDraft}
          title={t('settings.outline.outlineWidth.hint', 'Thickness of the PCB board outline stroke (mils)')} />
        <Slider label={t('settings.outline.outlineAlpha.label', 'Stroke Opacity')} value={draft.outlineAlpha} min={0} max={1} step={0.05} field="outlineAlpha" onUpdate={updateDraft}
          title={t('settings.outline.outlineAlpha.hint', 'Transparency of the board outline. 0 = invisible, 1 = fully opaque')} />
        <Slider label={t('settings.outline.boardFillAlpha.label', 'Board Fill')} value={draft.boardFillAlpha} min={0} max={0.5} step={0.01} field="boardFillAlpha" onUpdate={updateDraft}
          title={t('settings.outline.boardFillAlpha.hint', 'Semi-transparent fill inside the board outline. Helps distinguish the PCB area from the background')} />
        <Toggle label={t('settings.outline.useMetadataBoardColor.label', 'Use board metadata color')} value={draft.useMetadataBoardColor} field="useMetadataBoardColor" onUpdate={updateDraft}
          title={t('settings.outline.useMetadataBoardColor.hint', 'When on, boards with a known PCB color (Apple → black, Dell → blue, etc.) render with that tint instead of the theme default. Boards without a metadata match silently fall back to the theme default. Intensity is the Board Fill slider above.')} />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.parts && (
      <CollapsibleSection id="parts" title={t('settings.parts.title', 'Parts / Components')} isOpen={openSections.has('parts')}
        onToggle={toggleSection} sectionRef={partsRef} isFocused={focusedSection === 'parts'}>
        <Slider label={t('settings.parts.partBorderWidth.label', 'Border Width')} value={draft.partBorderWidth} min={0.1} max={10} step={0.1} field="partBorderWidth" onUpdate={updateDraft}
          title={t('settings.parts.partBorderWidth.hint', 'Thickness of component border outlines (mils). Always at least 1px on screen regardless of zoom')} />
        <Slider label={t('settings.parts.partBorderAlpha.label', 'Border Opacity')} value={draft.partBorderAlpha} min={0} max={1} step={0.05} field="partBorderAlpha" onUpdate={updateDraft}
          title={t('settings.parts.partBorderAlpha.hint', 'Transparency of component border outlines. 0 = invisible, 1 = fully opaque')} />
        <Slider label={t('settings.parts.partPadding.label', 'Padding')} value={draft.partPadding} min={0} max={30} step={1} field="partPadding" onUpdate={updateDraft}
          title={t('settings.parts.partPadding.hint', 'Extra space (mils) between component pins and the part border. Larger = more room around the IC/chip outline')} />
        <Slider label={t('settings.parts.partMinBodyRatio.label', '2-Pin Body Ratio')} value={draft.partMinBodyRatio} min={0} max={1} step={0.01} field="partMinBodyRatio" onUpdate={updateDraft}
          title={t('settings.parts.partMinBodyRatio.hint', 'Short-axis to pin-distance ratio for 2-pin parts (resistors, capacitors). 0.333 = 1:3 proportion. 0 = use file data as-is')} />
        {/* Type colours: name/thumb toggle showComponentColors, drag sets the fill opacity. */}
        <Slider label={/* i18n: slider row: component bodies tinted by part type (resistor, capacitor…); the row also switches the tint on/off */ t('settings.parts.componentFillAlpha.label', 'Type colours')} value={draft.componentFillAlpha} min={0} max={1} step={0.05} field="componentFillAlpha" toggleField="showComponentColors" onUpdate={updateDraft}
          title={t('settings.parts.componentFillAlpha.hint', 'Transparency of the component type color fills. 0 = invisible, 1 = fully opaque')} />
        <Slider label={/* i18n: slider row: size of the designators (U1, R100) drawn on parts; the row also switches them on/off */ t('settings.parts.partLabelScale.label', 'Part names')} value={draft.partLabelScale ?? 1} min={0.3} max={4} step={0.1} field="partLabelScale" toggleField="showPartLabels" unit="×" onUpdate={updateDraft}
          title={t('settings.parts.partLabelScale.hint', 'Show component designators (U1, R100…); the slider scales the auto-fit size. Click the name or the thumb to turn them off.')} />
        <Toggle label={t('settings.parts.partLabelShadow.label', 'Label Drop Shadow')} value={draft.partLabelShadow} field="partLabelShadow" onUpdate={updateDraft}
          title={t('settings.parts.partLabelShadow.hint', 'Add a dark shadow halo behind part labels for better readability against colored or busy backgrounds')} />
        <Toggle label={t('settings.parts.pinLabelShadow.label', 'Pin Label Shadow')} value={draft.pinLabelShadow} field="pinLabelShadow" onUpdate={updateDraft}
          title={t('settings.parts.pinLabelShadow.hint', 'Add a dark shadow halo behind on-pin labels (pin numbers and net names) for readability. Net names were previously always shadowed; turn this off for crisp, shadow-free pin text.')} />
        <Toggle label={t('settings.parts.autoMarkMechanical.label', 'Hide Mechanical Fills')} value={draft.autoMarkMechanical} field="autoMarkMechanical" onUpdate={updateDraft}
          title={t('settings.parts.autoMarkMechanical.hint', 'Auto-detect EMI shields, heatsink frames and oversized through-hole connector shadows (footprint contains ≥5 other component origins, or description contains SHIELD/HEATSINK/FRAME, or trailing-dot duplicates). Detected parts render without a body fill — border outline and pins still draw — so smaller components beneath stay visible. Right-click any part for a per-component override.')} />
        <Slider label={t('settings.parts.labelMinSize.label', 'Min Label Size')} value={draft.labelMinSize} min={1} max={30} step={1} field="labelMinSize" onUpdate={updateDraft}
          title={t('settings.parts.labelMinSize.hint', 'Minimum font size (board mils) for part / pin / net-name labels. Acts as a floor on the auto-computed size, so tiny components still get a readable label. Labels smaller than the Zoom LOD thresholds are still hidden.')} />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.pins && (
      <CollapsibleSection id="pins" title={t('settings.pins.title', 'Pins / Pads')} isOpen={openSections.has('pins')}
        onToggle={toggleSection} sectionRef={pinsRef} isFocused={focusedSection === 'pins'}>
        <Slider label={t('settings.pins.pinMinRadius.label', 'Min Radius')} value={draft.pinMinRadius} min={1} max={20} step={0.5} field="pinMinRadius" onUpdate={updateDraft}
          title={t('settings.pins.pinMinRadius.hint', 'Minimum pin circle radius (mils). All pins are rendered at least this size. Also the base size when Scale Factor = 0')} />
        <Slider label={t('settings.pins.pinMaxRadius.label', 'Max Radius')} value={draft.pinMaxRadius} min={5} max={100} step={1} field="pinMaxRadius" onUpdate={updateDraft}
          title={t('settings.pins.pinMaxRadius.hint', 'Maximum pin circle radius (mils). Caps the visual size of large pins. On dense parts (BGA), pins are auto-clamped smaller to avoid overlap')} />
        <Slider label={t('settings.pins.pinScaleFactor.label', 'Scale Factor')} value={draft.pinScaleFactor} min={0} max={3} step={0.1} field="pinScaleFactor" onUpdate={updateDraft}
          title={t('settings.pins.pinScaleFactor.hint', 'How much the file-specified pin radius affects rendered size. 0 = all pins identical (Min Radius). 1 = proportional to file data. >1 = exaggerated differences')} />
        <Slider label={t('settings.pins.pinAlpha.label', 'Fill Opacity')} value={draft.pinAlpha} min={0} max={1} step={0.05} field="pinAlpha" onUpdate={updateDraft}
          title={t('settings.pins.pinAlpha.hint', 'Fill transparency of pin circles and rectangular pads. 0 = invisible, 1 = fully opaque')} />
        <Slider label={/* i18n: slider row: size of the pin numbers on ICs; the row also switches them on/off */ t('settings.pins.pinNumberScale.label', 'Pin numbers')} value={draft.pinNumberScale ?? 1} min={0.3} max={4} step={0.1} field="pinNumberScale" toggleField="showPinNumbers" unit="×" onUpdate={updateDraft}
          title={t('settings.pins.pinNumberScale.hint', 'Show pin numbers on ICs and connectors; the slider scales them. Click the name or the thumb to turn them off.')} />
        <Slider label={/* i18n: slider row: size of the net names drawn on pins; the row also switches them on/off */ t('settings.pins.netLabelScale.label', 'Net names')} value={draft.netLabelScale ?? 1} min={0.3} max={4} step={0.1} field="netLabelScale" toggleField="showNetNames" unit="×" onUpdate={updateDraft}
          title={t('settings.pins.netLabelScale.hint', 'Show net names on pins (GND and NC are excluded — already colour-coded); the slider scales them.')} />
        <Slider label={/* i18n: slider row: size of the diode-mode readings drawn on pins; the row also switches them on/off */ t('settings.pins.diodeValueScale.label', 'Diode values')} value={draft.diodeValueScale ?? 1} min={0.3} max={4} step={0.1} field="diodeValueScale" toggleField="showDiodeValues" unit="×" onUpdate={updateDraft}
          title={t('settings.pins.diodeValueScale.hint', 'Draw diode-mode readings on pins (from the file or OpenBoardData); the slider scales them.')} />
        <Toggle label={t('settings.pins.diodeValuesOnly.label', 'Diode Values Only')} value={draft.diodeValuesOnly} field="diodeValuesOnly" onUpdate={updateDraft}
          title={t('settings.pins.diodeValuesOnly.hint', 'While diode values are shown, hide pin numbers and net names board-wide so a pin carries nothing but its reading. Your Show Pin Numbers / Show Net Names settings are left untouched and come back when this is off. Same as the third state of the diode button on the board overlay')} />
        <Toggle label={t('settings.pins.showPin1Marker.label', 'Pin 1 Marker')} value={draft.showPin1Marker} field="showPin1Marker" onUpdate={updateDraft}
          title={t('settings.pins.showPin1Marker.hint', 'Highlight pin 1 with red color and a triangle indicator on multi-pin parts')} />
        <Toggle label={t('settings.pins.pinNetLabelBg.label', 'Pin Label Background')} value={draft.pinNetLabelBg} field="pinNetLabelBg" onUpdate={updateDraft}
          title={t('settings.pins.pinNetLabelBg.hint', 'Draw a dark background plate behind net name labels on circle pins. Improves readability when labels overflow beyond the pin area')} />
        <Toggle label={t('settings.pins.twoPinNetLabelBg.label', '2-Pin Label Background')} value={draft.twoPinNetLabelBg} field="twoPinNetLabelBg" onUpdate={updateDraft}
          title={t('settings.pins.twoPinNetLabelBg.hint', 'Draw a dark background plate behind net name labels on 2-pin rectangular pads')} />
        <Slider label={t('settings.pins.bgaLabelGapFactor.label', 'BGA Label Gap')} value={draft.bgaLabelGapFactor} min={0} max={1} step={0.05} field="bgaLabelGapFactor" onUpdate={updateDraft}
          title={t('settings.pins.bgaLabelGapFactor.hint', 'Visible vertical gap between pin number and net name labels on dense BGA parts, as a fraction of pin radius. On BGAs, pin numbers and net names alternate above/below the pin center to avoid overlap. 0 = labels meet at the pin center; larger = more visible separation')} />
      </CollapsibleSection>
      )}

      {/* Navigation first — gesture/scroll setup is the most important thing a
          new user configures, so it leads the Input tab. */}
      {activeTab === SECTION_TO_TAB.navigation && (
      <CollapsibleSection id="navigation" title={t('settings.navigation.title', 'Navigation')} isOpen={openSections.has('navigation')}
        onToggle={toggleSection} sectionRef={navigationRef} isFocused={focusedSection === 'navigation'}>
        <div className="settings-row settings-toggle-row" title={t('settings.navigation.interactiveGestureSetupHint', 'Re-open the first-run gesture wizard: do the gesture you want for each pan/zoom action and it configures the bindings for you.')}>
          <label className="settings-label">{t('settings.navigation.gestureSetup.title', 'Interactive gesture setup')}</label>
          <button
            className="settings-action-btn"
            style={{ marginLeft: 'auto' }}
            onClick={() => welcomeStore.show()}
          >
            {t('settings.navigation.rerunSetup', 'Re-run setup…')}
          </button>
        </div>
        <div className="settings-subsection-label">{t('settings.navigation.scrollWheel.title', 'Scroll wheel behavior')}</div>
        <p className="settings-hint">{t('settings.navigation.scrollHint', 'Click a pill to change what that scroll does. Pinch and Ctrl+Scroll always zoom, dragging always pans.')}</p>
        <BoardScrollBindingsEditor draft={draft} onUpdate={updateGlobal} />
        <Toggle
          label={t('settings.navigation.wheelDetection.label', 'Mouse wheel detection')}
          value={draft.wheelDetection}
          field="wheelDetection"
          onUpdate={updateGlobal}
          title={t('settings.navigation.wheelDetection.hint', 'When scroll is set to pan, classic mouse-wheel events override to zoom instead — avoids jerky pan with a physical scroll wheel. Trackpads and fine-grained wheels are unaffected.')}
        />

        <div className="settings-subsection-label">{t('settings.navigation.dragBehavior.title', 'Trackpad/Mouse drag behavior')}</div>
        <p className="settings-hint">{t('settings.navigation.dragHint', 'Drag pills between slots to swap left-drag and Shift+left-drag actions.')}</p>
        <BoardDragBindingsEditor dragToZoom={draft.dragToZoom} onUpdate={updateGlobal} />

        <div className="settings-subsection-label">{t('settings.navigation.keyboardPanZoom.title', 'Keyboard pan / zoom')}</div>
        <div className="settings-row" title={t('settings.navigation.keyboardPanFraction.hint', 'Fraction of screen dimension panned per WSAD or Alt+Arrow keypress. Default: 10% of screen width/height per press.')}>
          <label className="settings-label">
            {t('settings.navigation.keyboardPanFraction.label', 'Keyboard Pan Step')}
            <span className="settings-value">{Math.round(draft.keyboardPanFraction * 100)}%</span>
          </label>
          <div className="settings-slider-wrap">
            <input
              type="range" className="settings-slider"
              min={2} max={30} step={1}
              value={Math.round(draft.keyboardPanFraction * 100)}
              onChange={(e) => updateGlobal({ keyboardPanFraction: parseFloat(e.target.value) / 100 })}
              onDoubleClick={() => updateGlobal({ keyboardPanFraction: DEFAULTS.keyboardPanFraction })}
            />
          </div>
        </div>
        <Slider
          label={t('settings.navigation.keyboardZoomDelta.label', 'Keyboard Zoom Step')}
          value={draft.keyboardZoomDelta}
          min={50} max={400} step={10}
          field="keyboardZoomDelta" onUpdate={updateGlobal}
          title={t('settings.navigation.keyboardZoomDelta.hint', 'Raw zoom delta per Shift+W / Shift+S keypress. Applies to both board and PDF. Current: ×{factor} per press. Default: 100 (≈×1.32).', { factor: Math.pow(2, 1.3 * (draft.keyboardZoomDelta / 500)).toFixed(2) })}
        />

        <div className="settings-subsection-label">{/* i18n: subsection heading of the zoom settings */ t('settings.navigation.zoom', 'Zoom')}</div>
        <Slider label={t('settings.navigation.wheelSmooth.label', 'Wheel Smoothing')} value={draft.wheelSmooth} min={1} max={20} step={1} field="wheelSmooth" onUpdate={updateGlobal}
          title={t('settings.navigation.wheelSmooth.hint', 'Mouse wheel zoom smoothness. 1 = instant snap, higher = smoother animated zoom. Default: 5')} />
        <Slider label={t('settings.navigation.fitPadding.label', 'Fit Padding')} value={draft.fitPadding} min={0} max={200} step={10} field="fitPadding" onUpdate={updateGlobal}
          title={t('settings.navigation.fitPadding.hint', 'Extra padding (screen pixels) added when fitting the board to the viewport (Fit to Screen, double-click zoom). Prevents the board from touching viewport edges')} />

        <div className="settings-subsection-label">{/* i18n: subsection heading: what happens when a search result or list row moves the view to a component */ t('settings.navigation.navigateTo', 'Navigate-to-component')}</div>
        <Slider label={t('settings.navigation.navTargetSize.label', 'Component Size')} value={draft.navTargetSize} min={0.05} max={0.90} step={0.05} field="navTargetSize" onUpdate={updateGlobal}
          title={t('settings.navigation.navTargetSize.hint', 'Target on-screen size of a component after navigating to it from search / NetList / Worklist. Expressed as a fraction of the smaller viewport dimension. Default 0.25 (~25%).')} />
        <div className="settings-row" data-test="nav-zoom-mode" title={t('settings.navigation.navZoomMode.hint', 'How navigation should treat zoom level.')}>
          <label className="settings-label">{t('settings.navigation.navZoomMode.label', 'Zoom Mode')}</label>
          <div className="settings-btn-group" style={{ marginLeft: 'auto' }}>
            <button
              className={`settings-btn-option${draft.navZoomMode === 'auto' ? ' active' : ''}`}
              onClick={() => updateGlobal({ navZoomMode: 'auto' })}
              title={t('settings.navigation.navZoomMode.autoHint', 'Auto — keep current zoom when the part is in the comfortable band (1.5%–70% of screen). Snap to Component Size only when extreme.')}
              data-test="nav-zoom-auto"
            >{/* i18n: navigation zoom mode: the viewer decides whether to zoom */ t('settings.navigation.navZoomMode.auto', 'Auto')}</button>
            <button
              className={`settings-btn-option${draft.navZoomMode === 'keep' ? ' active' : ''}`}
              onClick={() => updateGlobal({ navZoomMode: 'keep' })}
              title={t('settings.navigation.navZoomMode.keepHint', 'Keep — never change zoom, just pan to the part. Component Size is ignored.')}
              data-test="nav-zoom-keep"
            >{/* i18n: navigation zoom mode: keep the current zoom, only pan */ t('settings.navigation.navZoomMode.keep', 'Keep')}</button>
            <button
              className={`settings-btn-option${draft.navZoomMode === 'always' ? ' active' : ''}`}
              onClick={() => updateGlobal({ navZoomMode: 'always' })}
              title={t('settings.navigation.navZoomMode.alwaysHint', 'Always — every navigation snaps to Component Size. Pre-v0.31.4 behavior.')}
              data-test="nav-zoom-always"
            >{/* i18n: navigation zoom mode: always zoom to the component size */ t('settings.navigation.navZoomMode.always', 'Always')}</button>
          </div>
        </div>

        <div className="settings-subsection-label">{/* i18n: subsection heading of the panning settings */ t('settings.navigation.pan', 'Pan')}</div>
        <div className="settings-row settings-toggle-row" title={t('settings.navigation.disableInertia.hint', 'Continue panning with momentum after releasing a drag gesture. When disabled, panning stops immediately on release. Note: trackpad scroll momentum is controlled by your OS settings and cannot be disabled by the app')}>
          <label className="settings-label">{/* i18n: the board keeps gliding after a drag is released */ t('settings.navigation.disableInertia.label', 'Inertia')}</label>
          <input type="checkbox" checked={!draft.disableInertia}
            onChange={(e) => updateGlobal({ disableInertia: !e.target.checked })} />
        </div>

        <div className="settings-subsection-label">{t('settings.navigation.zoomAndRotation', 'Zoom and rotation')}</div>
        <Toggle label={t('settings.performance.smoothZoom.label', 'Smooth wheel zoom')} value={draft.smoothZoom} field="smoothZoom" onUpdate={updateGlobal}
          title={t('settings.performance.smoothZoom.hint', 'Animated cursor-anchored zoom')} />
        <Toggle label={t('settings.performance.twoFingerRotate.label', 'Two-finger rotation')} value={draft.twoFingerRotate} field="twoFingerRotate" onUpdate={updateGlobal}
          title={t('settings.performance.twoFingerRotate.hint', 'On a touch screen, turning two fingers turns the board about the point between them. Starts locked: a turn past the unlock angle unlocks it, a two-finger double-tap locks it again and squares the board. The angle is kept when the fingers lift, snapped to the nearest right angle when within the snap window. Off: two fingers only zoom and pan.')} />
        <Slider label={t('settings.performance.rotateUnlockDeg.label', 'Rotation unlock angle')} value={draft.rotateUnlockDeg} min={4} max={45} step={1} field="rotateUnlockDeg" onUpdate={updateGlobal} unit="°"
          title={t('settings.performance.rotateUnlockDeg.hint', 'While rotation is locked, two fingers must turn this far before it unlocks. Every pinch turns a little; too low and zooming starts rotating, too high and unlocking takes a deliberate twist. Default 24°.')} />
        <Slider label={t('settings.performance.rotateSnapDeg.label', 'Rotation snap window')} value={draft.rotateSnapDeg} min={0} max={45} step={1} field="rotateSnapDeg" onUpdate={updateGlobal} unit="°"
          title={t('settings.performance.rotateSnapDeg.hint', 'When the fingers lift within this many degrees of 0°, 90°, 180° or 270°, the board snaps to that right angle. 0 never snaps. Default 10°.')} />
        <div className="settings-subsection-label">{t('settings.boardSide.section', 'Board side')}</div>
        <BottomFlipRow value={draft.bottomFlip} onUpdate={updateGlobal} />
        <Toggle label={t('settings.routingFollowsSide.label', 'Routing follows the side')} value={draft.routingFollowsSide} field="routingFollowsSide" onUpdate={updateGlobal}
          title={t('settings.routingFollowsSide.title', "On layered boards (Altium, KiCad, EAGLE, Allegro), show only the traces and pours of the side you are viewing: top layer on Top, bottom layer on Bottom. Inner layers start hidden; switch them on in the Layers tab. Off: every layer's routing shows on both sides.")} />
        <LayersOnOpenRow value={draft.layersOnOpen} onUpdate={updateGlobal} />
        <Toggle label={t('sidebar.layers.remember', 'Remember layers per board')} value={draft.rememberLayers} field="rememberLayers" onUpdate={updateGlobal}
          title={t('settings.rememberLayers.title', "Keep each board's Layers-tab switches — layers and their colours, traces, vias, pads, labels and the rest — and restore them when it opens again, after a reload too. Reset one board from the Layers tab.")} />
        <div className="settings-subsection-label">{/* i18n: subsection heading of the click settings */ t('settings.navigation.click', 'Click')}</div>
        <Slider label={t('settings.navigation.clickThreshold.label', 'Pin Click Radius')} value={draft.clickThreshold} min={5} max={100} step={5} field="clickThreshold" onUpdate={updateGlobal}
          title={t('settings.navigation.clickThreshold.hint', 'Maximum distance (screen pixels) from a pin center that counts as a click on that pin. Larger = easier to click small or densely packed pins')} />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.zoomLod && (
      <CollapsibleSection id="zoomLod" title={t('settings.zoomLod.title', 'Zoom Level of Detail')} isOpen={openSections.has('zoomLod')}
        onToggle={toggleSection} sectionRef={zoomLodRef} isFocused={focusedSection === 'zoomLod'}>
        <div className="color-rule-hint" style={{ marginBottom: 6 }}>{t('settings.zoomLod.intro', 'Controls when text labels appear/disappear as you zoom. Higher = must zoom in more. At 100% zoom: 1 mil = 1 screen pixel.')}</div>
        <Slider label={t('settings.zoomLod.labelMinScreenPx.label', 'Part Labels')} value={draft.labelMinScreenPx} min={0} max={50} step={1} field="labelMinScreenPx" onUpdate={updateGlobal}
          title={t('settings.zoomLod.labelMinScreenPx.hint', 'Part name labels (R1, U1, C42) appear when they reach this many screen pixels. At 100% zoom a medium (8 mil) label = 8px. Set to 10 to hide them below 125% zoom.')} />
        <Slider label={t('settings.zoomLod.pinNumberMinScreenPx.label', 'Pin Numbers')} value={draft.pinNumberMinScreenPx ?? 5} min={0} max={50} step={1} field="pinNumberMinScreenPx" onUpdate={updateGlobal}
          title={t('settings.zoomLod.pinNumberMinScreenPx.hint', 'Pin numbers on ICs/BGAs appear when they reach this many screen pixels. They sit inside the pin and cannot overlap, so this can be lower than the net-name floor; until the net name shows, the number is drawn centred in the pin.')} />
        <Slider label={t('settings.zoomLod.circleLabelMinScreenPx.label', 'Net Names on Pins')} value={draft.circleLabelMinScreenPx} min={0} max={50} step={1} field="circleLabelMinScreenPx" onUpdate={updateGlobal}
          title={t('settings.zoomLod.circleLabelMinScreenPx.hint', 'Net names on IC/BGA pins appear when they reach this many screen pixels. At 100% zoom a 6-mil label = 6px. When they appear, the pin numbers move out of the pin centre to make room.')} />
        <Slider label={t('settings.zoomLod.twoPinLabelMinScreenPx.label', '2-Pin Net Names')} value={draft.twoPinLabelMinScreenPx} min={0} max={50} step={1} field="twoPinLabelMinScreenPx" onUpdate={updateGlobal}
          title={t('settings.zoomLod.twoPinLabelMinScreenPx.hint', 'Net names on resistors/capacitors (2-pin parts) appear when they reach this many screen pixels.')} />
        <Slider label={t('settings.zoomLod.labelHideThreshold.label', 'Label Cull (mils)')} value={draft.labelHideThreshold} min={0} max={20} step={0.5} field="labelHideThreshold" onUpdate={updateGlobal}
          title={t('settings.zoomLod.labelHideThreshold.hint', 'Labels smaller than this (in board mils) are permanently removed from the scene — never drawn at any zoom. Saves GPU memory on dense boards.')} />
        <Slider label={t('settings.zoomLod.labelZoomHide.label', 'Global Zoom Floor')} value={draft.labelZoomHide} min={0} max={10} step={0.01} field="labelZoomHide" onUpdate={updateGlobal}
          title={t('settings.zoomLod.labelZoomHide.hint', 'Hard minimum zoom level to show ANY text. 0 = disabled. All labels vanish below this zoom level.')} />
        <Slider label={t('settings.zoomLod.selectedLabelMinPx.label', 'Selected Part Labels')} value={draft.selectedLabelMinPx} min={0} max={30} step={1} field="selectedLabelMinPx" onUpdate={updateGlobal}
          title={t('settings.zoomLod.selectedLabelMinPx.hint', "The selected part's labels never render smaller than this many screen pixels — they stay readable while you unzoom (Text fast mode). 0 = scale naturally with zoom.")} />
        <div className="settings-row settings-toggle-row"
          title={t('settings.zoomLod.labelFitToPitch.hint', "Cap pin numbers and net names on ICs/BGAs at the size that fits between the part's pin centres, so a selected chip's labels cannot overlap. A label that would have to go below its appear-floor to fit is hidden. The pin you point at is exempt.")}>
          <label className="settings-label">{/* i18n: pitch = the distance between neighbouring pins */ t('settings.zoomLod.labelFitToPitch.label', 'Fit pin labels to pitch')}</label>
          <input type="checkbox" checked={draft.labelFitToPitch ?? true} onChange={e => updateGlobal({ labelFitToPitch: e.target.checked })} />
        </div>
        <Slider label={t('settings.zoomLod.labelFadeRange.label', 'Label Fade-In')} value={draft.labelFadeRange ?? 0.5} min={0} max={1.5} step={0.05} field="labelFadeRange" onUpdate={updateGlobal}
          title={t('settings.zoomLod.labelFadeRange.hint', 'Labels fade in as they grow past their appear-floor instead of popping in at full strength — fully opaque at floor × (1 + this). 0 = instant. Like the part-name fade, but at the small end.')} />
        <Slider label={t('settings.zoomLod.selectedLabelOtherScale.label', 'Other Pins of Selected Part')} value={draft.selectedLabelOtherScale ?? 0.8} min={0.3} max={1} step={0.05} field="selectedLabelOtherScale" onUpdate={updateGlobal}
          title={t('settings.zoomLod.selectedLabelOtherScale.hint', "Fraction of the size above for the selected part's pin labels that are not the selected or hovered pin. The pin you point at, the selected pin and the part name keep the full size; the rest stay smaller so a dense part's labels don't overlap.")} />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.partTypeOverrides && (
      <CollapsibleSection id="partTypeOverrides" title={t('settings.partTypeOverrides.title', 'Part properties')} isOpen={openSections.has('partTypeOverrides')}
        onToggle={toggleSection} sectionRef={partTypeOverridesRef} isFocused={focusedSection === 'partTypeOverrides'}>
        <Slider label={t('settings.partTypeOverrides.hierarchyDepth.label', 'Hierarchy Depth')} value={draft.hierarchyDepth} min={1} max={4} step={1} field="hierarchyDepth" onUpdate={updateDraft}
          title={t('settings.partTypeOverrides.hierarchyDepth.hint', 'How many hops the hierarchical (chain + adjacent) net-line mode follows through bridging parts. 1 = immediate neighbours; up to 4 follows longer series chains.')} />
        <div className="color-rule-hint" style={{ padding: '4px 0' }}>
          {rich(t('settings.partTypeOverrides.themeNote', 'Component fill colours & prefixes are carried by the theme — edit them under {path}.', { path: slot('path') }), { path: <strong>{t('settings.theme.boardPinColoursPath', 'Settings ▸ Theme ▸ Board & pin colours')}</strong> })}
        </div>
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.netColors && (
      <CollapsibleSection id="netColors" title={t('settings.netColors.title', 'Pin Color Rules')} isOpen={openSections.has('netColors')}
        onToggle={toggleSection} sectionRef={netColorsRef} isFocused={focusedSection === 'netColors'}>
        <div className="color-rule-hint" style={{ padding: '4px 0' }}>
          {rich(t('settings.netColors.themeNote', 'Pin colours are now grouped by net class (Power / Ground / Datalines / Logical / Misc) and carried by the theme. Edit them under {path}.', { path: slot('path') }), { path: <strong>{t('settings.theme.boardPinColoursPath', 'Settings ▸ Theme ▸ Board & pin colours')}</strong> })}
        </div>
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.selection && (
      <CollapsibleSection id="selection" title={t('settings.selection.title', 'Selection & Highlight')} isOpen={openSections.has('selection')}
        onToggle={toggleSection} sectionRef={selectionRef} isFocused={focusedSection === 'selection'}>
        <Slider label={t('settings.selection.selectionWidth.label', 'Selection Border')} value={draft.selectionWidth} min={0.5} max={10} step={0.5} field="selectionWidth" onUpdate={updateDraft}
          title={t('settings.selection.selectionWidth.hint', 'Thickness of the selection outline in screen pixels — the same at every zoom level')} />
        <Slider label={t('settings.selection.selectionMinScreenPx.label', 'Selection Min Size')} value={draft.selectionMinScreenPx} min={0} max={64} step={2} field="selectionMinScreenPx" onUpdate={updateDraft}
          title={t('settings.selection.selectionMinScreenPx.hint', 'A selected part is never drawn smaller than this on screen (px): zoomed out, the outline is padded to this size so a tiny part stays findable; zoomed in, the padding drops to zero and the outline sits exactly on the component border')} />
        <Slider label={t('settings.selection.selectionFillAlpha.label', 'Selection Fill')} value={draft.selectionFillAlpha} min={0} max={0.5} step={0.01} field="selectionFillAlpha" onUpdate={updateDraft}
          title={t('settings.selection.selectionFillAlpha.hint', 'Brightness of the semi-transparent fill inside the selected component outline. 0 = no fill, higher = brighter')} />
        <Slider label={t('settings.selection.selectionPadding.label', 'Selection Padding')} value={draft.selectionPadding} min={0} max={30} step={1} field="selectionPadding" onUpdate={updateDraft}
          title={t('settings.selection.selectionPadding.hint', 'Extra gap (mils) between the component border and the selection outline. 0 = the outline is the border. Added on top of the dynamic minimum size')} />
        <Slider label={t('settings.selection.netHighlightGrow.label', 'Net Highlight Ring')} value={draft.netHighlightGrow} min={0} max={20} step={0.5} field="netHighlightGrow" onUpdate={updateDraft}
          title={t('settings.selection.netHighlightGrow.hint', 'How much larger (mils) the yellow net highlight circle is compared to the pin circle. Creates a visible ring around each pin in the selected net')} />
        <Slider label={t('settings.selection.netHighlightAlpha.label', 'Highlight Ring Opacity')} value={draft.netHighlightAlpha} min={0} max={1} step={0.05} field="netHighlightAlpha" onUpdate={updateDraft}
          title={t('settings.selection.netHighlightAlpha.hint', 'Opacity of the yellow highlight ring around pins in the selected net. Higher = more visible ring')} />
        <LightSelectionStyleRow value={draft.lightSelectionStyle} onUpdate={updateDraft} />
        <Slider label={t('settings.selection.dimOverlayAlpha.label', 'Dim Overlay Strength')} value={draft.dimOverlayAlpha} min={0} max={0.8} step={0.05} field="dimOverlayAlpha" onUpdate={updateDraft}
          title={t('settings.selection.dimOverlayAlpha.hint', 'Opacity of the black overlay that dims unselected areas when a net is highlighted. 0 = no dimming, higher = darker')} />
        <Toggle label={t('settings.selection.ambientDim.label', 'Ambient Dim')} value={draft.ambientDim} field="ambientDim" onUpdate={updateDraft}
          title={t('settings.selection.ambientDim.hint', 'Always dim the board even when nothing is selected. Hovering over a pin punches through the overlay to reveal its net. Useful for high-contrast inspection')} />
        <Toggle label={t('settings.selection.showElevatedPartLabel.label', 'Floating Part Label')} value={draft.showElevatedPartLabel} field="showElevatedPartLabel" onUpdate={updateDraft}
          title={t('settings.selection.showElevatedPartLabel.hint', 'Show a large background-backed label above the selected component with its reference designator (e.g. U1)')} />
        <Toggle label={t('settings.selection.showElevatedPinLabel.label', 'Floating Pin Label')} value={draft.showElevatedPinLabel} field="showElevatedPinLabel" onUpdate={updateDraft}
          title={t('settings.selection.showElevatedPinLabel.hint', 'Show a background-backed label above the selected pin with its pin number and net name')} />
        <Slider label={t('settings.selection.hdrGlowIntensity.label', 'HDR outline (experimental)')} value={draft.hdrGlowIntensity} min={1} max={10} step={1} field="hdrGlowIntensity" toggleField="hdrFocusGlow" onUpdate={updateGlobal}
          title={hdrCapable
            ? t('settings.selection.hdrGlowIntensity.hint', 'On an HDR display, burn the selected outline brighter than white for as long as it stays selected. The slider is the brightness: if the rest of the UI visibly dims while a part is selected, lower it. Click the name or the thumb to turn it off.')
            : t('settings.selection.hdrGlowIntensity.hintNoHdr', 'No HDR display detected. Needs an HDR-capable screen in HDR mode; automatic on macOS, must be enabled system-wide on Windows.')} />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.boardOverlay && (
      <CollapsibleSection id="boardOverlay" title={t('settings.boardOverlay.title', 'Board overlay')} isOpen={openSections.has('boardOverlay')}
        onToggle={toggleSection} sectionRef={boardOverlayRef} isFocused={focusedSection === 'boardOverlay'}>
        <OverlayCustomizer />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.netLines && (
      <CollapsibleSection id="netLines" title={t('settings.netLines.title', 'Net Lines')} isOpen={openSections.has('netLines')}
        onToggle={toggleSection} sectionRef={netLinesRef} isFocused={focusedSection === 'netLines'}>
        <div className="settings-row" title={t('settings.netLines.lineColoursHint', 'Colour of net connection lines. Left: the selected net (primary). Right: chain-adjacent nets reached through 2-pin bridge components in hierarchical highlight mode.')}>
          <label className="settings-label">{t('settings.netLines.lineColours.title', 'Line colours')}</label>
          <div className="net-line-color-chain">
            <input
              type="color"
              className="color-rule-color"
              value={colorToHex(draft.netLineColor)}
              onChange={(e) => updateDraft({ netLineColor: hexToColor(e.target.value) })}
              title={t('settings.netLines.primaryColourTitle', 'Primary net line colour (the selected net)')}
            />
            <span className="net-line-color-chain-link" aria-hidden="true">→</span>
            <input
              type="color"
              className="color-rule-color"
              value={colorToHex(draft.adjacentNetLineColor)}
              onChange={(e) => updateDraft({ adjacentNetLineColor: hexToColor(e.target.value) })}
              title={t('settings.netLines.adjacentColourTitle', 'Adjacent (chain-propagated) net line colour, used when Hierarchy Depth > 1')}
            />
          </div>
        </div>
        {themeStore.activeTheme().palette && (
          <p className="settings-hint">
            {/* i18n: {scheme} is a colour-scheme name (Light, Atari…); "DTIT Repair AI Default" is the default scheme's name */ t('settings.netLines.schemeNote', 'The {scheme} scheme sets the line colours; these apply on DTIT Repair AI Default.', { scheme: (() => { const th = themeStore.activeTheme(); const ref = themeDisplayName(th); return ref ? t(ref) : th.label; })() })}
          </p>
        )}
        <Slider label={t('settings.netLines.netLineWidth.label', 'Line Width')} value={draft.netLineWidth} min={0.5} max={5} step={0.5} field="netLineWidth" onUpdate={updateDraft}
          title={t('settings.netLines.netLineWidth.hint', 'Thickness of the connection lines drawn between pins of the same net when a net is selected')} />
        <Slider label={t('settings.netLines.netLineAlpha.label', 'Line Opacity')} value={draft.netLineAlpha} min={0} max={1} step={0.05} field="netLineAlpha" onUpdate={updateDraft}
          title={t('settings.netLines.netLineAlpha.hint', 'Transparency of net connection lines. 0 = invisible, 1 = fully opaque')} />
        <Slider label={/* i18n: slider row: dash length of dashed net lines; the row also switches dashing on/off */ t('settings.netLines.netLineDashLength.label', 'Dashed')} value={draft.netLineDashLength} min={2} max={20} step={1} field="netLineDashLength" toggleField="netLineDashed" unit="px" onUpdate={updateDraft}
          title={t('settings.netLines.netLineDashLength.hint', 'Length of each dash segment (screen pixels) in the dashed net line pattern')} />
        <Toggle label={t('settings.netLines.netLinePulse.label', 'Pulse Animation')} value={draft.netLinePulse} field="netLinePulse" onUpdate={updateDraft}
          title={t('settings.netLines.netLinePulse.hint', 'Animate net lines with a red traveling pulse effect, making the connection path easier to follow across the board')} />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.performance && (
      <CollapsibleSection id="performance" title={t('settings.performance.title', 'Rendering')} isOpen={openSections.has('performance')}
        onToggle={toggleSection} sectionRef={performanceRef} isFocused={focusedSection === 'performance'}>
        <div className="settings-subsection-label">{/* i18n: subsection heading: board render quality */ t('settings.performance.board', 'Board')}</div>
        <div className="settings-quality-preset"><QualityPresetCard /></div>
        <details className="settings-fine-tune" data-testid="settings-board-fine-tune">
          <summary>{t('settings.performance.fineTune', 'Fine-tune — the settings the preset sets')}</summary>
          <Toggle label={t('settings.performance.cap60Fps.label', 'Cap to 60 FPS')} value={draft.cap60Fps} field="cap60Fps" onUpdate={updateGlobal}
          title={t('settings.performance.cap60Fps.hint', 'Limit the renderer to 60 frames per second. Disable to let the ticker run at the display refresh rate (120/144/240 Hz) — smoother but more CPU/GPU work')} />
          <Toggle label={t('settings.performance.touchPerformanceMode.label', 'Touch device performance mode')} value={draft.touchPerformanceMode} field="touchPerformanceMode" onUpdate={updateGlobal}
          title={t('settings.performance.touchPerformanceMode.hint', "On a tablet (finger as the primary pointer): cap the board to 60 FPS instead of the panel's 120 and cap the render resolution at 1.5×. Edge smoothing stays on. Board text keeps full resolution. No effect on a mouse or trackpad machine. Takes effect when a board panel is next opened.")} />
          <Slider label={t('settings.performance.boardResolutionCap.label', 'Render resolution limit')} value={draft.boardResolutionCap} min={0} max={2} step={0.25} field="boardResolutionCap" onUpdate={updateGlobal} unit="×"
          title={t('settings.performance.boardResolutionCap.hint', "Ceiling on the board's render resolution in device pixels per CSS pixel. 0 = no limit of its own (a tablet still gets the touch profile's 1.5×). 1 draws 44 % of the pixels 1.5 does. Board text is unaffected.")} />
          <Toggle label={t('settings.performance.boardAntialiasing.label', 'Edge smoothing (MSAA)')} value={draft.boardAntialiasing} field="boardAntialiasing" onUpdate={updateGlobal}
          title={t('settings.performance.boardAntialiasing.hint', 'Multisampled rendering for the board. Keep it on: thin lines such as the board outline are thinner than a pixel when zoomed out and break into jaggies without it. Turning it off saves GPU work on a machine that cannot afford it. Takes effect when a board panel is next opened.')} />
          <Toggle label={t('settings.performance.traceCorners.label', 'Simple trace corners')} value={draft.traceCorners === 'simple'} field="traceCorners"
          onUpdate={(p) => { const v: unknown = p.traceCorners; updateGlobal({ traceCorners: (v === true || v === 'simple') ? 'simple' : 'round' }); }}
          title={t('settings.performance.traceCorners.hint', 'Bevelled bends and square ends instead of rounded ones: about half the trace geometry. Invisible when zoomed out; corners look square deep in.')} />
        </details>
        <div className="settings-subsection-label">{/* i18n: subsection heading: PDF render quality */ t('settings.performance.pdf', 'PDF')}</div>
        <PdfQualitySelector />
        <details className="settings-fine-tune" data-testid="settings-pdf-render-mode">
          <summary>{t('settings.pdf.renderMode.title', 'Render mode')}</summary>
          <PdfRenderModeSelector />
        </details>
        <div className="settings-subsection-label">{/* i18n: subsection heading: how text on the board is drawn */ t('settings.performance.boardText', 'Board text')}</div>
        <Toggle label={t('settings.performance.textFastMode.label', 'Board text on an overlay (recommended)')} value={draft.textFastMode} field="textFastMode" onUpdate={updateGlobal}
          title={t('settings.performance.textFastMode.hint', 'Draw board text on a 2D overlay instead of as in-scene text objects — much faster on dense boards, and the default since 2026-07. Off falls back to the legacy in-scene text.')} />
        {!draft.textFastMode && <>
          <Slider label={t('settings.performance.labelAtlasResolution.label', 'Label Atlas Resolution')} value={draft.labelAtlasResolution} min={4} max={24} step={1} field="labelAtlasResolution" onUpdate={updateGlobal}
          title={t('settings.performance.labelAtlasResolution.hint', 'Pixel multiplier for the BitmapFont atlases used by pin/net/part labels. Higher = sharper labels at deep zoom; texture memory grows ~quadratically. Default 8. Triggers a scene rebuild.')} />
          <Toggle label={t('settings.performance.hideTextDuringZoom.label', 'Hide Text During Zoom')} value={draft.hideTextDuringZoom} field="hideTextDuringZoom" onUpdate={updateGlobal}
          title={t('settings.performance.hideTextDuringZoom.hint', 'Temporarily hide all text labels while zooming or panning for smoother performance. Labels reappear when interaction stops')} />
        </>}
        <div className="settings-subsection-label">{t('settings.performance.diagnostics', 'Diagnostics')}</div>
        <Toggle label={t('settings.performance.showPerfOverlay.label', 'Show Perf Overlay')} value={draft.showPerfOverlay} field="showPerfOverlay" onUpdate={updateGlobal}
          title={t('settings.performance.showPerfOverlay.hint', "Show per-phase frame-time stats (frame / lod / sel / net / gpu) on each board panel. Same toggle as the small 'i' button at the bottom-left of a panel")} />
        <Toggle label={/* i18n: keep the "[Debug]" prefix */ t('settings.performance.showPadVertices.label', '[Debug] Pad Vertex Crosshairs')} value={draft.showPadVertices} field="showPadVertices" onUpdate={updateGlobal}
          title={t('settings.performance.showPadVertices.hint', "Draw magenta crosshair markers at each pin's exact coordinate from the board file. Useful for verifying parser accuracy")} />
        <Toggle label={/* i18n: keep the "[Debug]" prefix */ t('settings.performance.showVertexNumbers.label', '[Debug] Outline Vertex Numbers')} value={draft.showVertexNumbers} field="showVertexNumbers" onUpdate={updateGlobal}
          title={t('settings.performance.showVertexNumbers.hint', 'Show numbered markers at each board outline vertex. Yellow = unique, orange = duplicate coordinates. Works for all board formats')} />
      </CollapsibleSection>
      )}

      {activeTab === SECTION_TO_TAB.pdf && (
      <CollapsibleSection id="pdf" title={t('settings.pdf.title', 'PDF Viewer')} isOpen={openSections.has('pdf')}
        onToggle={toggleSection} sectionRef={pdfRef} isFocused={focusedSection === 'pdf'}>
        <p className="settings-hint">{t('settings.pdf.qualityNote', 'Quality and render mode are under Settings ▸ Rendering.')}</p>
        <div className="settings-subsection-label">{t('settings.pdf.watermarkFilter.title', 'Watermark filter')}</div>
        <PdfWatermarkFilterEditor />
        <div className="settings-subsection-label">{/* i18n: subsection heading: moving around in the PDF */ t('settings.pdf.navigation', 'Navigation')}</div>
        <PdfInertiaToggle />
        <Toggle label={t('settings.pdf.pdfEnableBoundaries.label', 'Pan Boundaries')} value={draft.pdfEnableBoundaries} field="pdfEnableBoundaries" onUpdate={updateGlobal}
          title={t('settings.pdf.pdfEnableBoundaries.hint', 'Clamp PDF pan to page edges: prevents scrolling off the document at the first/last page and centers horizontally when the page fits the viewport. Page-flip thresholds still fire as you cross them either way. Zoom range stays at 0.5×–10× regardless.')} />
        <Toggle label={/* i18n: a thin rail on the PDF's edge for jumping to a page */ t('settings.pdf.pdfPageScrubber.label', 'Page scrubber')} value={draft.pdfPageScrubber} field="pdfPageScrubber" onUpdate={updateGlobal}
          title={t('settings.pdf.pdfPageScrubber.hint', "A thin rail on the PDF's right edge: click or drag along it to jump to a page, with the page number shown as you go.")} />
        <div className="settings-subsection-label">{t('settings.pdf.shortcuts', 'Shortcuts (when PDF panel is active)')}</div>
        <div className="pdf-shortcuts-list">
          {shortcuts.filter(s => s.category === 'pdf').map(s => (
            <div key={s.id} className="shortcuts-row">
              <span className="shortcuts-label" title={t(s.description)}>{t(s.label)}</span>
              <kbd className="shortcuts-key">{formatShortcut(s.id)}</kbd>
            </div>
          ))}
        </div>
        <div className="settings-subsection-label">{t('settings.pdf.scrollWheelBehavior', 'Scroll wheel behavior')}</div>
        <p className="settings-hint">{/* i18n: "Page" is the name of the scroll action that flips pages */ t('settings.pdf.scrollHint', 'Click a pill to change what that scroll does. Pinch always zooms, dragging always pans; Page flips one page per notch.')}</p>
        <ScrollBindingsEditor />
      </CollapsibleSection>
      )}

      {activeTab === 'system' && (
        <>
          {!isLiteBuild() && <SoftwareUpdateSection />}
          {/* Cache/render resets are troubleshooting tools, not everyday
              controls — demoted from the panel header into their own block. */}
          <StandaloneCollapsibleSection title={t('settings.troubleshooting.title', 'Troubleshooting')} defaultOpen={false}
            storageKey="troubleshooting" searchSectionId="troubleshooting">
            <CacheControlBar hasBoard={hasBoard} />
            <LocalSettingsResetBar />
          </StandaloneCollapsibleSection>
        </>
      )}

      {activeTab === SECTION_TO_TAB.server && (
      <>
      {/* The everyday section first (scan/index controls); database stats,
          dedup and the destructive resets live in their own block below. */}
      <CollapsibleSection id="server" title={t('settings.server.title', 'Scanning & Indexing')} isOpen={openSections.has('server')}
        onToggle={toggleSection} sectionRef={serverRef} isFocused={focusedSection === 'server'}>
        <LibraryFolderSetting />
        <AutoScanToggle />
        <AutoBindSection />
        <LibrarySettingsSection />
      </CollapsibleSection>
      <CollapsibleSection id="dbinfo" title={t('settings.dbinfo.title', 'Database info')} isOpen={openSections.has('dbinfo')}
        onToggle={toggleSection} sectionRef={dbinfoRef} isFocused={focusedSection === 'dbinfo'}>
        <DatabaseInfoSection />
      </CollapsibleSection>
      </>
      )}

      {activeTab === SECTION_TO_TAB.shortcuts && (
      <CollapsibleSection id="shortcuts" title={t('settings.shortcuts.title', 'Keyboard Shortcuts')} isOpen={openSections.has('shortcuts')}
        onToggle={toggleSection} sectionRef={shortcutsRef} isFocused={focusedSection === 'shortcuts'}>
        {CATEGORY_ORDER.map(cat => (
          <div key={cat} className="shortcuts-category">
            <div className="shortcuts-category-title">{t(CATEGORY_LABELS[cat])}</div>
            {shortcuts.filter(s => s.category === cat && !s.hideInList).map(s => (
              <div key={s.id} className="shortcuts-row">
                <span className="shortcuts-label" title={t(s.description)}>{t(s.label)}</span>
                <kbd className="shortcuts-key">{formatShortcut(s.id)}</kbd>
              </div>
            ))}
          </div>
        ))}
      </CollapsibleSection>
      )}

      {activeTab === 'library' && (
        <LibraryTab />
      )}

      {activeTab === 'integrations' && (
        <IntegrationsSection />
      )}

      {activeTab === 'board' && (
        <button className="settings-reset-btn" onClick={handleReset}
          title={isBoardMode ? t('settings.reset.toGlobalTitle', 'Clear all board overrides — revert to global settings') : t('settings.reset.toDefaultsTitle', 'Reset all settings to defaults (board render + input behavior)')}>
          {isBoardMode ? t('settings.reset.toGlobal', 'Reset to Global') : t('settings.reset.toDefaults', 'Reset to Defaults')}
        </button>
      )}
      </div>
      </OverrideContext.Provider>
    </div>
    </SettingsSearchProvider>
  );
}

// ---- Tab pill with match-count badge + search-clear-on-switch helpers ----

/** Board-tab toggle for Interactive (Resize) Mode. Clicking board elements
 *  while ON opens a resize popup for the clicked element class. Prominent
 *  top-of-list card with a description and an attention bump while off. */
function InteractiveModeToggle() {
  const t = useT();
  const enabled = useSyncExternalStore(
    (cb) => resizeModeStore.subscribe(cb),
    () => resizeModeStore.enabled,
  );
  return (
    <button
      type="button"
      className={`interactive-mode-toggle${enabled ? ' active' : ''}`}
      onClick={() => resizeModeStore.toggle()}
      title={t('settings.interactive.title', 'Click a pin, component, label, or empty board to resize it directly. The whole board updates live.')}
    >
      <IconClick size={22} className="interactive-mode-icon" />
      <span className="interactive-mode-text">
        <strong>{enabled ? /* i18n: the mode's name with its on-state; keep "ON" in caps */ t('settings.interactive.nameOn', 'Interactive mode · ON') : t('settings.interactive.name', 'Interactive mode')}</strong>
        <span className="interactive-mode-desc">
          {enabled
            ? t('settings.interactive.descOn', 'Click a pin, component, label, or empty board to resize it live.')
            : t('settings.interactive.descOff', 'Resize board elements by clicking them — sizes update live.')}
        </span>
      </span>
    </button>
  );
}

function TabPill({ tab, activeTab, setActiveTab }: {
  tab: SettingsTabId;
  activeTab: SettingsTabId;
  setActiveTab: (id: SettingsTabId) => void;
}) {
  const t = useT();
  const { active, matches } = useSettingsSearch();
  const count = matches.perTabCount.get(tab) ?? 0;
  const isActive = activeTab === tab;
  const Icon = TAB_ICONS[tab];
  // Every tab is a fixed-width cell with the icon at a fixed spot, so
  // switching tabs never moves any icon. The open tab's name is drawn
  // underneath its icon (absolutely positioned, so it doesn't widen the
  // cell either). The label is always the hover tooltip.
  return (
    <button
      type="button"
      className={`library-tab icon-tab settings-tab-iconed ${isActive ? 'active' : ''}${active && count > 0 ? ' settings-tab-has-match' : ''}`}
      onClick={() => setActiveTab(tab)}
      data-title={t(TAB_LABELS[tab])}
      aria-label={t(TAB_LABELS[tab])}
      data-settings-tab={tab}
    >
      <Icon size={14} />
      {isActive && <span className="icon-tab-caption">{t(TAB_LABELS[tab])}</span>}
      {active && count > 0 && <span className="settings-tab-match-badge">{count}</span>}
    </button>
  );
}

/** Inline note when a search has zero matches on the ACTIVE tab — names the
 *  tabs that do match instead of leaving the body silently empty. Deliberately
 *  does NOT auto-switch tabs; moving the user without asking is worse. */
function SearchEmptyState({ activeTab, goTab }: {
  activeTab: SettingsTabId;
  goTab: (id: SettingsTabId) => void;
}) {
  const t = useT();
  const { active, matches } = useSettingsSearch();
  if (!active) return null;
  if ((matches.perTabCount.get(activeTab) ?? 0) > 0) return null;
  const others = TAB_ORDER.filter(it => it !== activeTab && (matches.perTabCount.get(it) ?? 0) > 0);
  return (
    <div className="settings-search-empty">
      {others.length === 0 ? (
        t('settings.search.noMatches', 'No settings match this search.')
      ) : (
        <>
          {/* i18n: followed by links like "3 on Board, 1 on Input" */ t('settings.search.noMatchesOnTab', 'No matches on this tab —')}{' '}
          {others.map((tab, i) => (
            <span key={tab}>
              {i > 0 && ', '}
              <button type="button" className="settings-search-empty-link" onClick={() => goTab(tab)}>
                {/* i18n: a link in the empty-search note: {n} matches on the tab named {tab} */ t('settings.search.countOnTab', '{n} on {tab}', { n: matches.perTabCount.get(tab) ?? 0, tab: t(TAB_LABELS[tab]) })}
              </button>
            </span>
          ))}
        </>
      )}
    </div>
  );
}


function useThemeId(): string {
  return useSyncExternalStore(
    (cb) => themeStore.subscribe(cb),
    () => themeStore.activeId,
  );
}

// Module-level cache so the snapshot reference stays stable across calls
// within the same render pass — useSyncExternalStore requires this. The
// cache is invalidated on every themeStore notify so reads after a mutation
// pick up fresh values. Same pattern as in components/home/HomeBackdrop.tsx.
let _themeOverridesCache: { accent: string | null; background: string | null; chrome: string | null } | null = null;
themeStore.subscribe(() => { _themeOverridesCache = null; });
function _getThemeOverridesSnapshot() {
  if (!_themeOverridesCache) {
    _themeOverridesCache = {
      accent: themeStore.accentOverride,
      background: themeStore.backgroundOverride,
      chrome: themeStore.chromeOverride,
    };
  }
  return _themeOverridesCache;
}

function useThemeOverrides() {
  return useSyncExternalStore(
    (cb) => themeStore.subscribe(cb),
    _getThemeOverridesSnapshot,
  );
}

interface TokenPickerBlockProps {
  /** Section heading (uppercase). */
  title: string;
  /** Tooltip / description shown beneath the picker. */
  hint: React.ReactNode;
  /** Currently effective hex (override if set, else theme default). */
  effective: string;
  /** Override hex if user has set one, else null. */
  override: string | null;
  /** Called when the user picks a colour. */
  onChange: (hex: string) => void;
  /** Called when the user clicks "Reset". */
  onReset: () => void;
  /** Optional preset swatches. */
  presets?: ReadonlyArray<{ hex: string; label: string }>;
}

/** A single row block in the ThemeTab: title (with Reset button on the
 *  right when an override is active) → colour input + hex readout →
 *  optional preset swatches → hint text. */
function TokenPickerBlock({
  title,
  hint,
  effective,
  override,
  onChange,
  onReset,
  presets,
}: TokenPickerBlockProps) {
  const t = useT();
  const eff = effective.toLowerCase();
  return (
    <div>
      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
        <span>{title}</span>
        {override && (
          <button
            type="button"
            onClick={onReset}
            style={{
              marginLeft: 'auto',
              background: 'none',
              border: '1px solid var(--border)',
              color: 'var(--text-secondary)',
              fontSize: 10,
              padding: '2px 8px',
              borderRadius: 3,
              cursor: 'pointer',
              textTransform: 'none',
              letterSpacing: 0,
            }}
            title={t('settings.theme.resetTitle', "Revert to the active theme's default")}
          >
            {/* i18n: small button: back to the theme's own colour */ t('settings.theme.reset', 'Reset')}
          </button>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px 8px' }}>
        <input
          type="color"
          value={eff}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
          title={/* i18n: {name} is the lower-cased block title: accent, background, chrome */ t('settings.theme.pickColour', 'Pick a {name} colour', { name: title.toLowerCase() })}
          style={{
            width: 36,
            height: 24,
            padding: 0,
            border: '1px solid var(--border)',
            borderRadius: 3,
            background: 'transparent',
            cursor: 'pointer',
          }}
        />
        <code style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'ui-monospace, Menlo, Consolas, monospace' }}>
          {eff.toUpperCase()}
          {override == null && <span style={{ opacity: 0.6, marginLeft: 6 }}>{/* i18n: beside a hex colour: the value comes from the theme, nothing overridden */ t('settings.theme.themeDefault', '(theme default)')}</span>}
        </code>
      </div>
      {presets && presets.length > 0 && (
        <div role="listbox" aria-label={t('settings.theme.presets', '{name} presets', { name: title })} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '0 8px' }}>
          {presets.map((p) => {
            const active = p.hex.toLowerCase() === eff;
            return (
              <button
                key={p.hex}
                type="button"
                onClick={() => onChange(p.hex)}
                title={`${p.label} · ${p.hex.toUpperCase()}`}
                aria-label={p.label}
                aria-pressed={active}
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 4,
                  background: p.hex,
                  border: active ? '2px solid var(--text-primary)' : '1px solid var(--border)',
                  cursor: 'pointer',
                  padding: 0,
                  outline: 'none',
                }}
              />
            );
          })}
        </div>
      )}
      <div style={{ fontSize: 11, color: 'var(--text-secondary)', padding: '6px 8px 0' }}>
        {hint}
      </div>
    </div>
  );
}

const MONO = 'ui-monospace, Menlo, Consolas, monospace';

/** Compact one-line colour control: label, swatch input, hex readout, and an
 *  optional clear (×) button when the value is an active override. */
function MiniColorRow({
  label,
  value,
  onChange,
  onClear,
  note,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  onClear?: () => void;
  note?: React.ReactNode;
}) {
  const t = useT();
  const v = (value || '#000000').toLowerCase();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
      <span style={{ fontSize: 11, color: 'var(--text-secondary)', minWidth: 104 }}>{label}</span>
      <input
        type="color"
        value={v}
        onChange={(e) => onChange(e.target.value.toLowerCase())}
        title={/* i18n: {name} is the lower-cased row label, e.g. "board fill" */ t('settings.theme.pickValue', 'Pick {name}', { name: label.toLowerCase() })}
        style={{ width: 30, height: 22, padding: 0, border: '1px solid var(--border)', borderRadius: 3, background: 'transparent', cursor: 'pointer' }}
      />
      <code style={{ fontSize: 10.5, color: 'var(--text-secondary)', fontFamily: MONO }}>{v.toUpperCase()}</code>
      {note && <span style={{ fontSize: 10, color: 'var(--text-secondary)', opacity: 0.7 }}>{note}</span>}
      {onClear && (
        <button
          type="button"
          onClick={onClear}
          title={t('settings.theme.clearOverrideTitle', 'Clear this override — fall back to the global setting')}
          style={{ marginLeft: 'auto', background: 'none', border: '1px solid var(--border)', color: 'var(--text-secondary)', fontSize: 10, lineHeight: 1, padding: '2px 6px', borderRadius: 3, cursor: 'pointer' }}
        >
          ×
        </button>
      )}
    </div>
  );
}

const GROUP_LABEL: React.CSSProperties = { fontSize: 10.5, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)', margin: '8px 0 2px' };

/**
 * Custom theme editor — the single user-editable theme. Edits its interface
 * baseline (ui) + board palette directly, and exposes pin colours as
 * *overrides* over the global render settings (set = override, × = inherit),
 * exactly the "global settings + overrides if set" model. Lives at the bottom
 * of the Theme tab; creating it adds a "Custom" entry to the board-theme list.
 */
/** Board-canvas colour editor (Theme tab). Reads the active theme's board
 *  palette; edits route through the copy-to-custom gate. */
function ThemeBoardColorsEditor() {
  const t = useT();
  useThemeId();
  const board = themeStore.activeTheme().board;
  const setBoard = (k: keyof Theme['board'], hex: string) => {
    if (gateThemeEdit(t)) themeStore.updateCustom({ board: { [k]: hex } });
  };
  return (
    <div>
      <div style={GROUP_LABEL}>{t('settings.theme.boardCanvas', 'Board canvas')}</div>
      <MiniColorRow label={/* i18n: colour row: the background behind the board */ t('settings.theme.canvas', 'Canvas')} value={board.canvasBackground} onChange={(h) => setBoard('canvasBackground', h)} />
      <MiniColorRow label={t('settings.theme.boardFill', 'Board fill')} value={board.boardFill} onChange={(h) => setBoard('boardFill', h)} />
      <MiniColorRow label={/* i18n: colour row: the board's edge line */ t('settings.theme.outline', 'Outline')} value={board.outline} onChange={(h) => setBoard('outline', h)} />
      <MiniColorRow label={/* i18n: colour row: the selected part's highlight */ t('settings.theme.selection', 'Selection')} value={board.selection} onChange={(h) => setBoard('selection', h)} />
      <MiniColorRow label={/* i18n: colour row: the selection colour in Butterfly view (both sides side by side) */ t('settings.theme.butterfly', 'Butterfly')} value={board.butterflySelection} onChange={(h) => setBoard('butterflySelection', h)} />
      <MiniColorRow label={t('settings.theme.pinLabels', 'Pin labels')} value={board.labelText} onChange={(h) => setBoard('labelText', h)} />
      <MiniColorRow label={t('settings.theme.partLabels', 'Part labels')} value={board.labelPart} onChange={(h) => setBoard('labelPart', h)} />
      <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', opacity: 0.7, padding: '2px 0' }}>
        {t('settings.theme.boardCanvasNote', 'Net-label colours are under “Net labels” below. Body text and the secondary surface/border tiers are derived automatically for contrast.')}
      </div>
    </div>
  );
}

/** Component fill-colour editor (Theme tab) — the part-type list with
 *  per-type fill colour, carried by the theme. Pad/Body shape columns are
 *  hidden (rarely used; data + code retained). Edits route through the gate. */
function ThemeComponentFillsEditor() {
  const t = useT();
  useThemeId();
  const settings = useEffectiveSettings();
  const types = settings.partTypes;
  // PartTypeActions only exposes update — the theme editor retints / re-prefixes
  // the standard type set; add/remove of types isn't offered here.
  const actions: PartTypeActions = {
    update: (id, patch) => {
      if (!gateThemeEdit(t)) return;
      themeStore.setCustomOverride('partTypes', renderSettingsStore.settings.partTypes.map(it => it.id === id ? { ...it, ...patch } : it));
    },
  };
  return (
    <div>
      <div style={GROUP_LABEL}>{t('settings.theme.componentFills', 'Component fills')}</div>
      <PartTypesSection types={types} actions={actions} hideShapes />
    </div>
  );
}

/** Custom-theme management strip — delete the single custom slot. Shown only
 *  when a custom theme exists. Creation happens implicitly on first edit. */
function CustomThemeStrip() {
  const t = useT();
  useThemeId();
  if (!themeStore.customTheme) return null;
  return (
    <div style={{ ...GROUP_LABEL, display: 'flex', alignItems: 'center', gap: 8 }}>
      <span>{themeStore.isCustomActive ? t('settings.theme.customThemeActive', 'Custom theme (active)') : t('settings.theme.customTheme', 'Custom theme')}</span>
      <button
        type="button"
        onClick={() => { if (confirm(t('settings.theme.confirmDeleteCustom', 'Delete the custom theme? This reverts to DTIT Repair AI Default.'))) themeStore.resetCustom(); }}
        style={{ marginLeft: 'auto', background: 'none', border: '1px solid var(--border)', color: 'var(--danger)', fontSize: 10, padding: '2px 8px', borderRadius: 3, cursor: 'pointer', textTransform: 'none', letterSpacing: 0 }}
        title={t('settings.theme.deleteCustomTitle', 'Delete the custom theme')}
      >
        {t('settings.theme.deleteCustom', 'Delete custom')}
      </button>
    </div>
  );
}

/** Live effective render settings (global ⊕ board ⊕ theme overrides). */
function useEffectiveSettings(): RenderSettings {
  return useSyncExternalStore(
    (cb) => renderSettingsStore.subscribe(cb),
    () => renderSettingsStore.settings,
  );
}

/**
 * Gate a theme-colour edit. If the custom theme is already active, runs the
 * edit directly. Otherwise asks once to fork the current theme into the
 * single custom slot (overwriting it if one exists) and switches to it, then
 * runs the edit. Returns true if the edit should proceed. Editing built-in
 * themes is never destructive — it always forks to custom first.
 */
function gateThemeEdit(t: TFn): boolean {
  if (themeStore.isCustomActive) return true;
  const had = !!themeStore.customTheme;
  const ok = confirm(
    had
      ? t('settings.theme.confirmForkOverwrite', 'Editing colours here will overwrite your existing custom theme with the current theme + this change, and switch to it. Continue?')
      : t('settings.theme.confirmFork', 'Editing colours here will create a custom theme from the current one and switch to it. Continue?'),
  );
  if (!ok) return false;
  // Fork the currently-active theme (preserving its palette) into the custom
  // slot and switch to it.
  themeStore.forkToCustom();
  return true;
}

/** Pin-group colour editor (Theme tab). Reads the effective pinGroups and
 *  writes the whole array to the active theme via the copy-to-custom gate. */
function ThemePinGroupsEditor() {
  const t = useT();
  useThemeId(); // re-render on theme switch
  const settings = useEffectiveSettings();
  const groups = settings.pinGroups ?? [];

  // Commit a transformed copy of the groups through the gate.
  const commit = (next: PinGroup[]) => {
    if (!gateThemeEdit(t)) return;
    themeStore.setCustomOverride('pinGroups', next);
  };
  const editRule = (gi: number, ri: number, patch: Partial<PinGroupRule>) =>
    commit(groups.map((g, i) => i !== gi ? g : { ...g, rules: g.rules.map((r, j) => j !== ri ? r : { ...r, ...patch }) }));
  const removeRule = (gi: number, ri: number) =>
    commit(groups.map((g, i) => i !== gi ? g : { ...g, rules: g.rules.filter((_, j) => j !== ri) }));
  const addRule = (gi: number) =>
    commit(groups.map((g, i) => i !== gi ? g : { ...g, rules: [...g.rules, { id: `r${Date.now()}`, keywords: '', color: '#888888' }] }));
  const setOutline = (gi: number, on: boolean) =>
    commit(groups.map((g, i) => i !== gi ? g : { ...g, outlineOnly: on }));

  return (
    <div>
      <div style={GROUP_LABEL}>{t('settings.theme.pinColours', 'Pin colours (by net group)')}</div>
      <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', opacity: 0.75, padding: '0 0 6px' }}>
        {rich(t('settings.theme.pinColoursHint', 'Keywords are comma-separated, matched case-insensitively (substring; {star} = wildcard, {hash} = digits). First match across groups wins, in order.', { star: slot('star'), hash: slot('hash') }), {
          star: <code style={{ fontFamily: MONO }} translate="no">*</code>,
          hash: <code style={{ fontFamily: MONO }} translate="no">#</code>,
        })}
      </div>
      {groups.map((g, gi) => (
        <div key={g.id} style={{ marginBottom: 8, border: '1px solid var(--border)', borderRadius: 5, padding: '6px 8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }} translate="no">{g.label}</span>
            <label style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, color: 'var(--text-secondary)', cursor: 'pointer' }}
              title={t('settings.theme.outlineOnlyTitle', 'Render matching pins as outline-only circles (no fill / no labels) — e.g. no-connect pins.')}>
              <input type="checkbox" checked={g.outlineOnly} onChange={(e) => setOutline(gi, e.target.checked)} />
              {/* i18n: checkbox beside a pin group: its pins are drawn as empty circles */ t('settings.theme.outlineOnly', 'outline-only')}
            </label>
          </div>
          {g.rules.map((r, ri) => (
            <PinGroupRuleRow key={r.id} rule={r}
              onKeywords={(kw) => editRule(gi, ri, { keywords: kw })}
              onColor={(c) => editRule(gi, ri, { color: c })}
              onRemove={() => removeRule(gi, ri)} />
          ))}
          <button type="button" className="color-rule-add-btn" style={{ marginTop: 2 }} onClick={() => addRule(gi)} title={t('settings.theme.addRuleTitle', 'Add a keyword→colour rule to this group')}>{/* i18n: small button that adds a keyword→colour rule */ t('settings.theme.addRule', '+ rule')}</button>
        </div>
      ))}
      <div style={GROUP_LABEL}>{t('settings.theme.defaultPinColour', 'Default pin colour (no group matched)')}</div>
      <MiniColorRow label={t('settings.theme.topSide', 'Top side')} value={settings.defaultPinColorTop}
        onChange={(h) => { if (gateThemeEdit(t)) themeStore.setCustomOverride('defaultPinColorTop', h); }} />
      <MiniColorRow label={t('settings.theme.bottomSide', 'Bottom side')} value={settings.defaultPinColorBottom}
        onChange={(h) => { if (gateThemeEdit(t)) themeStore.setCustomOverride('defaultPinColorBottom', h); }} />

      <ThemeNetLabelEditor />
    </div>
  );
}

/** Net-name label styling — font colour + background colour & opacity. Lives
 *  with the net colours (Pin colours section). Font is theme.board.labelNet;
 *  the background box (shown when the per-side bg toggle is on) is
 *  theme.board.netLabelBg / netLabelBgOpacity. All route through the gate. */
function ThemeNetLabelEditor() {
  const t = useT();
  useThemeId();
  const board = themeStore.activeTheme().board;
  const opacity = board.netLabelBgOpacity ?? 0.6;
  return (
    <div>
      <div style={GROUP_LABEL}>{t('settings.theme.netLabels', 'Net labels')}</div>
      <MiniColorRow label={/* i18n: colour row: the net-name text colour */ t('settings.theme.font', 'Font')} value={board.labelNet}
        onChange={(h) => { if (gateThemeEdit(t)) themeStore.updateCustom({ board: { labelNet: h } }); }} />
      <MiniColorRow label={/* i18n: colour row: the plate behind a net name */ t('settings.theme.netLabelBg', 'Background')} value={board.netLabelBg ?? '#000000'}
        onChange={(h) => { if (gateThemeEdit(t)) themeStore.updateCustom({ board: { netLabelBg: h } }); }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
        <span style={{ fontSize: 11, color: 'var(--text-secondary)', minWidth: 104 }}>{/* i18n: slider row: opacity of the plate behind a net name; "Bg" = background */ t('settings.theme.bgOpacity', 'Bg opacity')}</span>
        <input type="range" min={0} max={1} step={0.05} value={opacity}
          onChange={(e) => { if (gateThemeEdit(t)) themeStore.updateCustom({ board: { netLabelBgOpacity: parseFloat(e.target.value) } }); }}
          style={{ flex: 1, accentColor: 'var(--accent)' }} />
        <code style={{ fontSize: 10.5, color: 'var(--text-secondary)', fontFamily: MONO, minWidth: 28, textAlign: 'right' }}>{Math.round(opacity * 100)}%</code>
      </div>
      <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', opacity: 0.7, padding: '2px 0' }}>
        {t('settings.theme.netLabelsNote', 'The background box appears when net-label backgrounds are enabled (Board ▸ Labels).')}
      </div>
    </div>
  );
}

/** One pin-group rule row: keywords (commit on blur) + colour (live) + remove. */
function PinGroupRuleRow({ rule, onKeywords, onColor, onRemove }: {
  rule: PinGroupRule;
  onKeywords: (kw: string) => void;
  onColor: (c: string) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const [text, setText] = useState(rule.keywords);
  const [prev, setPrev] = useState(rule.keywords);
  if (prev !== rule.keywords) { setPrev(rule.keywords); setText(rule.keywords); }
  const commit = () => { if (text !== rule.keywords) onKeywords(text); };
  return (
    <div className="color-rule-row">
      <input type="text" className="color-rule-pattern" value={text}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        placeholder="VCC, 3V3, …" translate="no" title={t('settings.theme.keywordsTitle', 'Comma-separated keywords')} />
      <input type="color" className="color-rule-color" value={rule.color} onChange={(e) => onColor(e.target.value)} />
      <button className="color-rule-remove" onClick={onRemove} title={t('settings.theme.removeRule', 'Remove rule')}>×</button>
    </div>
  );
}

function ThemeTab() {
  const t = useT();
  const activeId = useThemeId();
  const themes: Theme[] = themeStore.list();
  const overrides = useThemeOverrides();
  const activeTheme = themes.find((th) => th.id === activeId);
  const effectiveAccent = overrides.accent ?? activeTheme?.ui.accent ?? '#4a9eff';
  const effectiveBackground = overrides.background ?? activeTheme?.ui.bgPrimary ?? '#08080c';
  const effectiveChrome = overrides.chrome ?? activeTheme?.ui.bgTertiary ?? '#0c1424';

  return (
    <div className="settings-section-body" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)', marginBottom: 6 }}>
          {t('settings.theme.boardTheme.title', 'Board theme')}
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', padding: '0 8px 6px' }}>
          {t('settings.theme.boardThemeHint', "Picks the canvas / board-side colour set (background, fill, outline, selection accent) and any per-theme settings overlays. Light themes also set a light interface baseline; text auto-adjusts for contrast. The colour pickers below override the chosen theme's chrome.")}
        </div>
        <div role="radiogroup" aria-label={t('settings.theme.boardTheme.title', 'Board theme')} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {themes.map(it => (
            <label
              key={it.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 4,
                cursor: 'pointer',
                background: activeId === it.id ? 'var(--bg-secondary)' : 'transparent',
              }}
            >
              <input
                type="radio"
                name="theme-picker"
                value={it.id}
                checked={activeId === it.id}
                onChange={() => themeStore.setTheme(it.id)}
              />
              {(() => { const ref = themeDisplayName(it); return ref ? <span>{t(ref)}</span> : <span translate="no">{it.label}</span>; })()}
              <span
                style={{
                  marginLeft: 'auto',
                  width: 14,
                  height: 14,
                  borderRadius: 3,
                  background: it.board.canvasBackground,
                  border: `1px solid ${it.ui.border}`,
                  boxShadow: `inset 0 0 0 1px ${it.board.boardFill}`,
                }}
                aria-hidden="true"
              />
            </label>
          ))}
        </div>
      </div>

      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)' }}>
        {t('settings.theme.interfaceColours.title', 'Interface colours')}
      </div>

      <TokenPickerBlock
        title={/* i18n: the interface's accent colour (focus, active states, links) */ t('settings.theme.accent.title', 'Accent')}
        effective={effectiveAccent}
        override={overrides.accent}
        onChange={(h) => themeStore.setAccent(h)}
        onReset={() => themeStore.setAccent(null)}
        presets={ACCENT_PRESETS}
        hint={rich(t('settings.theme.accentHint', 'Drives {accent} (focus, active states, links) and {accentHover} (derived in CSS via {colorMix}). Pill colours and selection (yellow) are independent.', { accent: slot('accent'), accentHover: slot('accentHover'), colorMix: slot('colorMix') }), {
          accent: <code style={{ fontFamily: MONO }} translate="no">--accent</code>,
          accentHover: <code style={{ fontFamily: MONO }} translate="no">--accent-hover</code>,
          colorMix: <code style={{ fontFamily: MONO }} translate="no">color-mix</code>,
        })}
      />

      <TokenPickerBlock
        title={/* i18n: the interface's background colour */ t('settings.theme.background.title', 'Background')}
        effective={effectiveBackground}
        override={overrides.background}
        onChange={(h) => themeStore.setBackground(h)}
        onReset={() => themeStore.setBackground(null)}
        hint={rich(t('settings.theme.backgroundHint', 'The canvas + interactive surface tier. Drives {bgPrimary}; {bgSecondary} (cards, button surfaces) cascades 6% lighter.', { bgPrimary: slot('bgPrimary'), bgSecondary: slot('bgSecondary') }), {
          bgPrimary: <code style={{ fontFamily: MONO }} translate="no">--bg-primary</code>,
          bgSecondary: <code style={{ fontFamily: MONO }} translate="no">--bg-secondary</code>,
        })}
      />

      <TokenPickerBlock
        title={/* i18n: the interface "chrome": toolbar, status bar, tab strip surfaces */ t('settings.theme.chrome.title', 'Chrome')}
        effective={effectiveChrome}
        override={overrides.chrome}
        onChange={(h) => themeStore.setChrome(h)}
        onReset={() => themeStore.setChrome(null)}
        hint={rich(t('settings.theme.chromeHint', 'Toolbar, status bar, and tab strip surfaces. Drives {bgTertiary}; {border} (panel boundaries) cascades 12% lighter.', { bgTertiary: slot('bgTertiary'), border: slot('border') }), {
          bgTertiary: <code style={{ fontFamily: MONO }} translate="no">--bg-tertiary</code>,
          border: <code style={{ fontFamily: MONO }} translate="no">--border</code>,
        })}
      />

      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)' }}>
        {t('settings.interface.scale', 'Interface scale')}
      </div>
      <InterfaceScaleSlider />

      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)', paddingTop: 4 }}>
        {t('settings.interface.language', 'Language')}
      </div>
      <LanguageSelect />

      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)', paddingTop: 4 }}>
        {t('settings.theme.sidebarNavigation.title', 'Sidebar navigation')}
      </div>
      <SidebarNavSwitch />

      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-secondary)', borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        {t('settings.theme.boardPinColours', 'Board & pin colours')}
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)', padding: '0 0 2px' }}>
        {t('settings.theme.boardPinColoursHint', 'These are carried by the theme. Editing any of them copies the current theme into your custom theme (one slot) and switches to it.')}
      </div>
      <CustomThemeStrip />
      <ThemeBoardColorsEditor />
      <ThemePinGroupsEditor />
      <ThemeComponentFillsEditor />

    </div>
  );
}

// Suppress unused-warning when THEMES is only referenced indirectly via themeStore.list().
void THEMES;

function LibraryTab() {
  const t = useT();
  const obd = useObdForBoard(undefined);
  const [confirming, setConfirming] = useState(false);

  // Cold-start: when the user opens this tab, refresh the index status
  // from disk so "Last synced: ..." reflects index.json without waiting
  // for the user to view a board first.
  useEffect(() => { obd.refreshStatus(); obd.refreshFetchAll(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const fa = obd.fetchAllProgress;
  const downloading = !!fa?.running;

  return (
    <div className="settings-tab-body" data-testid="settings-library-tab">
      <div className="settings-row settings-toggle-row">
        <label className="settings-label">{t('settings.server.firstRunSetup', 'First-run library setup')}</label>
        <button className="settings-action-btn" onClick={() => firstRunStore.show()} data-testid="firstrun-show-btn">
          {t('settings.server.showAgain', 'Show again')}
        </button>
      </div>
      <LibrarySyncSection />

      <StandaloneCollapsibleSection title={t('settings.obd.title', 'OpenBoardData')} storageKey="obd" searchSectionId="obd">
        <p style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4, margin: '0 0 12px' }}>
          {rich(t('settings.obd.intro', 'Per-net diagnostic measurements (diode / voltage / resistance) and repair notes from {site}. Data is community-contributed under the {licence} license. DTIT Repair AI does not bundle this data; you fetch it on demand. Re-distribution requires keeping the same license — see {terms}.', { site: slot('site'), licence: slot('licence'), terms: slot('terms') }), {
            site: <a href="https://openboarddata.org" target="_blank" rel="noopener noreferrer" translate="no">openboarddata.org</a>,
            licence: <strong translate="no">ODbL 1.0</strong>,
            terms: <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">{/* i18n: link text inside the OpenBoardData note; "see the license terms" */ t('settings.obd.licenceTerms', 'the license terms')}</a>,
          })}
        </p>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
          <button
            onClick={() => obd.syncIndex()}
            disabled={obd.syncing}
            data-testid="obd-sync-btn"
          >
            {obd.syncing ? t('settings.obd.syncing', 'Syncing…') : /* i18n: OBD = OpenBoardData; fetches its board list */ t('settings.obd.syncIndex.title', 'Sync OBD index')}
          </button>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {obd.indexSynced
              ? t('settings.obd.lastSynced', 'Last synced: {at} · {n} boards', { at: obd.indexSyncedAt ?? '', n: obd.indexBoardCount })
              : t('settings.obd.neverSynced', 'Never synced')}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
          {downloading ? (
            <button onClick={() => obd.stopFetchAll()} data-testid="obd-fetch-all-stop">{t('settings.obd.stop', 'Stop')}</button>
          ) : (
            <button onClick={() => obd.fetchAll()} data-testid="obd-fetch-all-btn"
              title={t('settings.obd.downloadAllTitle', 'Fetch every board in the index that is not cached yet (~1 request per second)')}>
              {t('settings.obd.downloadAll', 'Download all boards')}
            </button>
          )}
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {downloading && fa
              ? t('settings.obd.progress', '{done} of {total} · {fetched} fetched · {skipped} cached', { done: fa.done, total: fa.total, fetched: fa.fetched, skipped: fa.skipped })
                + (fa.failed ? t('settings.obd.progressFailed', ' · {n} failed', { n: fa.failed }) : '')
                + (fa.current ? ` · ${fa.current}` : '')
              : obd.indexSynced
                ? t('settings.obd.cached', '{cached} of {total} boards cached', { cached: obd.indexCached, total: obd.indexBoardCount })
                  + (fa && !fa.running && fa.total > 0 ? t('settings.obd.lastRun', ' · last run: {fetched} fetched, {failed} failed', { fetched: fa.fetched, failed: fa.failed }) : '')
                : /* i18n: "Download all" is the button beside this text */ t('settings.obd.syncFirst', 'Sync the index first, or click Download all — it syncs on its own.')}
          </span>
        </div>
        {downloading && fa && fa.total > 0 && (
          <div className="obd-fetchall-bar" aria-hidden="true">
            <div className="obd-fetchall-fill" style={{ width: `${Math.round((fa.done / fa.total) * 100)}%` }} />
          </div>
        )}
        {obd.error && (
          <div style={{ color: '#c33', fontSize: 12, marginBottom: 8 }}>{obd.error}</div>
        )}

        <div style={{ marginTop: 12 }}>
          {!confirming ? (
            <button onClick={() => setConfirming(true)}>{t('settings.obd.deleteAll.title', 'Delete all OBD data')}</button>
          ) : (
            <span>
              <strong>{t('settings.obd.areYouSure', 'Are you sure?')}</strong>{' '}
              <button onClick={async () => { await obd.clearCache(); setConfirming(false); }}>
                {t('settings.obd.yesDelete', 'Yes, delete')}
              </button>{' '}
              <button onClick={() => setConfirming(false)}>{t('settings.obd.cancel', 'Cancel')}</button>
            </span>
          )}
        </div>
      </StandaloneCollapsibleSection>
    </div>
  );
}
