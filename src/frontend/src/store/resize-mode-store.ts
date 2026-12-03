/** Resize Mode — direct-manipulation sizing.
 *
 *  When enabled, a plain click on the board opens a popup with the handles
 *  relevant to WHAT was clicked, each editing one global RenderSettings key
 *  live (the whole board previews as settings are reactive). Pan/zoom stay
 *  live — only the click gesture is repurposed.
 *
 *  A click classifies into a "group"; each group shows a set of controls:
 *    - pin (or a pin-number / net-name label) → pin size, pin number size,
 *      net label size
 *    - component label / part body → component label size, part outline
 *    - empty board area → board transparency
 */
import { Emitter } from './emitter';
import { renderSettingsStore, DEFAULTS, type RenderSettings } from './render-settings';
import { msg, type MessageRef } from '../i18n';

/** What the click landed on → which control group to show. */
export type ResizeGroup = 'pin' | 'part' | 'netline' | 'board';

/** A single editable control (one RenderSettings key). */
export interface ResizeControlDef {
  key: keyof RenderSettings;
  /** The row's name, rendered with `t(ref)`. */
  label: MessageRef;
  unit: string;
  min: number;
  max: number;
  step: number;
  /** One-line description shown under the control, rendered with `t(ref)`. */
  hint: MessageRef;
  /** 'number' (slider, default) or 'color' (swatch picker; value is a hex int). */
  type?: 'number' | 'color';
  /** Boolean setting the slider also switches (RangeControl on/off mode):
   *  the thumb and the label toggle it, the row greys out while off. */
  onKey?: keyof RenderSettings;
}

/** Registry of every control Resize Mode can show, keyed by setting key. */
export const CONTROLS: Record<string, ResizeControlDef> = {
  // i18n: resize popup row — the drawn size of every pin and pad
  pinSizeScale:    { key: 'pinSizeScale',    label: msg('resize.ctl.pinSize', 'Pin size'),        unit: '×',  min: 0.3, max: 4,  step: 0.1, hint: msg('resize.ctl.pinSizeHint', 'Drawn radius of every pin & pad.') },
  // i18n: resize popup row — the size of the pin-number labels
  pinNumberScale:  { key: 'pinNumberScale',  label: msg('resize.ctl.pinNumbers', 'Pin numbers'),     unit: '×',  min: 0.3, max: 4,  step: 0.1, onKey: 'showPinNumbers', hint: msg('resize.ctl.pinNumbersHint', 'Click the name or thumb to show/hide; drag to size.') },
  // i18n: resize popup row — the size of the net-name labels
  netLabelScale:   { key: 'netLabelScale',   label: msg('resize.ctl.netNames', 'Net names'),       unit: '×',  min: 0.3, max: 4,  step: 0.1, onKey: 'showNetNames', hint: msg('resize.ctl.netNamesHint', 'Click the name or thumb to show/hide; drag to size.') },
  // i18n: resize popup row — the size of the diode-mode reading labels
  diodeValueScale: { key: 'diodeValueScale', label: msg('resize.ctl.diodeValues', 'Diode values'),    unit: '×',  min: 0.3, max: 4,  step: 0.1, onKey: 'showDiodeValues', hint: msg('resize.ctl.diodeValuesHint', 'Click the name or thumb to show/hide; drag to size (diode-mode boards).') },
  // i18n: resize popup row — the size of the component reference labels
  partLabelScale:  { key: 'partLabelScale',  label: msg('resize.ctl.componentNames', 'Component names'), unit: '×',  min: 0.3, max: 4,  step: 0.1, onKey: 'showPartLabels', hint: msg('resize.ctl.componentNamesHint', 'Click the name or thumb to show/hide; drag to size.') },
  // i18n: resize popup row — the stroke width of the component outlines
  partBorderWidth: { key: 'partBorderWidth', label: msg('resize.ctl.partOutline', 'Part outline'),    unit: 'px', min: 0.1, max: 10, step: 0.1, hint: msg('resize.ctl.partOutlineHint', 'Stroke thickness of part outlines.') },
  // i18n: resize popup row — opacity of the board's fill colour
  boardFillAlpha:  { key: 'boardFillAlpha',  label: msg('resize.ctl.boardOpacity', 'Board opacity'),   unit: '',   min: 0,   max: 1,  step: 0.05, hint: msg('resize.ctl.boardOpacityHint', 'Opacity of the board fill (0 = transparent).') },
  // i18n: resize popup row — the smallest on-screen size the selected part's labels are drawn at
  selectedLabelMinPx: { key: 'selectedLabelMinPx', label: msg('resize.ctl.selectedLabelFloor', 'Selected label floor'), unit: 'px', min: 0, max: 30, step: 1, hint: msg('resize.ctl.selectedLabelFloorHint', 'Min on-screen size for a selected part’s labels.') },
  // i18n: resize popup row — label size of the selected part's pins other than the selected one
  selectedLabelOtherScale: { key: 'selectedLabelOtherScale', label: msg('resize.ctl.selectedOtherPins', 'Other pins of selected part'), unit: '×', min: 0.3, max: 1, step: 0.05, hint: msg('resize.ctl.selectedOtherPinsHint', 'Fraction of the floor for the selected part’s pins that are not the selected or hovered pin.') },
  // i18n: resize popup row — LOD = level of detail: how far zoomed out the selected part's labels stay visible
  selectedLabelLodRelax: { key: 'selectedLabelLodRelax', label: msg('resize.ctl.selectedLabelLod', 'Selected label LOD'), unit: '×', min: 0.1, max: 1, step: 0.05, hint: msg('resize.ctl.selectedLabelLodHint', 'Lower = selected labels stay visible when zoomed out further.') },
  // i18n: resize popup row — width of the lines drawn between the pins of the lit net
  netLineWidth: { key: 'netLineWidth', label: msg('resize.ctl.netLineWidth', 'Net line width'),   unit: 'px', min: 0.5, max: 5, step: 0.5, hint: msg('resize.ctl.netLineWidthHint', 'Thickness of the highlighted-net connection lines.') },
  netLineAlpha: { key: 'netLineAlpha', label: msg('resize.ctl.netLineOpacity', 'Net line opacity'), unit: '',   min: 0,   max: 1, step: 0.05, hint: msg('resize.ctl.netLineOpacityHint', 'Opacity of the net connection lines.') },
  netLineColor: { key: 'netLineColor', label: msg('resize.ctl.netLineColor', 'Net line color'),   unit: '',   min: 0,   max: 0xffffff, step: 1, type: 'color', hint: msg('resize.ctl.netLineColorHint', 'Color of the primary net’s connection lines.') },
  // i18n: resize popup row — the ring drawn around the pins of the lit net
  netHighlightGrow:  { key: 'netHighlightGrow',  label: msg('resize.ctl.highlightSize', 'Highlight size'),    unit: '', min: 0, max: 20, step: 0.5, hint: msg('resize.ctl.highlightSizeHint', 'Diameter of the yellow selection highlight ring.') },
  netHighlightAlpha: { key: 'netHighlightAlpha', label: msg('resize.ctl.highlightOpacity', 'Highlight opacity'), unit: '', min: 0, max: 1,  step: 0.05, hint: msg('resize.ctl.highlightOpacityHint', 'Opacity of the yellow selection highlight.') },
};

