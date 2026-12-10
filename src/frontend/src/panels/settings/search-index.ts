/**
 * Static search index for the Settings panel.
 *
 * Each entry represents either a single control (`field` set — the Slider/
 * Toggle prop) or a section/subsection block (`field` undefined — used so
 * searches like "navigation" or "library" surface the whole block).
 *
 * The text is not a copy of the panel's: each entry carries the `MessageRef`
 * the panel renders (`settings.<section>.<field>.label` / `.hint`, section
 * titles `settings.<section>.title`), so there is one English per key and
 * the search matches the current language *and* the English (plus the
 * keyword lists, which stay English) — a German user finds "Strichbreite"
 * and "Stroke" alike. The extractor refuses a key with two English texts,
 * which is what keeps panel and index in step.
 *
 * Keep the entry list in sync with the SettingsPanel JSX by hand. The dev
 * console will complain via `validateSearchIndex()` (see SettingsSearch.tsx)
 * when a rendered `<Slider field=...>` / `<Toggle field=...>` is missing from
 * the index.
 */

import { msg, type MessageRef } from '../../i18n';
import type { SettingsTabId } from '../SettingsPanel';

/** Section ids we route to. Mirrors the SectionId union in SettingsPanel +
 *  pseudo-ids for sections that don't use the main CollapsibleSection
 *  (Library Sync, OBD, Theme tab). */
export type SearchSectionId =
  | 'outline' | 'parts' | 'pins' | 'partTypeOverrides' | 'netColors'
  | 'selection' | 'boardOverlay' | 'netLines'
  | 'zoomLod' | 'navigation' | 'shortcuts'
  | 'performance' | 'pdf' | 'updates' | 'troubleshooting'
  | 'server' | 'dbinfo' | 'library-sync' | 'obd'
  | 'theme';

export interface IndexEntry {
  /** Slider/Toggle field name. Omit for section-level entries. */
  field?: string;
  tab: SettingsTabId;
  section: SearchSectionId;
  /** The row's label as the panel shows it — resolve with `t(ref)`. */
  label: MessageRef;
  /** The row's tooltip as the panel shows it — resolve with `t(ref)`. */
  tooltip?: MessageRef;
  /** Extra synonyms / search terms not in label or tooltip. English; never translated. */
  keywords?: string[];
}

/** Helper for entries with no field (section / subsection rows). */
function S(tab: SettingsTabId, section: SearchSectionId, label: MessageRef, keywords?: string[]): IndexEntry {
  return { tab, section, label, keywords };
}
/** Helper for Slider/Toggle entries. */
function F(tab: SettingsTabId, section: SearchSectionId, field: string, label: MessageRef, tooltip?: MessageRef, keywords?: string[]): IndexEntry {
  return { tab, section, field, label, tooltip, keywords };
}

