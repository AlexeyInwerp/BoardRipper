import { msg, type MessageRef } from '../i18n';

/**
 * Keyboard shortcuts registry — defines all shortcuts, platform detection, and label formatting.
 */

export const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? navigator.userAgent);

/** Modifier key that acts as the "command" key on each platform */
export const MOD = isMac ? 'Meta' : 'Control';
const MOD_LABEL = isMac ? '\u2318' : 'Ctrl';
const ALT_LABEL = isMac ? '\u2325' : 'Alt';
const SHIFT_LABEL = isMac ? '\u21E7' : 'Shift';

export interface Shortcut {
  id: string;
  /** Human label shown in settings — a message ref, resolved with t(label) where shown */
  label: MessageRef;
  /** Category for grouping */
  category: 'file' | 'view' | 'navigation' | 'pdf' | 'wsad' | 'edit';
  /** Key code (e.event.key) — case-insensitive match */
  key: string;
  /** Alternative key (for Mac PageUp/Down → Cmd+Up/Down) */
  altKey?: string;
  /** Required modifier flags */
  mod?: boolean;   // Cmd on Mac, Ctrl on Win/Linux
  alt?: boolean;   // Option on Mac, Alt on Win/Linux
  shift?: boolean;
  /** For alt binding: use mod instead of nothing */
  altMod?: boolean;
  /** Short description for tooltip */
  description: MessageRef;
  /** When set, match KeyboardEvent.code instead of e.key. Accepts a single
   *  code (e.g. 'Backquote') or an array of codes (e.g.
   *  ['Backquote', 'IntlBackslash']) — the latter is useful for keys whose
   *  physical position varies across layouts (German Mac reports the
   *  ^/° key as IntlBackslash, US reports Backquote, etc.). */
  code?: string | string[];
  /** Explicit label override for formatShortcut(). Used when matching by
   *  `code` but wanting a friendly printed character (e.g. show '~' for
   *  Backquote). When set, overrides the formatKeyName() result. */
  displayLabel?: string;
  /** When true, the matcher accepts the event regardless of whether shift is
   *  held. Use sparingly — only for shortcuts where the physical key carries
   *  the meaning and the shift state is incidental (e.g. `~` on US is
   *  Shift+Backquote, `°` on DE is also Shift+Backquote — both should
   *  toggle the library). */
  ignoreShift?: boolean;
  /** Accept the event whether or not Alt/Option is held. For bindings on a
   *  character that some layouts can only type *with* Option — `[` and `]`
   *  are ⌥5 / ⌥6 on a German Mac — so ⌘⌥5 there is the same Back as ⌘[ on a
   *  US layout, exactly as Preview accepts it. */
  ignoreAlt?: boolean;
  /** Render this entry in cheat sheets but DON'T run it through the matcher —
   *  for behaviours handled by ad-hoc code paths (Tab jump, arrow match-nav)
   *  that previously appeared in no shortcut list at all. */
  displayOnly?: boolean;
  /** Matcher still runs this binding, but hide it from cheat sheets — used to
   *  collapse duplicate rows (e.g. ⌘P opens the same picker as ⌘O). */
  hideInList?: boolean;
}