/** Group → the ordered list of control keys it shows. */
export const GROUPS: Record<ResizeGroup, (keyof RenderSettings)[]> = {
  pin:     ['pinSizeScale', 'pinNumberScale', 'netLabelScale', 'diodeValueScale', 'netHighlightGrow', 'netHighlightAlpha', 'selectedLabelMinPx', 'selectedLabelOtherScale', 'selectedLabelLodRelax'],
  part:    ['partLabelScale', 'partBorderWidth', 'netHighlightGrow', 'netHighlightAlpha', 'selectedLabelMinPx', 'selectedLabelOtherScale', 'selectedLabelLodRelax'],
  netline: ['netLineWidth', 'netLineColor', 'netLineAlpha'],
  board:   ['boardFillAlpha'],
};

/** Popup heading per click group, rendered with `t(ref)`. */
const GROUP_TITLE: Record<ResizeGroup, MessageRef> = {
  // i18n: resize popup heading — a pin was clicked
  pin: msg('resize.group.pin', 'Pin'),
  // i18n: resize popup heading — a component was clicked
  part: msg('resize.group.component', 'Component'),
  // i18n: resize popup heading — a line of the lit net was clicked
  netline: msg('resize.group.netLine', 'Net line'),
  // i18n: resize popup heading — empty board was clicked
  board: msg('resize.group.board', 'Board'),
};

export interface ResizePopupState {
  group: ResizeGroup;
  /** Heading, rendered with `t(ref)`. */
  title: MessageRef;
  keys: (keyof RenderSettings)[];
  pageX: number;
  pageY: number;
  context: string | null;
}

export interface ResizeModeSnapshot {
  enabled: boolean;
  popup: ResizePopupState | null;
}

