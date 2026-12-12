// src/frontend/src/store/overlay-layout.ts
/**
 * BoardViewer overlay slot model — single source of truth for the slot
 * registry, its labels, the default order, the pure edit operations, and
 * persistence reconciliation.
 *
 * The overlay (the floating row of buttons on the board canvas — "the
 * ribbon") is rendered by walking `OverlaySlot[]` and looking each id up in
 * slot-renderers.tsx. It is editable in two places that share this module:
 * right-click on the ribbon (show/hide, position, fold, reset) and
 * Settings ▸ Board ▸ Board overlay (order, visibility, separators).
 *
 * Adding a new slot:
 *   1. add the id to NamedSlotId and NAMED_SLOT_IDS
 *   2. add its label to SLOT_LABELS
 *   3. add it to DEFAULT_OVERLAY_LAYOUT where it belongs
 *   4. add a renderer entry in slot-renderers.tsx
 * `reconcileOverlayLayout` places it into existing users' saved layouts at
 * the position the default gives it (after its nearest default neighbour
 * that the user still has), not at the end.
 */

import { msg, type MessageRef } from '../i18n';

/** The fixed-name slots (one button each). Separator slots use the
 *  open-ended `sep${number}` ids — see `isSeparatorId` below. */
export type NamedSlotId =
  | 'sideSwitch' | 'butterfly' | 'rotateCCW' | 'rotateCW' | 'transformMenu' | 'history'
  | 'pdfFollow' | 'scrollMode' | 'fitBoard' | 'minimap' | 'slides'
  | 'hoverInfo' | 'netDim' | 'netLines' | 'ghosts' | 'diodeValues' | 'traces' | 'traceSolo'
  | 'partsDropdown' | 'netsDropdown' | 'sideFlipAxis' | 'legendHelp' | 'view3d';

export type SeparatorSlotId = `sep${number}`;
export type OverlaySlotId = NamedSlotId | SeparatorSlotId;

export interface OverlaySlot { id: OverlaySlotId; visible: boolean }

const NAMED_SLOT_IDS: ReadonlySet<NamedSlotId> = new Set([
  'sideSwitch', 'butterfly', 'rotateCCW', 'rotateCW', 'transformMenu', 'history',
  'pdfFollow', 'scrollMode', 'fitBoard', 'minimap', 'slides',
  'hoverInfo', 'netDim', 'netLines', 'ghosts', 'diodeValues', 'traces', 'traceSolo',
  'partsDropdown', 'netsDropdown', 'sideFlipAxis', 'legendHelp', 'view3d',
]);

/** Human names, used by the ribbon's right-click menu and the Settings
 *  editor. Short, noun-first, no trailing state ("Hover info", not
 *  "Hover info: ON" — the button's own title carries the state). */
export const SLOT_LABELS: Readonly<Record<NamedSlotId, MessageRef>> = {
  // i18n: ribbon button name — the Top/Bottom switch (which side of the board is shown)
  sideSwitch:    msg('ribbon.slot.sideSwitch', 'Side'),
  // i18n: ribbon button name — Butterfly view: both board sides laid flat side by side
  butterfly:     msg('ribbon.slot.butterfly', 'Butterfly'),
  rotateCCW:     msg('ribbon.slot.rotateCCW', 'Rotate left'),
  rotateCW:      msg('ribbon.slot.rotateCW', 'Rotate right'),
  // i18n: ribbon menu with the remaining board transforms (180°, mirror)
  transformMenu: msg('ribbon.slot.transformMenu', 'More transforms'),
  // i18n: ribbon button name — back/forward through the navigation history
  history:       msg('ribbon.slot.history', 'History'),
  view3d:        msg('ribbon.slot.view3d', '3D view'),
  // i18n: ribbon button name — show/hide the copper traces
  traces:        msg('ribbon.slot.traces', 'Traces'),
  // i18n: ribbon button name — hide all copper except the selected net's route (its traces, vias and pours)
  traceSolo:     msg('ribbon.slot.traceSolo', 'Route only'),
  // i18n: ribbon button name — the linked PDF follows the board selection
  pdfFollow:     msg('ribbon.slot.pdfFollow', 'Follow PDF'),
  // i18n: ribbon button name — what the mouse wheel does (pan or zoom)
  scrollMode:    msg('ribbon.slot.scrollMode', 'Scroll mode'),
  // i18n: ribbon button name — zoom so the whole board fits the view
  fitBoard:      msg('ribbon.slot.fitBoard', 'Fit board'),
  minimap:       msg('ribbon.slot.minimap', 'Minimap'),
  // i18n: ribbon button name — mark up the view and save it as a PNG
  slides:        msg('ribbon.slot.slides', 'Slide mode'),
  // i18n: ribbon button name — the tooltip shown while hovering a pin
  hoverInfo:     msg('ribbon.slot.hoverInfo', 'Hover info'),
  // i18n: ribbon button name — dims everything but the lit net
  netDim:        msg('ribbon.slot.netDim', 'Spotlight'),
  // i18n: ribbon button name — lines drawn between the pins of the lit net
  netLines:      msg('ribbon.slot.netLines', 'Net lines'),
  // i18n: ribbon button name — faint outlines of the parts on the hidden side
  ghosts:        msg('ribbon.slot.ghosts', 'Ghost parts'),
  // i18n: ribbon button name — diode-mode readings shown on the pins
  diodeValues:   msg('ribbon.slot.diodeValues', 'Diode values'),
  // i18n: ribbon search field for a component by reference
  partsDropdown: msg('ribbon.slot.partsDropdown', 'Find part'),
  // i18n: ribbon search field for a net by name
  netsDropdown:  msg('ribbon.slot.netsDropdown', 'Find net'),
  // i18n: ribbon toggle — which screen axis the board turns over on when flipping sides
  sideFlipAxis:  msg('ribbon.slot.sideFlipAxis', 'Flip axis'),
  // i18n: ribbon button name — the colour legend card
  legendHelp:    msg('ribbon.slot.legendHelp', 'Legend'),
};