export const shortcuts: Shortcut[] = [
  // --- File ---
  {
    id: 'openBoard',
    label: msg('shortcut.openBoard.label', 'Open File'),
    category: 'file',
    key: 'o',
    mod: true,
    description: msg('shortcut.openBoard.description', 'Open a board or PDF (⌘O and ⌘P both open the same picker)'),
  },
  {
    id: 'openPdf',
    label: msg('shortcut.openPdf.label', 'Open PDF'),
    category: 'file',
    key: 'p',
    mod: true,
    hideInList: true, // same picker as Open File — one row in the cheat sheet
    description: msg('shortcut.openPdf.description', 'Open a PDF schematic'),
  },
  {
    id: 'focusSearch',
    label: msg('shortcut.focusSearch.label', 'Find'),
    category: 'file',
    key: 'f',
    mod: true,
    description: msg('shortcut.focusSearch.description', 'Board: open the board search with the selected part or net. PDF: focus the find field (a clicked word becomes the query). Repeat Cmd/Ctrl+F = next, Shift+Cmd/Ctrl+F = previous. Enter = next, Shift+Enter = previous. Up/Down = next/previous.'),
  },
  {
    id: 'copySelection',
    label: msg('shortcut.copySelection.label', 'Copy Selection'),
    category: 'file',
    key: 'c',
    mod: true,
    description: msg('shortcut.copySelection.description', 'Copy the selected component, pin, or net name to the clipboard (board panel). Highlighted text still copies normally.'),
  },

  // --- View ---
  {
    id: 'flipBoard',
    label: msg('shortcut.flipBoard.label', 'Flip Board'),
    category: 'view',
    key: ' ',         // Space
    description: msg('shortcut.flipBoard.description', 'Tap: flip between top and bottom. Hold: peek at the other side (returns on release).'),
  },
  {
    id: 'rotateCW',
    label: msg('shortcut.rotateCW.label', 'Rotate CW'),
    category: 'view',
    key: 'ArrowRight',
    mod: true,
    description: msg('shortcut.rotateCW.description', 'Rotate 90° clockwise (board or PDF page)'),
  },
  {
    id: 'rotateCCW',
    label: msg('shortcut.rotateCCW.label', 'Rotate CCW'),
    category: 'view',
    key: 'ArrowLeft',
    mod: true,
    description: msg('shortcut.rotateCCW.description', 'Rotate 90° counter-clockwise (board or PDF page)'),
  },
  {
    id: 'mirrorBoard',
    label: msg('shortcut.mirrorBoard.label', 'Mirror'),
    category: 'view',
    key: 'ArrowUp',
    mod: true,
    description: msg('shortcut.mirrorBoard.description', 'Mirror horizontally (board or PDF page)'),
  },
  {
    id: 'panLeft',
    label: msg('shortcut.panLeft.label', 'Pan Left'),
    category: 'view',
    key: 'ArrowLeft',
    alt: true,
    description: msg('shortcut.panLeft.description', 'Move the view left'),
  },
  {
    id: 'panRight',
    label: msg('shortcut.panRight.label', 'Pan Right'),
    category: 'view',
    key: 'ArrowRight',
    alt: true,
    description: msg('shortcut.panRight.description', 'Move the view right'),
  },
  {
    id: 'panUp',
    label: msg('shortcut.panUp.label', 'Pan Up'),
    category: 'view',
    key: 'ArrowUp',
    alt: true,
    description: msg('shortcut.panUp.description', 'Move the view up'),
  },
  {
    id: 'panDown',
    label: msg('shortcut.panDown.label', 'Pan Down'),
    category: 'view',
    key: 'ArrowDown',
    alt: true,
    description: msg('shortcut.panDown.description', 'Move the view down'),
  },

  // --- Navigation ---
  {
    id: 'historyBack',
    label: msg('shortcut.historyBack.label', 'Back'),
    category: 'navigation',
    key: '[',
    mod: true,
    ignoreAlt: true,
    description: msg('shortcut.historyBack.description', 'Go back through the places you visited — parts, PDF lookups, searches (Preview’s Go ▸ Back)'),
  },
  {
    id: 'historyForward',
    label: msg('shortcut.historyForward.label', 'Forward'),
    category: 'navigation',
    key: ']',
    mod: true,
    ignoreAlt: true,
    description: msg('shortcut.historyForward.description', 'Go forward again through the navigation history'),
  },
  {
    id: 'mapStep',
    label: msg('shortcut.mapStep.label', 'Map back / forward'),
    category: 'navigation',
    key: 'ArrowLeft',
    displayLabel: '← →',
    displayOnly: true,
    description: msg('shortcut.mapStep.description', 'On a board with the minimap on: step back / forward through the history, or through the loaded worklist when the map is set to Worklist.'),
  },
  {
    id: 'searchStep',
    label: msg('shortcut.searchStep.label', 'Next / previous result'),
    category: 'navigation',
    key: 'n',
    ignoreShift: true,
    displayLabel: `N / ${SHIFT_LABEL}${isMac ? '' : '+'}N`,
    description: msg('shortcut.searchStep.description', 'Board: on a lit net, visit each part on it (small parts first); otherwise step through the parts the search found. PDF: next / previous match.'),
  },
  {
    id: 'pageDown',
    label: msg('shortcut.pageDown.label', 'PDF Next Page'),
    category: 'navigation',
    key: 'PageDown',
    description: msg('shortcut.pageDown.description', 'Go to the next PDF page'),
  },
  {
    id: 'pageUp',
    label: msg('shortcut.pageUp.label', 'PDF Previous Page'),
    category: 'navigation',
    key: 'PageUp',
    description: msg('shortcut.pageUp.description', 'Go to the previous PDF page'),
  },
  {
    id: 'pageFirst',
    label: msg('shortcut.pageFirst.label', 'PDF First Page'),
    category: 'navigation',
    key: 'Home',
    description: msg('shortcut.pageFirst.description', 'Jump to the first PDF page'),
  },
  {
    id: 'pageLast',
    label: msg('shortcut.pageLast.label', 'PDF Last Page'),
    category: 'navigation',
    key: 'End',
    description: msg('shortcut.pageLast.description', 'Jump to the last PDF page'),
  },
  // Display-only — these behaviours are handled by ad-hoc code paths in
  // useKeyboardShortcuts (Tab jump, arrow match-nav) and previously appeared
  // in no cheat sheet. Listed here so both the home screen and Settings
  // surface them; the matcher skips displayOnly entries.
  {
    id: 'tabJump',
    label: msg('shortcut.tabJump.label', 'Jump board ↔ PDF'),
    category: 'navigation',
    key: 'Tab',
    displayOnly: true,
    description: msg('shortcut.tabJump.description', 'Switch focus between the active board panel and its linked PDF (and back).'),
  },
  {
    id: 'matchNav',
    label: msg('shortcut.matchNav.label', 'Next / previous match'),
    category: 'navigation',
    key: 'ArrowDown',
    displayLabel: '↑ ↓',
    displayOnly: true,
    description: msg('shortcut.matchNav.description', 'With PDF search results, Up/Down step through matches; with none, they page the PDF.'),
  },

  // --- PDF Viewer ---
  {
    id: 'pdfFitWidth',
    label: msg('shortcut.pdfFitWidth.label', 'Fit to Width'),
    category: 'pdf',
    key: ' ',         // Space
    description: msg('shortcut.pdfFitWidth.description', 'Reset zoom to fit page width (when PDF panel is active)'),
  },
  {
    id: 'pdfNextPage',
    label: msg('shortcut.pdfNextPage.label', 'Next Page'),
    category: 'pdf',
    key: 'ArrowDown',
    description: msg('shortcut.pdfNextPage.description', 'Go to next PDF page (when PDF panel is active)'),
  },
  {
    id: 'pdfPrevPage',
    label: msg('shortcut.pdfPrevPage.label', 'Previous Page'),
    category: 'pdf',
    key: 'ArrowUp',
    description: msg('shortcut.pdfPrevPage.description', 'Go to previous PDF page (when PDF panel is active)'),
  },

  // --- WSAD Navigation ---
  // The six positional WSAD/QE shortcuts match by `code` (physical key) so
  // they keep working on AZERTY/QWERTZ layouts where the labelled key shifts
  // (e.g. AZERTY has Z/Q/S/D where QWERTY has W/A/S/D). `key` is retained only
  // for the printed label in Settings (formatKeyName reads it). matchesBinding
  // prefers `code` whenever it is set.
  {
    id: 'panBoardLeft',
    label: msg('shortcut.panBoardLeft.label', 'Pan Left'),
    category: 'wsad',
    key: 'a',
    code: 'KeyA',
    description: msg('shortcut.panBoardLeft.description', 'Move the view left (board or PDF)'),
  },
  {
    id: 'panBoardRight',
    label: msg('shortcut.panBoardRight.label', 'Pan Right'),
    category: 'wsad',
    key: 'd',
    code: 'KeyD',
    description: msg('shortcut.panBoardRight.description', 'Move the view right (board or PDF)'),
  },
  {
    id: 'panBoardUp',
    label: msg('shortcut.panBoardUp.label', 'Pan Up'),
    category: 'wsad',
    key: 'w',
    code: 'KeyW',
    description: msg('shortcut.panBoardUp.description', 'Move the view up (board or PDF)'),
  },
  {
    id: 'panBoardDown',
    label: msg('shortcut.panBoardDown.label', 'Pan Down'),
    category: 'wsad',
    key: 's',
    code: 'KeyS',
    description: msg('shortcut.panBoardDown.description', 'Move the view down (board or PDF)'),
  },
  {
    id: 'rotateBoardCCW',
    label: msg('shortcut.rotateBoardCCW.label', 'Rotate CCW'),
    category: 'wsad',
    key: 'q',
    code: 'KeyQ',
    description: msg('shortcut.rotateBoardCCW.description', 'Rotate 90° counter-clockwise (board or PDF page)'),
  },
  {
    id: 'rotateBoardCW',
    label: msg('shortcut.rotateBoardCW.label', 'Rotate CW'),
    category: 'wsad',
    key: 'e',
    code: 'KeyE',
    description: msg('shortcut.rotateBoardCW.description', 'Rotate 90° clockwise (board or PDF page)'),
  },
  {
    id: 'zoomBoardIn',
    label: msg('shortcut.zoomBoardIn.label', 'Zoom In'),
    category: 'wsad',
    key: 'w',
    code: 'KeyW',
    shift: true,
    description: msg('shortcut.zoomBoardIn.description', 'Zoom in at the canvas center (board or PDF)'),
  },
  {
    id: 'zoomBoardOut',
    label: msg('shortcut.zoomBoardOut.label', 'Zoom Out'),
    category: 'wsad',
    key: 's',
    code: 'KeyS',
    shift: true,
    description: msg('shortcut.zoomBoardOut.description', 'Zoom out at the canvas center (board or PDF)'),
  },

  // --- File (extended) ---
  {
    id: 'toggleLibrary',
    label: msg('shortcut.toggleLibrary.label', 'Toggle Library'),
    category: 'file',
    key: '',
    code: ['Backquote', 'IntlBackslash'],
    displayLabel: '~',
    description: msg('shortcut.toggleLibrary.description', 'Open or close the Library sidebar (key left of `1`, layout-independent — works as `~` on US, `°` on DE, etc.)'),
    ignoreShift: true,
  },
  // --- Board editor (components/BoardEditLayer.tsx handles the keys) ---
  {
    id: 'editSave',
    label: msg('shortcut.editSave.label', 'Save the edited copy'),
    category: 'edit',
    key: 's',
    mod: true,
    displayOnly: true,
    description: msg('shortcut.editSave.description', 'Edit panel open: save to the library, or to a file of your own where the library has no Incoming folder. The file you opened is never changed.'),
  },
  {
    id: 'editTurn',
    label: msg('shortcut.editTurn.label', 'Turn left'),
    category: 'edit',
    key: 'R',
    displayOnly: true,
    description: msg('shortcut.editTurn.description', 'Edit panel open: turn the selected part counter-clockwise by the step set in the panel; Shift+R turns it clockwise. While placing, it turns the part on the pointer.'),
  },
  {
    id: 'editMove',
    label: msg('shortcut.editMove.label', 'Move'),
    category: 'edit',
    key: 'M',
    displayOnly: true,
    description: msg('shortcut.editMove.description', 'Edit panel open: pick the selected part up; click to put it down, Esc to leave it.'),
  },
  {
    id: 'editFlip',
    label: msg('shortcut.editFlip.label', 'Flip'),
    category: 'edit',
    key: 'F',
    displayOnly: true,
    description: msg('shortcut.editFlip.description', 'Edit panel open: turn the selected part over to the other side of the board.'),
  },
  {
    id: 'editPlace',
    label: msg('shortcut.editPlace.label', 'Place a part'),
    category: 'edit',
    key: 'P',
    displayOnly: true,
    description: msg('shortcut.editPlace.description', 'Edit panel open: the last kind of part you added is on the pointer, click to place, Esc to stop. Shift+P or a right-click on the board opens the list.'),
  },
  {
    id: 'editDuplicate',
    label: msg('shortcut.editDuplicate.label', 'Duplicate'),
    category: 'edit',
    key: 'd',
    mod: true,
    displayOnly: true,
    description: msg('shortcut.editDuplicate.description', 'Edit panel open: copy the selected part, nets and value included, and place the copy.'),
  },
  {
    id: 'editDelete',
    label: msg('shortcut.editDelete.label', 'Delete'),
    category: 'edit',
    key: 'Delete',
    displayOnly: true,
    description: msg('shortcut.editDelete.description', 'Edit panel open: delete the selected part. The message offers Undo.'),
  },
];