export const SETTINGS_INDEX: IndexEntry[] = [
  // ── THEME TAB ──────────────────────────────────────────────────────────
  S('theme', 'theme', msg('settings.theme.title', 'Theme')),
  S('theme', 'theme', msg('settings.theme.boardTheme.title', 'Board theme'), ['theme', 'colour set', 'color set']),
  S('theme', 'theme', msg('settings.theme.interfaceColours.title', 'Interface colours'), ['interface colors', 'ui colours']),
  S('theme', 'theme', msg('settings.theme.accent.title', 'Accent'), ['focus color', 'active state', 'pill color', '--accent']),
  S('theme', 'theme', msg('settings.theme.background.title', 'Background'), ['canvas background', '--bg-primary']),
  S('theme', 'theme', msg('settings.theme.chrome.title', 'Chrome'), ['toolbar', 'status bar', 'tab strip', '--bg-tertiary']),
  S('theme', 'theme', msg('settings.theme.language.title', 'Language'), ['interface language', 'sprache', 'deutsch', 'german', 'chinese', '中文', '语言', 'russian', 'русский', 'язык', 'locale', 'translation']),
  S('theme', 'theme', msg('settings.theme.sidebarNavigation.title', 'Sidebar navigation'), ['activity rail', 'icon rail', 'sidebar tabs', 'text tabs', 'captions', 'hide sidebar']),

  // ── BOARD TAB ──────────────────────────────────────────────────────────

  // Board Outline
  S('board', 'outline', msg('settings.outline.title', 'Board Outline'), ['outline', 'pcb edge']),
  F('board', 'outline', 'outlineWidth', msg('settings.outline.outlineWidth.label', 'Stroke Width'), msg('settings.outline.outlineWidth.hint', 'Thickness of the PCB board outline stroke (mils)')),
  F('board', 'outline', 'outlineAlpha', msg('settings.outline.outlineAlpha.label', 'Stroke Opacity'), msg('settings.outline.outlineAlpha.hint', 'Transparency of the board outline. 0 = invisible, 1 = fully opaque')),
  F('board', 'outline', 'boardFillAlpha', msg('settings.outline.boardFillAlpha.label', 'Board Fill'), msg('settings.outline.boardFillAlpha.hint', 'Semi-transparent fill inside the board outline. Helps distinguish the PCB area from the background')),
  F('board', 'outline', 'useMetadataBoardColor', msg('settings.outline.useMetadataBoardColor.label', 'Use board metadata color'),
    msg('settings.outline.useMetadataBoardColor.hint', 'When on, boards with a known PCB color (Apple → black, Dell → blue, etc.) render with that tint instead of the theme default. Boards without a metadata match silently fall back to the theme default. Intensity is the Board Fill slider above.'),
    ['metadata color', 'pcb color', 'apple black', 'dell blue']),

  // Parts / Components
  S('board', 'parts', msg('settings.parts.title', 'Parts / Components'), ['parts', 'components', 'chip']),
  F('board', 'parts', 'partBorderWidth', msg('settings.parts.partBorderWidth.label', 'Border Width'), msg('settings.parts.partBorderWidth.hint', 'Thickness of component border outlines (mils). Always at least 1px on screen regardless of zoom')),
  F('board', 'parts', 'partBorderAlpha', msg('settings.parts.partBorderAlpha.label', 'Border Opacity'), msg('settings.parts.partBorderAlpha.hint', 'Transparency of component border outlines. 0 = invisible, 1 = fully opaque')),
  F('board', 'parts', 'partPadding', msg('settings.parts.partPadding.label', 'Padding'), msg('settings.parts.partPadding.hint', 'Extra space (mils) between component pins and the part border. Larger = more room around the IC/chip outline')),
  F('board', 'parts', 'partMinBodyRatio', msg('settings.parts.partMinBodyRatio.label', '2-Pin Body Ratio'), msg('settings.parts.partMinBodyRatio.hint', 'Short-axis to pin-distance ratio for 2-pin parts (resistors, capacitors). 0.333 = 1:3 proportion. 0 = use file data as-is')),
  F('board', 'parts', 'showComponentColors', msg('settings.parts.showComponentColors.label', 'Type colours (show)'), msg('settings.parts.showComponentColors.hint', 'Fill component bodies with colors based on their type prefix (R = resistor, C = capacitor, U = IC, etc.). Colors are configured in Part Type Overrides')),
  F('board', 'parts', 'componentFillAlpha', msg('settings.parts.componentFillAlpha.label', "Type colours"), msg('settings.parts.componentFillAlpha.hint', 'Transparency of the component type color fills. 0 = invisible, 1 = fully opaque')),
  F('board', 'parts', 'partLabelScale', msg('settings.parts.partLabelScale.label', "Part names"), msg('settings.parts.partLabelScale.hint', "Show component designators (U1, R100…); the slider scales the auto-fit size. Click the name or the thumb to turn them off."), ['label', 'designator', 'size']),
  F('board', 'parts', 'showPartLabels', msg('settings.parts.showPartLabels.label', 'Part names (show)'), msg('settings.parts.showPartLabels.hint', 'Display component reference designators (e.g. U1, R100, C42) centered on each part'), ['refdes', 'designator', 'text', 'font']),
  F('board', 'parts', 'partLabelShadow', msg('settings.parts.partLabelShadow.label', 'Label Drop Shadow'), msg('settings.parts.partLabelShadow.hint', 'Add a dark shadow halo behind part labels for better readability against colored or busy backgrounds'), ['text shadow', 'label glow']),
  F('board', 'parts', 'autoMarkMechanical', msg('settings.parts.autoMarkMechanical.label', 'Hide Mechanical Fills'), msg('settings.parts.autoMarkMechanical.hint', "Auto-detect EMI shields, heatsink frames and oversized through-hole connector shadows (footprint contains ≥5 other component origins, or description contains SHIELD/HEATSINK/FRAME, or trailing-dot duplicates). Detected parts render without a body fill — border outline and pins still draw — so smaller components beneath stay visible. Right-click any part for a per-component override."), ['shield', 'heatsink', 'mechanical']),
  F('board', 'parts', 'labelMinSize', msg('settings.parts.labelMinSize.label', 'Min Label Size'), msg('settings.parts.labelMinSize.hint', 'Minimum font size (board mils) for part / pin / net-name labels. Acts as a floor on the auto-computed size, so tiny components still get a readable label. Labels smaller than the Zoom LOD thresholds are still hidden.'),
    ['text size', 'font size', 'label size', 'minimum label', 'min text', 'small medium large', 'tier']),

  // Pins / Pads
  S('board', 'pins', msg('settings.pins.title', 'Pins / Pads'), ['pin', 'pad', 'pads', 'bga']),
  F('board', 'pins', 'pinMinRadius', msg('settings.pins.pinMinRadius.label', 'Min Radius'), msg('settings.pins.pinMinRadius.hint', 'Minimum pin circle radius (mils). All pins are rendered at least this size. Also the base size when Scale Factor = 0')),
  F('board', 'pins', 'pinMaxRadius', msg('settings.pins.pinMaxRadius.label', 'Max Radius'), msg('settings.pins.pinMaxRadius.hint', 'Maximum pin circle radius (mils). Caps the visual size of large pins. On dense parts (BGA), pins are auto-clamped smaller to avoid overlap')),
  F('board', 'pins', 'pinScaleFactor', msg('settings.pins.pinScaleFactor.label', 'Scale Factor'), msg('settings.pins.pinScaleFactor.hint', 'How much the file-specified pin radius affects rendered size. 0 = all pins identical (Min Radius). 1 = proportional to file data. >1 = exaggerated differences')),
  F('board', 'pins', 'pinAlpha', msg('settings.pins.pinAlpha.label', 'Fill Opacity'), msg('settings.pins.pinAlpha.hint', 'Fill transparency of pin circles and rectangular pads. 0 = invisible, 1 = fully opaque')),
  F('board', 'pins', 'pinNumberScale', msg('settings.pins.pinNumberScale.label', "Pin numbers"), msg('settings.pins.pinNumberScale.hint', "Show pin numbers on ICs and connectors; the slider scales them. Click the name or the thumb to turn them off."), ['label', 'size']),
  F('board', 'pins', 'showPinNumbers', msg('settings.pins.showPinNumbers.label', 'Pin numbers (show)'), msg('settings.pins.showPinNumbers.hint', 'Display pin number/name labels inside pin circles on multi-pin components (ICs, connectors). On BGA parts, numbers and net names alternate vertically to reduce overlap')),
  F('board', 'pins', 'netLabelScale', msg('settings.pins.netLabelScale.label', "Net names"), msg('settings.pins.netLabelScale.hint', "Show net names on pins (GND and NC are excluded — already colour-coded); the slider scales them."), ['label', 'size']),
  F('board', 'pins', 'showNetNames', msg('settings.pins.showNetNames.label', 'Net names (show)'), msg('settings.pins.showNetNames.hint', 'Display the net name on each pin (GND and NC are excluded — already colour-coded). Turn off to unclutter dense parts, or to leave the pin free for diode readings'), ['net', 'net name', 'label', 'signal', 'declutter']),
  F('board', 'pins', 'diodeValueScale', msg('settings.pins.diodeValueScale.label', "Diode values"), msg('settings.pins.diodeValueScale.hint', "Draw diode-mode readings on pins (from the file or OpenBoardData); the slider scales them."), ['diode', 'size']),
  F('board', 'pins', 'showDiodeValues', msg('settings.pins.showDiodeValues.label', 'Diode values (show)'), msg('settings.pins.showDiodeValues.hint', 'Draw diode-mode reference readings on pins (XZZ-baked values + OpenBoardData). Only visible on boards that carry readings; also in the board sidebar View tab'), ['diode', 'voltage', 'reading', 'obd', 'measurement']),
  F('board', 'pins', 'diodeValuesOnly', msg('settings.pins.diodeValuesOnly.label', 'Diode Values Only'), msg('settings.pins.diodeValuesOnly.hint', "While diode values are shown, hide pin numbers and net names board-wide so a pin carries nothing but its reading. Your Show Pin Numbers / Show Net Names settings are left untouched and come back when this is off. Same as the third state of the diode button on the board overlay"), ['diode', 'only', 'declutter', 'diode mode', 'reading']),
  F('board', 'pins', 'showPin1Marker', msg('settings.pins.showPin1Marker.label', 'Pin 1 Marker'), msg('settings.pins.showPin1Marker.hint', 'Highlight pin 1 with red color and a triangle indicator on multi-pin parts'), ['triangle', 'red', 'orientation']),
  F('board', 'pins', 'pinNetLabelBg', msg('settings.pins.pinNetLabelBg.label', 'Pin Label Background'), msg('settings.pins.pinNetLabelBg.hint', 'Draw a dark background plate behind net name labels on circle pins. Improves readability when labels overflow beyond the pin area')),
  F('board', 'pins', 'twoPinNetLabelBg', msg('settings.pins.twoPinNetLabelBg.label', '2-Pin Label Background'), msg('settings.pins.twoPinNetLabelBg.hint', 'Draw a dark background plate behind net name labels on 2-pin rectangular pads')),
  F('board', 'pins', 'bgaLabelGapFactor', msg('settings.pins.bgaLabelGapFactor.label', 'BGA Label Gap'), msg('settings.pins.bgaLabelGapFactor.hint', "Visible vertical gap between pin number and net name labels on dense BGA parts, as a fraction of pin radius. On BGAs, pin numbers and net names alternate above/below the pin center to avoid overlap. 0 = labels meet at the pin center; larger = more visible separation")),

  // Part properties
  S('board', 'partTypeOverrides', msg('settings.partTypeOverrides.title', 'Part properties'), ['part type', 'overrides', 'prefix']),
  F('board', 'partTypeOverrides', 'hierarchyDepth', msg('settings.partTypeOverrides.hierarchyDepth.label', 'Hierarchy Depth'), msg('settings.partTypeOverrides.hierarchyDepth.hint', 'How many hops the hierarchical (chain + adjacent) net-line mode follows through bridging parts. 1 = immediate neighbours; up to 4 follows longer series chains.'), ['chain', 'adjacent', 'propagation', 'hops']),
  S('board', 'partTypeOverrides', msg('settings.partTypeOverrides.typeOverrides.title', 'Part Type Overrides'), ['part type', 'prefix', 'pad shape', 'body shape', 'fill color', 'hide', 'bridge']),

  // Pin Color Rules (was "Pin Colors by Net")
  S('board', 'netColors', msg('settings.netColors.title', 'Pin Color Rules'), ['net color', 'pin color', 'gnd', 'vcc', 'pp', 'rule', 'pattern']),
  S('board', 'netColors', msg('settings.netColors.defaultPinColor.title', 'Default pin color'), ['top side', 'bottom side', 'default color']),
  S('board', 'netColors', msg('settings.netColors.noConnectPatterns.title', 'No-Connect Patterns'), ['nc', 'no connect', 'nc_pad']),

  // Selection & Highlight
  S('board', 'selection', msg('settings.selection.title', 'Selection & Highlight'), ['highlight', 'selected', 'dim', 'glow']),
  F('board', 'selection', 'selectionWidth', msg('settings.selection.selectionWidth.label', 'Selection Border'), msg('settings.selection.selectionWidth.hint', 'Thickness of the selection outline in screen pixels — the same at every zoom level')),
  F('board', 'selection', 'selectionMinScreenPx', msg('settings.selection.selectionMinScreenPx.label', 'Selection Min Size'), msg('settings.selection.selectionMinScreenPx.hint', "A selected part is never drawn smaller than this on screen (px): zoomed out, the outline is padded to this size so a tiny part stays findable; zoomed in, the padding drops to zero and the outline sits exactly on the component border"), ['minimum', 'tiny', 'zoom', 'findable']),
  F('board', 'selection', 'selectionFillAlpha', msg('settings.selection.selectionFillAlpha.label', 'Selection Fill'), msg('settings.selection.selectionFillAlpha.hint', 'Brightness of the semi-transparent fill inside the selected component outline. 0 = no fill, higher = brighter')),
  F('board', 'selection', 'selectionPadding', msg('settings.selection.selectionPadding.label', 'Selection Padding'), msg('settings.selection.selectionPadding.hint', "Extra gap (mils) between the component border and the selection outline. 0 = the outline is the border. Added on top of the dynamic minimum size")),
  F('board', 'selection', 'netHighlightGrow', msg('settings.selection.netHighlightGrow.label', 'Net Highlight Ring'), msg('settings.selection.netHighlightGrow.hint', 'How much larger (mils) the yellow net highlight circle is compared to the pin circle. Creates a visible ring around each pin in the selected net')),
  F('board', 'selection', 'netHighlightAlpha', msg('settings.selection.netHighlightAlpha.label', 'Highlight Ring Opacity'), msg('settings.selection.netHighlightAlpha.hint', 'Opacity of the yellow highlight ring around pins in the selected net. Higher = more visible ring')),
  F('board', 'selection', 'dimOverlayAlpha', msg('settings.selection.dimOverlayAlpha.label', 'Dim Overlay Strength'), msg('settings.selection.dimOverlayAlpha.hint', 'Opacity of the black overlay that dims unselected areas when a net is highlighted. 0 = no dimming, higher = darker'), ['spotlight', 'darklight']),
  F('board', 'selection', 'ambientDim', msg('settings.selection.ambientDim.label', 'Ambient Dim'), msg('settings.selection.ambientDim.hint', 'Always dim the board even when nothing is selected. Hovering over a pin punches through the overlay to reveal its net. Useful for high-contrast inspection'), ['spotlight', 'always dim']),
  F('board', 'selection', 'showElevatedPartLabel', msg('settings.selection.showElevatedPartLabel.label', 'Floating Part Label'), msg('settings.selection.showElevatedPartLabel.hint', 'Show a large background-backed label above the selected component with its reference designator (e.g. U1)')),
  F('board', 'selection', 'showElevatedPinLabel', msg('settings.selection.showElevatedPinLabel.label', 'Floating Pin Label'), msg('settings.selection.showElevatedPinLabel.hint', 'Show a background-backed label above the selected pin with its pin number and net name')),

  // Board overlay
  S('board', 'boardOverlay', msg('settings.boardOverlay.title', 'Board overlay'), ['overlay', 'slot', 'pdf follow', 'scroll mode', 'fit board', 'hover info', 'net dim', 'net lines', 'ghosts', 'parts dropdown', 'nets dropdown']),
  S('board', 'boardOverlay', msg('settings.boardOverlay.selectionOverlay.title', 'Selection overlay'), ['selection name', 'big text']),
  S('board', 'boardOverlay', msg('settings.boardOverlay.partsOnSelect.title', 'Parts on select'), ['highlight', 'pan if offscreen', 'pan zoom fit']),
  S('board', 'boardOverlay', msg('settings.boardOverlay.netsOnSelect.title', 'Nets on select'), ['highlight', 'pan if offscreen', 'pan zoom fit']),
  S('board', 'boardOverlay', msg('settings.boardOverlay.searchAutoDim.title', 'Search auto dim'), ['auto dim', 'search']),
  S('board', 'boardOverlay', msg('settings.boardOverlay.overlayPosition.title', 'Overlay position'), ['left', 'center']),

  // Net Lines
  S('board', 'netLines', msg('settings.netLines.title', 'Net Lines'), ['net line', 'connection', 'route', 'trace']),
  S('board', 'netLines', msg('settings.netLines.lineColours.title', 'Line colours'), ['net color', 'adjacent color', 'primary color', 'chain color'], ),
  F('board', 'netLines', 'netLineWidth', msg('settings.netLines.netLineWidth.label', 'Line Width'), msg('settings.netLines.netLineWidth.hint', 'Thickness of the connection lines drawn between pins of the same net when a net is selected')),
  F('board', 'netLines', 'netLineAlpha', msg('settings.netLines.netLineAlpha.label', 'Line Opacity'), msg('settings.netLines.netLineAlpha.hint', 'Transparency of net connection lines. 0 = invisible, 1 = fully opaque')),
  F('board', 'netLines', 'netLineDashed', msg('settings.netLines.netLineDashed.label', 'Dashed (on/off)'), msg('settings.netLines.netLineDashed.hint', 'Draw net connection lines as dashed instead of solid. Easier to distinguish from board traces')),
  F('board', 'netLines', 'netLineDashLength', msg('settings.netLines.netLineDashLength.label', "Dashed"), msg('settings.netLines.netLineDashLength.hint', 'Length of each dash segment (screen pixels) in the dashed net line pattern')),
  F('board', 'netLines', 'netLinePulse', msg('settings.netLines.netLinePulse.label', 'Pulse Animation'), msg('settings.netLines.netLinePulse.hint', 'Animate net lines with a red traveling pulse effect, making the connection path easier to follow across the board')),

  // ── INPUT TAB ──────────────────────────────────────────────────────────

  // Zoom Level of Detail
  S('input', 'zoomLod', msg('settings.zoomLod.title', 'Zoom Level of Detail'), ['lod', 'level of detail', 'show labels', 'hide labels', 'zoom threshold']),
  F('input', 'zoomLod', 'labelMinScreenPx', msg('settings.zoomLod.labelMinScreenPx.label', 'Part Labels'), msg('settings.zoomLod.labelMinScreenPx.hint', 'Part name labels (R1, U1, C42) appear when they reach this many screen pixels. At 100% zoom a medium (8 mil) label = 8px. Set to 10 to hide them below 125% zoom.')),
  F('input', 'zoomLod', 'circleLabelMinScreenPx', msg('settings.zoomLod.circleLabelMinScreenPx.label', "Net Names on Pins"), msg('settings.zoomLod.circleLabelMinScreenPx.hint', "Net names on IC/BGA pins appear when they reach this many screen pixels. At 100% zoom a 6-mil label = 6px. When they appear, the pin numbers move out of the pin centre to make room.")),
  F('input', 'zoomLod', 'twoPinLabelMinScreenPx', msg('settings.zoomLod.twoPinLabelMinScreenPx.label', '2-Pin Net Names'), msg('settings.zoomLod.twoPinLabelMinScreenPx.hint', 'Net names on resistors/capacitors (2-pin parts) appear when they reach this many screen pixels.')),
  F('input', 'zoomLod', 'labelHideThreshold', msg('settings.zoomLod.labelHideThreshold.label', 'Label Cull (mils)'), msg('settings.zoomLod.labelHideThreshold.hint', 'Labels smaller than this (in board mils) are permanently removed from the scene — never drawn at any zoom. Saves GPU memory on dense boards.')),
  F('input', 'zoomLod', 'labelZoomHide', msg('settings.zoomLod.labelZoomHide.label', 'Global Zoom Floor'), msg('settings.zoomLod.labelZoomHide.hint', 'Hard minimum zoom level to show ANY text. 0 = disabled. All labels vanish below this zoom level.')),
  F('input', 'zoomLod', 'selectedLabelMinPx', msg('settings.zoomLod.selectedLabelMinPx.label', 'Selected Part Labels'), msg('settings.zoomLod.selectedLabelMinPx.hint', "The selected part's labels never render smaller than this many screen pixels — they stay readable while you unzoom (Text fast mode). 0 = scale naturally with zoom.")),

  // Navigation
  S('input', 'navigation', msg('settings.navigation.title', 'Navigation'), ['scroll', 'pan', 'zoom', 'wheel', 'drag', 'pinch']),
  S('input', 'navigation', msg('settings.navigation.gestureSetup.title', 'Interactive gesture setup'), ['welcome', 'wizard', 'first run', 'gesture', 're-run setup']),
  S('input', 'navigation', msg('settings.navigation.scrollWheel.title', 'Scroll wheel behavior'), ['scroll', 'wheel', 'pan', 'zoom', 'bindings', 'shift', 'ctrl', 'cmd', 'horizontal', 'macos']),
  S('input', 'navigation', msg('settings.navigation.dragBehavior.title', 'Trackpad/Mouse drag behavior'), ['drag', 'left drag', 'pan', 'zoom', 'shift drag']),
  S('input', 'navigation', msg('settings.navigation.keyboardPanZoom.title', 'Keyboard pan / zoom'), ['wsad', 'arrow keys', 'keyboard']),
  F('input', 'navigation', 'wheelDetection', msg('settings.navigation.wheelDetection.label', 'Mouse wheel detection'), msg('settings.navigation.wheelDetection.hint', 'When scroll is set to pan, classic mouse-wheel events override to zoom instead — avoids jerky pan with a physical scroll wheel. Trackpads and fine-grained wheels are unaffected.')),
  F('input', 'navigation', 'keyboardPanFraction', msg('settings.navigation.keyboardPanFraction.label', 'Keyboard Pan Step'), msg('settings.navigation.keyboardPanFraction.hint', 'Fraction of screen dimension panned per WSAD or Alt+Arrow keypress. Default: 10% of screen width/height per press.')),
  F('input', 'navigation', 'keyboardZoomDelta', msg('settings.navigation.keyboardZoomDelta.label', 'Keyboard Zoom Step'), msg('settings.navigation.keyboardZoomDelta.hint', "Raw zoom delta per Shift+W / Shift+S keypress. Applies to both board and PDF. Current: ×{factor} per press. Default: 100 (≈×1.32).")),
  F('input', 'navigation', 'wheelSmooth', msg('settings.navigation.wheelSmooth.label', 'Wheel Smoothing'), msg('settings.navigation.wheelSmooth.hint', 'Mouse wheel zoom smoothness. 1 = instant snap, higher = smoother animated zoom. Default: 5')),
  F('input', 'navigation', 'fitPadding', msg('settings.navigation.fitPadding.label', 'Fit Padding'), msg('settings.navigation.fitPadding.hint', 'Extra padding (screen pixels) added when fitting the board to the viewport (Fit to Screen, double-click zoom). Prevents the board from touching viewport edges')),
  F('input', 'navigation', 'navTargetSize', msg('settings.navigation.navTargetSize.label', 'Component Size'), msg('settings.navigation.navTargetSize.hint', 'Target on-screen size of a component after navigating to it from search / NetList / Worklist. Expressed as a fraction of the smaller viewport dimension. Default 0.25 (~25%).'), ['navigate to', 'zoom on click']),
  F('input', 'navigation', 'navZoomMode', msg('settings.navigation.navZoomMode.label', 'Zoom Mode'), msg('settings.navigation.navZoomMode.hint', "How navigation should treat zoom level."), ['auto keep always', 'navigation zoom']),
  F('input', 'navigation', 'disableInertia', msg('settings.navigation.disableInertia.label', 'Inertia'), msg('settings.navigation.disableInertia.hint', "Continue panning with momentum after releasing a drag gesture. When disabled, panning stops immediately on release. Note: trackpad scroll momentum is controlled by your OS settings and cannot be disabled by the app"), ['momentum', 'glide']),
  F('input', 'navigation', 'bottomFlip', msg('settings.navigation.bottomFlip.label', 'Bottom side flip'), msg('settings.navigation.bottomFlip.hint', 'How the board turns over when the bottom side is shown: top–bottom (default) or left–right, like a page. Applies to boards opened from now on'), ['mirror', 'flip axis', 'horizontal', 'vertical']),
  F('input', 'navigation', 'routingFollowsSide', msg('settings.navigation.routingFollowsSide.label', 'Routing follows the side'), msg('settings.navigation.routingFollowsSide.hint', 'On layered boards show only the traces and pours of the side being viewed; inner layers start hidden'), ['traces', 'layers', 'inner', 'copper']),
  F('input', 'navigation', 'layersOnOpen', msg('settings.layersOnOpen.label', 'Layers on open'), msg('settings.navigation.layersOnOpen.hint', 'Which copper layers show when a layered board opens: auto, all, outer only or none'), ['layers', 'inner', 'copper', 'default']),
  F('input', 'navigation', 'rememberLayers', msg('sidebar.layers.remember', 'Remember layers per board'), msg('settings.navigation.rememberLayers.hint', "Keep each board's layers, colours and switches (traces, vias, pads …) across reloads"), ['layers', 'persist', 'save', 'copper', 'traces', 'vias']),
  F('input', 'navigation', 'clickThreshold', msg('settings.navigation.clickThreshold.label', 'Pin Click Radius'), msg('settings.navigation.clickThreshold.hint', 'Maximum distance (screen pixels) from a pin center that counts as a click on that pin. Larger = easier to click small or densely packed pins')),

  // Shortcuts
  S('input', 'shortcuts', msg('settings.shortcuts.title', 'Keyboard Shortcuts'), ['keybind', 'shortcut', 'hotkey']),

  // ── SYSTEM TAB ─────────────────────────────────────────────────────────

  // Performance & Debug
  S('system', 'performance', msg('settings.performance.title', "Rendering"), ['perf', 'fps', 'debug']),
  F('system', 'performance', 'showPerfOverlay', msg('settings.performance.showPerfOverlay.label', 'Show Perf Overlay'), msg('settings.performance.showPerfOverlay.hint', "Show per-phase frame-time stats (frame / lod / sel / net / gpu) on each board panel. Same toggle as the small 'i' button at the bottom-left of a panel")),
  F('system', 'performance', 'textFastMode', msg('settings.performance.textFastMode.label', "Board text on an overlay (recommended)"), msg('settings.performance.textFastMode.hint', "Draw board text on a 2D overlay instead of as in-scene text objects — much faster on dense boards, and the default since 2026-07. Off falls back to the legacy in-scene text.")),
  F('system', 'performance', 'smoothZoom', msg('settings.performance.smoothZoom.label', 'Smooth wheel zoom'), msg('settings.performance.smoothZoom.hint', 'Animated cursor-anchored zoom')),
  F('system', 'performance', 'cap60Fps', msg('settings.performance.cap60Fps.label', 'Cap to 60 FPS'), msg('settings.performance.cap60Fps.hint', 'Limit the renderer to 60 frames per second. Disable to let the ticker run at the display refresh rate (120/144/240 Hz) — smoother but more CPU/GPU work')),
  F('system', 'performance', 'boardAntialiasing', msg('settings.performance.boardAntialiasing.label', 'Edge smoothing (MSAA)'), msg('settings.performance.boardAntialiasing.hint', "Multisampled rendering for the board. Keep it on: thin lines such as the board outline are thinner than a pixel when zoomed out and break into jaggies without it. Turning it off saves GPU work on a machine that cannot afford it. Takes effect when a board panel is next opened.")),
  F('system', 'performance', 'twoFingerRotate', msg('settings.performance.twoFingerRotate.label', 'Two-finger rotation'), msg('settings.performance.twoFingerRotate.hint', "On a touch screen, turning two fingers turns the board about the point between them. Starts locked: a turn past the unlock angle unlocks it, a two-finger double-tap locks it again and squares the board. The angle is kept when the fingers lift, snapped to the nearest right angle when within the snap window. Off: two fingers only zoom and pan.")),
  F('system', 'performance', 'rotateUnlockDeg', msg('settings.performance.rotateUnlockDeg.label', 'Rotation unlock angle'), msg('settings.performance.rotateUnlockDeg.hint', "While rotation is locked, two fingers must turn this far before it unlocks. Every pinch turns a little; too low and zooming starts rotating, too high and unlocking takes a deliberate twist. Default 24°.")),
  F('system', 'performance', 'rotateSnapDeg', msg('settings.performance.rotateSnapDeg.label', 'Rotation snap window'), msg('settings.performance.rotateSnapDeg.hint', "When the fingers lift within this many degrees of 0°, 90°, 180° or 270°, the board snaps to that right angle. 0 never snaps. Default 10°.")),
  F('system', 'performance', 'boardResolutionCap', msg('settings.performance.boardResolutionCap.label', 'Render resolution limit'), msg('settings.performance.boardResolutionCap.hint', "Ceiling on the board's render resolution in device pixels per CSS pixel. 0 = no limit of its own (a tablet still gets the touch profile's 1.5×). 1 draws 44 % of the pixels 1.5 does. Board text is unaffected."), ['quality', 'preset', 'ipad', 'slow', 'fps']),
  F('system', 'performance', 'traceCorners', msg('settings.performance.traceCorners.label', 'Simple trace corners'), msg('settings.performance.traceCorners.hint', "Bevelled bends and square ends instead of rounded ones: about half the trace geometry. Invisible when zoomed out; corners look square deep in."), ['quality', 'preset', 'traces']),
  F('system', 'performance', 'touchPerformanceMode', msg('settings.performance.touchPerformanceMode.label', 'Touch device performance mode'), msg('settings.performance.touchPerformanceMode.hint', "On a tablet (finger as the primary pointer): cap the board to 60 FPS instead of the panel's 120 and cap the render resolution at 1.5×. Edge smoothing stays on. Board text keeps full resolution. No effect on a mouse or trackpad machine. Takes effect when a board panel is next opened.")),
  F('system', 'performance', 'labelAtlasResolution', msg('settings.performance.labelAtlasResolution.label', 'Label Atlas Resolution'), msg('settings.performance.labelAtlasResolution.hint', 'Pixel multiplier for the BitmapFont atlases used by pin/net/part labels. Higher = sharper labels at deep zoom; texture memory grows ~quadratically. Default 8. Triggers a scene rebuild.')),
  F('system', 'performance', 'hideTextDuringZoom', msg('settings.performance.hideTextDuringZoom.label', 'Hide Text During Zoom'), msg('settings.performance.hideTextDuringZoom.hint', 'Temporarily hide all text labels while zooming or panning for smoother performance. Labels reappear when interaction stops')),
  F('system', 'performance', 'showPadVertices', msg('settings.performance.showPadVertices.label', '[Debug] Pad Vertex Crosshairs'), msg('settings.performance.showPadVertices.hint', 'Draw magenta crosshair markers at each pin\'s exact coordinate from the board file. Useful for verifying parser accuracy')),
  F('system', 'performance', 'showVertexNumbers', msg('settings.performance.showVertexNumbers.label', '[Debug] Outline Vertex Numbers'), msg('settings.performance.showVertexNumbers.hint', 'Show numbered markers at each board outline vertex. Yellow = unique, orange = duplicate coordinates. Works for all board formats')),

  // PDF Viewer
  S('system', 'pdf', msg('settings.pdf.title', 'PDF Viewer'), ['pdf', 'pdfjs', 'schematic']),
  S('system', 'pdf', msg('settings.pdf.renderQuality.title', 'Render quality'), ['quality', 'max high medium low']),
  S('system', 'pdf', msg('settings.pdf.renderMode.title', 'Render mode'), ['render mode', 'auto', 'standard', 'always tile']),
  S('system', 'pdf', msg('settings.pdf.watermarkFilter.title', 'Watermark filter'), ['watermark', 'vinafix', 'chinafix', 'erase']),
  S('system', 'pdf', msg('settings.pdf.navigation.title', 'PDF Navigation'), ['pdf nav', 'inertia']),
  F('system', 'pdf', 'pdfEnableBoundaries', msg('settings.pdf.pdfEnableBoundaries.label', 'Pan Boundaries'), msg('settings.pdf.pdfEnableBoundaries.hint', "Clamp PDF pan to page edges: prevents scrolling off the document at the first/last page and centers horizontally when the page fits the viewport. Page-flip thresholds still fire as you cross them either way. Zoom range stays at 0.5×–10× regardless."), ['pdf pan', 'clamp']),
  S('system', 'pdf', msg('settings.pdf.shortcuts.title', 'PDF Shortcuts')),
  S('system', 'pdf', msg('settings.pdf.scrollWheel.title', 'PDF Scroll wheel behavior'), ['pdf scroll', 'pdf wheel', 'pdf bindings']),

  // ── LIBRARY TAB ────────────────────────────────────────────────────────

  // Scanning & Indexing
  S('library', 'server', msg('settings.server.title', 'Scanning & Indexing'), ['library', 'folder', 'scan', 'index', 'rescan']),
  S('library', 'server', msg('settings.server.libraryFolder.title', 'Library Folder'), ['library path', 'docker mount']),
  S('library', 'server', msg('settings.server.autoScan.title', 'Auto-scan on startup')),
  S('library', 'server', msg('settings.server.autoLoadPdfs.title', 'Auto-load bound PDFs'), ['auto pdf', 'open pdf on board']),
  S('library', 'server', msg('settings.server.recentHistoryDepth.title', 'Recent history depth'), ['history', 'recent files']),
  S('library', 'server', msg('settings.server.clearRecentHistory.title', 'Clear recent history')),

  // Database info (split out of Scanning & Indexing)
  S('library', 'dbinfo', msg('settings.dbinfo.title', 'Database info'), ['db stats', 'file count', 'index status', 'database']),
  S('library', 'dbinfo', msg('settings.dbinfo.openEditor.title', 'Open Database Editor')),
  S('library', 'dbinfo', msg('settings.dbinfo.findDuplicates.title', 'Find duplicates'), ['dedup', 'duplicates', 'duplicate detection']),
  S('library', 'dbinfo', msg('settings.dbinfo.resetPdfText.title', 'Reset PDF Text'), ['reset pdf index', 'wipe pdf']),
  S('library', 'dbinfo', msg('settings.dbinfo.resetDatabase.title', 'Reset Database'), ['wipe', 'reset all']),

  // Library Sync (standalone collapsible)
  S('library', 'library-sync', msg('settings.librarySync.title', 'Library Sync'), ['webdav', 'copyparty', 'mirror', 'sync']),
  S('library', 'library-sync', msg('settings.librarySync.syncConfig.title', 'Sync config'), ['url', 'schedule', 'target', 'enabled']),
  S('library', 'library-sync', msg('settings.librarySync.syncProgress.title', 'Sync progress'), ['running', 'transferring']),
  S('library', 'library-sync', msg('settings.librarySync.syncErrors.title', 'Sync errors'), ['failed', 'error log']),
  S('library', 'library-sync', msg('settings.librarySync.indexingStatus.title', 'Indexing status'), ['scan', 'pdf index']),

  // ── SYSTEM TAB (continued) ─────────────────────────────────────────────

  // Software update (standalone collapsible, moved from Library Sync)
  S('system', 'updates', msg('settings.updates.title', 'Software update'), ['boardripper update', 'self-update', 'check now', 'version', 'upgrade']),
  S('system', 'updates', msg('settings.updates.recovery.title', 'Drop-to-update recovery'), ['update bundle', 'offline update', 'brupdate', 'drag and drop update']),

  // Troubleshooting (standalone collapsible — cache/render resets)
  S('system', 'troubleshooting', msg('settings.troubleshooting.title', 'Troubleshooting'), ['cache', 'reset caches', 'restart render', 'reset pdf caches', 'clear cache', 'indexeddb', 'reset settings', 'reset all', 'local settings', 'defaults', 'factory reset', 'clear settings', 'localstorage']),

  // OpenBoardData (standalone collapsible)
  S('library', 'obd', msg('settings.obd.title', 'OpenBoardData'), ['obd', 'diagnostic', 'voltage', 'diode', 'resistance', 'measurements']),
  S('library', 'obd', msg('settings.obd.syncIndex.title', 'Sync OBD index')),
  S('library', 'obd', msg('settings.obd.deleteAll.title', 'Delete all OBD data'), ['wipe obd', 'reset obd']),
];