// i18n: a gap between button groups on the ribbon, as listed in the ribbon editor
const SEPARATOR_LABEL = msg('ribbon.slot.separator', 'Separator');

/** The slot's name as a message reference — render it with `t(slotLabel(id))`. */
export function slotLabel(id: OverlaySlotId): MessageRef {
  return isSeparatorId(id) ? SEPARATOR_LABEL : SLOT_LABELS[id];
}

/** True for `sep1`, `sep2`, … — any `sep` followed by a positive integer. */
export function isSeparatorId(id: string): id is SeparatorSlotId {
  return /^sep\d+$/.test(id);
}

/** Recognises both named slots and any separator id. */
export function isKnownSlotId(id: string): id is OverlaySlotId {
  return NAMED_SLOT_IDS.has(id as NamedSlotId) || isSeparatorId(id);
}

/** Pick the next free `sep${N}` id given the slots currently in `layout`.
 *  Used by Settings to add a new separator without colliding. */
export function nextSeparatorId(layout: ReadonlyArray<OverlaySlot>): SeparatorSlotId {
  let max = 0;
  for (const s of layout) {
    const m = /^sep(\d+)$/.exec(s.id);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  return `sep${max + 1}`;
}

/**
 * Default order. The two `sep` slots carry the visual gap between the
 * button groups; without them the overlay collapses to one uninterrupted row.
 */
export const DEFAULT_OVERLAY_LAYOUT: ReadonlyArray<Readonly<OverlaySlot>> = [
  // Board transforms (moved down from the app toolbar in v0.39): the
  // controls a repair session touches most lead the row. `sep0` is a
  // default-only id — nextSeparatorId() starts at sep1, so no saved layout
  // can already own it.
  { id: 'sideSwitch',    visible: true },
  // Which screen axis the board turns over on: the one-click ⇅/⇄ the old
  // toolbar had between Top and Bottom. It is drawn INSIDE the Side switch,
  // between its two halves, so its own position in the row means nothing;
  // the slot exists so the ribbon menu and Settings can switch it off. The
  // ⋯ menu carries the same choice. (Was `flipAxis`, hidden, for one
  // pre-flight build; renamed so layouts saved then pick up the new default.)
  { id: 'sideFlipAxis',  visible: true },
  { id: 'butterfly',     visible: true },
  { id: 'rotateCCW',     visible: true },
  { id: 'rotateCW',      visible: true },
  { id: 'transformMenu', visible: true },
  // Back / Forward through the navigation history (2026-09-29). Placed after
  // the transforms so reconcileOverlayLayout lands it there for existing users.
  { id: 'history',       visible: true },
  // 3D view of this tab (2026-11-14): a view mode, so it sits with the
  // transforms rather than with the view aids.
  { id: 'view3d',        visible: true },
  { id: 'sep0',          visible: true },
  { id: 'pdfFollow',     visible: true },
  { id: 'scrollMode',    visible: true },
  { id: 'fitBoard',      visible: true },
  { id: 'minimap',       visible: true },
  { id: 'slides',        visible: true },
  { id: 'sep1',          visible: true },
  { id: 'hoverInfo',     visible: true },
  { id: 'netDim',        visible: true },
  { id: 'netLines',      visible: true },
  { id: 'ghosts',        visible: true },
  { id: 'diodeValues',   visible: true },
  { id: 'traces',        visible: true },
  // Route view (2026-12-12): only the lit net's copper, every format with traces.
  { id: 'traceSolo',     visible: true },
  // "?" — the legend card (components/BoardLegend.tsx), with the other
  // view aids: it explains what they draw. Not at the end of the row, where a
  // narrow panel puts it under the board-sidebar toggle. (Was `legend`,
  // hidden, for one pre-flight build; renamed so layouts saved then show it.)
  { id: 'legendHelp',    visible: true },
  { id: 'sep2',          visible: true },
  { id: 'partsDropdown', visible: true },
  { id: 'netsDropdown',  visible: true },
];

// ---- pure edit operations (used by the store; never mutate their input) ----

export function setSlotVisible(layout: ReadonlyArray<OverlaySlot>, id: OverlaySlotId, visible: boolean): OverlaySlot[] {
  return layout.map(s => (s.id === id ? { id: s.id, visible } : { ...s }));
}

/** Swap the slot with its neighbour. `delta` −1 moves it up/left, +1 down/right. */
export function moveSlot(layout: ReadonlyArray<OverlaySlot>, id: OverlaySlotId, delta: -1 | 1): OverlaySlot[] {
  const out = layout.map(s => ({ ...s }));
  const i = out.findIndex(s => s.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Move `id` so it sits directly before `beforeId` (or at the end when
 *  `beforeId` is null). Visibility travels with the slot. */
export function moveSlotBefore(layout: ReadonlyArray<OverlaySlot>, id: OverlaySlotId, beforeId: OverlaySlotId | null): OverlaySlot[] {
  const moved = layout.find(s => s.id === id);
  if (!moved || id === beforeId) return layout.map(s => ({ ...s }));
  const without = layout.filter(s => s.id !== id).map(s => ({ ...s }));
  if (beforeId === null) return [...without, { ...moved }];
  const k = without.findIndex(s => s.id === beforeId);
  if (k < 0) return [...without, { ...moved }];
  without.splice(k, 0, { ...moved });
  return without;
}

/** Remove a slot outright. Only separators are removable from the UI —
 *  named slots are hidden instead, so they can come back. */
export function removeSlot(layout: ReadonlyArray<OverlaySlot>, id: OverlaySlotId): OverlaySlot[] {
  return layout.filter(s => s.id !== id).map(s => ({ ...s }));
}

/**
 * Reconcile a saved OverlaySlot[] with the current known slot set.
 *
 *  • Keeps saved order and visibility
 *  • Drops slot ids we no longer recognise (forward-compat after a rename)
 *  • Inserts any DEFAULT_OVERLAY_LAYOUT entry the user hasn't seen at the
 *    position the default gives it: directly after the *last-placed* of the
 *    default slots that precede it in DEFAULT_OVERLAY_LAYOUT and that the
 *    user still has, or at the front if none of them exist. "Last-placed"
 *    (max index in the user's order), not "nearest in the default", so a
 *    new slot never lands inside a run the user arranged — it joins after
 *    it. Appending at the end (the old rule) put every new control after
 *    the Parts/Nets filters, wrong for anything meant to lead the row.
 *
 * Always returns a fresh array — never mutates the input.
 */
export function reconcileOverlayLayout(saved: unknown): OverlaySlot[] {
  const out: OverlaySlot[] = [];
  const seen = new Set<OverlaySlotId>();

  if (Array.isArray(saved)) {
    for (const raw of saved) {
      if (!raw || typeof raw !== 'object') continue;
      const id = (raw as { id?: unknown }).id;
      const visible = (raw as { visible?: unknown }).visible;
      if (typeof id !== 'string') continue;
      if (!isKnownSlotId(id)) continue;
      if (seen.has(id)) continue;
      out.push({ id, visible: visible !== false });
      seen.add(id);
    }
  }

  for (let d = 0; d < DEFAULT_OVERLAY_LAYOUT.length; d++) {
    const def = DEFAULT_OVERLAY_LAYOUT[d];
    if (seen.has(def.id)) continue;
    let insertAt = 0;
    for (let k = 0; k < d; k++) {
      const idx = out.findIndex(s => s.id === DEFAULT_OVERLAY_LAYOUT[k].id);
      if (idx >= 0 && idx + 1 > insertAt) insertAt = idx + 1;
    }
    out.splice(insertAt, 0, { id: def.id, visible: def.visible });
    seen.add(def.id);
  }

  return out;
}