/** Display labels for each shortcut category — the single source of truth for
 *  every cheat sheet (home backdrop, `?` overlay, Settings ▸ Keyboard). */
export const CATEGORY_LABELS: Record<Shortcut['category'], MessageRef> = {
  file: msg('shortcut.category.file', 'File'),
  view: msg('shortcut.category.view', 'Board'),
  wsad: /* i18n: the W A S D keys used like arrow keys */ msg('shortcut.category.wsad', 'WSAD Navigation'),
  navigation: msg('shortcut.category.navigation', 'Navigation'),
  edit: msg('shortcut.category.edit', 'Board editor (when its panel is open)'),
  pdf: msg('shortcut.category.pdf', 'PDF (when panel is active)'),
};

/** Order categories are rendered in across all cheat sheets. */
export const CATEGORY_ORDER: Shortcut['category'][] = ['file', 'view', 'wsad', 'navigation', 'edit', 'pdf'];

/** Find a shortcut by id */
export function getShortcut(id: string): Shortcut | undefined {
  return shortcuts.find(s => s.id === id);
}

/** Format a shortcut as a human-readable string for tooltips */
export function formatShortcut(id: string): string {
  const s = getShortcut(id);
  if (!s) return '';
  return formatShortcutDef(s);
}

function formatShortcutDef(s: Shortcut): string {
  const parts: string[] = [];
  if (s.mod) parts.push(MOD_LABEL);
  if (s.alt) parts.push(ALT_LABEL);
  if (s.shift) parts.push(SHIFT_LABEL);
  parts.push(s.displayLabel ?? formatKeyName(s.key));

  const primary = parts.join(isMac ? '' : '+');

  // If there's an alt binding (Mac only: Cmd+Arrow for PageUp/Down)
  if (s.altKey && isMac) {
    const altParts: string[] = [];
    if (s.altMod) altParts.push(MOD_LABEL);
    altParts.push(formatKeyName(s.altKey));
    return `${primary} / ${altParts.join('')}`;
  }

  return primary;
}