// ──────────────────────────────────────────────────────────────────────────

export interface MatchResult {
  /** Slider/Toggle field names whose entry matched. These get highlighted. */
  fieldMatches: Set<string>;
  /** Section ids that were matched directly (via section-level entries OR
   *  containment of any field match). Sections in this set should be visible
   *  in the rendered panel. */
  sectionMatches: Set<SearchSectionId>;
  /** Sections matched by section-level entries only (no specific field).
   *  When the user types "navigation", we want to show ALL controls in the
   *  Navigation section, not hide everything except matching sliders.
   *  Slider/Toggle filtering checks this set to decide whether to show
   *  itself unconditionally inside a whole-section match. */
  wholeSectionMatches: Set<SearchSectionId>;
  /** Match count per tab (used for the tab-pill badges). */
  perTabCount: Map<SettingsTabId, number>;
  /** Total entries matched. */
  total: number;
}

const EMPTY_RESULT: MatchResult = {
  fieldMatches: new Set(),
  sectionMatches: new Set(),
  wholeSectionMatches: new Set(),
  perTabCount: new Map(),
  total: 0,
};

function normalize(s: string): string {
  return s.toLowerCase();
}

/** Resolves a `MessageRef` in the current language — `t` from `useT()`. */
export type Translate = (ref: MessageRef) => string;