function clampToStep(def: ResizeControlDef, v: number): number {
  const clamped = Math.min(def.max, Math.max(def.min, v));
  const snapped = Math.round(clamped / def.step) * def.step;
  return Math.round(snapped * 1000) / 1000;
}

class ResizeModeStore extends Emitter {
  private _enabled = false;
  private _popup: ResizePopupState | null = null;
  private _snapshot: ResizeModeSnapshot = { enabled: false, popup: null };

  get enabled(): boolean {
    return this._enabled;
  }

  snapshot(): ResizeModeSnapshot {
    return this._snapshot;
  }

  private rebuild() {
    this._snapshot = { enabled: this._enabled, popup: this._popup };
    this.notify();
  }

  setEnabled(v: boolean) {
    if (this._enabled === v) return;
    this._enabled = v;
    if (!v) this._popup = null;
    this.rebuild();
  }

  toggle() {
    this.setEnabled(!this._enabled);
  }

  /** Open the popup for a classified click group at the cursor. */
  openGroup(group: ResizeGroup, pageX: number, pageY: number, context: string | null = null) {
    if (!this._enabled) return;
    this._popup = { group, title: GROUP_TITLE[group], keys: GROUPS[group], pageX, pageY, context };
    this.rebuild();
  }

  close() {
    if (!this._popup) return;
    this._popup = null;
    this.rebuild();
  }

  /** Live value of a control's governed setting (global). */
  valueOf(key: keyof RenderSettings): number {
    return renderSettingsStore.globalSnapshot()[key] as number;
  }

  /** Set an absolute value for one control (writes global settings → board
   *  re-renders). */
  commit(key: keyof RenderSettings, rawValue: number) {
    const def = CONTROLS[key as string];
    if (!def) return;
    // Colors are raw hex ints (no step snapping); numbers clamp to their grid.
    const value = def.type === 'color'
      ? Math.max(0, Math.min(0xffffff, Math.round(rawValue)))
      : clampToStep(def, rawValue);
    const current = renderSettingsStore.globalSnapshot();
    if ((current[key] as number) !== value) {
      renderSettingsStore.applyGlobal({ ...current, [key]: value });
      this.rebuild();   // reflect the new live value in the popup readout
    }
  }

  /** Live on/off state of a control's `onKey` (true when it has none). */
  boolOf(key: keyof RenderSettings): boolean {
    const def = CONTROLS[key as string];
    if (!def?.onKey) return true;
    return renderSettingsStore.globalSnapshot()[def.onKey] as boolean;
  }

  /** Switch a control's `onKey` (RangeControl toggle / label click). */
  commitBool(key: keyof RenderSettings, on: boolean) {
    const def = CONTROLS[key as string];
    if (!def?.onKey) return;
    const current = renderSettingsStore.globalSnapshot();
    if ((current[def.onKey] as boolean) !== on) {
      renderSettingsStore.applyGlobal({ ...current, [def.onKey]: on });
      this.rebuild();
    }
  }

  /** Nudge one control by ±1 step (buttons / wheel). */
  nudge(key: keyof RenderSettings, direction: 1 | -1) {
    const def = CONTROLS[key as string];
    if (!def) return;
    this.commit(key, this.valueOf(key) + direction * def.step);
  }

  /** Reset one control to its compile-time default (double-click). */
  reset(key: keyof RenderSettings) {
    this.commit(key, DEFAULTS[key] as number);
  }

  /** True when a control no longer holds its compile-time default.
   *
   *  These edits write GLOBAL settings that persist across sessions and every
   *  board, so the popup marks the ones that are carrying a change: a dragged
   *  handle is otherwise invisible afterwards, and a stray drag reads as a
   *  rendering bug rather than a setting. */
  isModified(key: keyof RenderSettings): boolean {
    return this.valueOf(key) !== (DEFAULTS[key] as number);
  }

  /** Reset every control in the group back to defaults — the undo for a drag
   *  the user didn't mean. Silent no-op for keys already at their default. */
  resetKeys(keys: (keyof RenderSettings)[]) {
    for (const k of keys) this.reset(k);
  }
}

export const resizeModeStore = new ResizeModeStore();

// Singleton shared between BoardRenderer (captured at module load) and the
// React UI. Hot-swapping desyncs those references, so force a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot!.invalidate());
}

// Expose for integration tests (Playwright) — DEV builds only
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as { __resizeModeStore?: typeof resizeModeStore }).__resizeModeStore = resizeModeStore;
}