function formatKeyName(key: string): string {
  switch (key) {
    case ' ': return 'Space';
    case 'ArrowLeft': return isMac ? '\u2190' : 'Left';
    case 'ArrowRight': return isMac ? '\u2192' : 'Right';
    case 'ArrowUp': return isMac ? '\u2191' : 'Up';
    case 'ArrowDown': return isMac ? '\u2193' : 'Down';
    case 'PageUp': return isMac ? 'PgUp' : 'PgUp';
    case 'PageDown': return isMac ? 'PgDn' : 'PgDn';
    case 'Home': return 'Home';
    case 'End': return 'End';
    case 'Delete': return isMac ? '\u232B' : 'Del';
    case 'Backquote': return '~';
    default: return key.toUpperCase();
  }
}

/** Check if a keyboard event matches a shortcut */
export function matchesShortcut(e: KeyboardEvent, s: Shortcut): boolean {
  const modKey = isMac ? e.metaKey : e.ctrlKey;

  // Check primary binding
  if (matchesBinding(e, s.key, s.code, s.mod ? modKey : undefined, s.alt ? e.altKey : undefined, s.shift ? e.shiftKey : undefined, s.mod, s.alt, s.shift, s.ignoreShift, s.ignoreAlt)) {
    return true;
  }

  // Check alt binding (e.g. Cmd+Down for PageDown on Mac)
  if (s.altKey) {
    // Alt bindings reject shift (ignoreShift=false → shift events rejected by the symmetric guard).
    if (matchesBinding(e, s.altKey, undefined, s.altMod ? modKey : undefined, false, undefined, s.altMod, false, false, false)) {
      return true;
    }
  }

  return false;
}

function matchesBinding(
  e: KeyboardEvent,
  key: string,
  code: string | string[] | undefined,
  _modPressed: boolean | undefined,
  _altPressed: boolean | undefined,
  _shiftPressed: boolean | undefined,
  requireMod?: boolean,
  requireAlt?: boolean,
  requireShift?: boolean,
  ignoreShift?: boolean,
  ignoreAlt?: boolean,
): boolean {
  // Key match: when `code` is set, match KeyboardEvent.code (layout-independent)
  // and ignore `key` entirely. Otherwise match e.key case-insensitively.
  if (code !== undefined) {
    const codes = Array.isArray(code) ? code : [code];
    if (!codes.includes(e.code)) return false;
  } else {
    if (e.key.toLowerCase() !== key.toLowerCase() && e.key !== key) return false;
  }

  const modKey = isMac ? e.metaKey : e.ctrlKey;

  // Modifier checks
  if (requireMod && !modKey) return false;
  if (!requireMod && modKey) return false;
  if (requireAlt && !e.altKey) return false;
  if (!requireAlt && e.altKey && !ignoreAlt) return false;
  if (requireShift && !e.shiftKey) return false;
  if (!requireShift && e.shiftKey && !ignoreShift) return false;

  return true;
}