/**
 * The haystack is the entry in the current language AND in English, plus the
 * keywords. In English the two readings coincide; in any other language a
 * query in either finds the row.
 */
function entryMatches(e: IndexEntry, tokens: string[], tr: Translate): boolean {
  const parts = [e.label.en, tr(e.label)];
  if (e.tooltip) parts.push(e.tooltip.en, tr(e.tooltip));
  if (e.keywords) parts.push(e.keywords.join(' '));
  const haystack = normalize(parts.join(' '));
  for (const tok of tokens) {
    if (!haystack.includes(tok)) return false;
  }
  return true;
}

/**
 * `tr` resolves each entry's refs in the current language; the caller passes
 * the `t` it got from `useT()` so a language switch re-runs the search.
 */
export function searchSettings(query: string, tr: Translate): MatchResult {
  const q = query.trim();
  if (!q) return EMPTY_RESULT;
  const tokens = normalize(q).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return EMPTY_RESULT;

  const fieldMatches = new Set<string>();
  const sectionMatches = new Set<SearchSectionId>();
  const wholeSectionMatches = new Set<SearchSectionId>();
  const perTabCount = new Map<SettingsTabId, number>();
  let total = 0;

  for (const e of SETTINGS_INDEX) {
    if (!entryMatches(e, tokens, tr)) continue;
    total++;
    perTabCount.set(e.tab, (perTabCount.get(e.tab) ?? 0) + 1);
    sectionMatches.add(e.section);
    if (e.field) {
      fieldMatches.add(e.field);
    } else {
      wholeSectionMatches.add(e.section);
    }
  }

  return { fieldMatches, sectionMatches, wholeSectionMatches, perTabCount, total };
}

/** Build a quick map field → entry for dev-time validation + section lookup. */
const FIELD_TO_ENTRY: Map<string, IndexEntry> = (() => {
  const m = new Map<string, IndexEntry>();
  for (const e of SETTINGS_INDEX) {
    if (e.field) m.set(e.field, e);
  }
  return m;
})();

/** Returns true when the given Slider/Toggle field appears in the index. */
export function hasIndexEntryFor(field: string): boolean {
  return FIELD_TO_ENTRY.has(field);
}

/** Look up which section a Slider/Toggle field lives in. Returns undefined
 *  when the field isn't in the index (during a drift window before the
 *  index gets updated). */
export function getSectionForField(field: string): SearchSectionId | undefined {
  return FIELD_TO_ENTRY.get(field)?.section;
}
