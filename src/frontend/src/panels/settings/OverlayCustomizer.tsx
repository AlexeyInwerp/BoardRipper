/**
 * Settings ▸ Board ▸ Board overlay — the editor for the board ribbon.
 *
 * One list, in ribbon order. Each row shows the live button, its name, and
 * the controls that matter: eye (show/hide), ↑ ↓ (order), × on separators.
 * Rows also drag to reorder. The ribbon's own right-click menu offers the
 * same show/hide and position choices; both go through the same store
 * operations, so there is one behaviour, not two.
 *
 * Selection behaviour (what happens when you pick a part or net) lives in
 * its own group below — it is a different question from what is on the bar.
 */
import { useState, type DragEvent, type ReactNode } from 'react';
import { useT } from '../../i18n/react';
import { msg } from '../../i18n';
import { IconEye, IconEyeOff, IconArrowUp, IconArrowDown, IconX, IconGripVertical, IconCircuitDiode, IconCpu, IconTopologyStar, IconStackFront, IconHistory } from '@tabler/icons-react';
import type { Icon } from '@tabler/icons-react';
import { renderSettingsStore, DEFAULTS } from '../../store/render-settings';
import { useRenderSettings } from '../../hooks/useRenderSettings';
import { isSeparatorId, slotLabel, type OverlaySlot, type OverlaySlotId } from '../../store/overlay-layout';
import { renderOverlaySlot } from '../../components/overlay/slot-renderers';
import type { SlotCtx } from '../../components/overlay/slot-ctx';

const DRAG_MIME = 'application/x-overlay-slot';

const stubCtx: SlotCtx = {
  tabId: -1,
  thisTab: {
    netLineMode: 'off',
    dimMode: 'off',
    showHoverInfo: false,
    ghostMode: 'off',
    followPdf: false,
    pdfFileNames: [],
    fileName: '',
    showTop: true,
    showBottom: false,
    butterfly: false,
    showTraces: true,
    rotation: 0,
    flipAxis: 'y',
    primarySide: 'top',
    hasLayers: false,
    hasTraces: true,
    hasCopper: true,
    traceSolo: false,
    traceSoloDim: false,
    mirrored: false,
  },
  rendererRef: { current: null },
  bareAction: 'pan', is3d: false,
};

/* A few slots cannot stand in for themselves in the editor: the diode button
   renders nothing without readings, and the two dropdowns render a word that
   does not fit a 40px cell. These get a fixed glyph instead of the live chip. */
const EDITOR_ICONS: Partial<Record<string, Icon>> = {
  sideSwitch:    IconStackFront,
  history:       IconHistory,
  diodeValues:   IconCircuitDiode,
  partsDropdown: IconCpu,
  netsDropdown:  IconTopologyStar,
};

const ON_SELECT_MODES = [
  // i18n: what the view does when a part or net is picked
  { v: 'highlight'      as const, label: msg('settings.overlay.onSelect.highlight', 'Just highlight') },
  { v: 'panIfOffscreen' as const, label: msg('settings.overlay.onSelect.panIfOffscreen', 'Pan if off-screen') },
  { v: 'panZoomFit'     as const, label: msg('settings.overlay.onSelect.panZoomFit', 'Pan & zoom to fit') },
];

function safe(fn: () => void) { try { fn(); } catch { /* tolerate a stale store in tests */ } }

function SlotRow({ slot, index, count, dragging, onDragStart, onDragEnd, onDragOver, onDrop }: {
  slot: OverlaySlot;
  index: number;
  count: number;
  dragging: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
}) {
  const t = useT();
  const Glyph = EDITOR_ICONS[slot.id];
  const chip: ReactNode = Glyph ? <Glyph size={16} /> : renderOverlaySlot(slot.id, stubCtx);
  const sep = isSeparatorId(slot.id);
  const label = t(slotLabel(slot.id));
  return (
    <div
      className={`ovc-row${slot.visible ? '' : ' is-hidden'}${dragging ? ' dragging' : ''}`}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      data-slot-id={slot.id}
      data-testid={`overlay-slot-row-${slot.id}`}
    >
      <span className="ovc-grip" title={t('settings.overlay.dragToReorder', 'Drag to reorder')} aria-hidden><IconGripVertical size={14} /></span>
      <span className="ovc-chip" aria-hidden>{chip}</span>
      <span className="ovc-label">{label}</span>
      <button
        type="button"
        className="ovc-btn"
        aria-pressed={slot.visible}
        aria-label={slot.visible ? t('settings.overlay.hideSlot', 'Hide {slot}', { slot: label }) : t('settings.overlay.showSlot', 'Show {slot}', { slot: label })}
        title={slot.visible ? t('settings.overlay.shownHint', 'Shown on the bar — click to hide') : t('settings.overlay.hiddenHint', 'Hidden — click to show')}
        data-testid={`overlay-slot-eye-${slot.id}`}
        onClick={() => safe(() => renderSettingsStore.setOverlaySlotVisible(slot.id, !slot.visible))}
      >
        {slot.visible ? <IconEye size={14} /> : <IconEyeOff size={14} />}
      </button>
      <button type="button" className="ovc-btn" aria-label={t('settings.overlay.moveUp', 'Move {slot} up', { slot: label })} title={t('settings.overlay.moveLeftHint', 'Move left on the bar')} disabled={index === 0}
        data-testid={`overlay-slot-up-${slot.id}`}
        onClick={() => safe(() => renderSettingsStore.moveOverlaySlot(slot.id, -1))}>
        <IconArrowUp size={14} />
      </button>
      <button type="button" className="ovc-btn" aria-label={t('settings.overlay.moveDown', 'Move {slot} down', { slot: label })} title={t('settings.overlay.moveRightHint', 'Move right on the bar')} disabled={index === count - 1}
        data-testid={`overlay-slot-down-${slot.id}`}
        onClick={() => safe(() => renderSettingsStore.moveOverlaySlot(slot.id, 1))}>
        <IconArrowDown size={14} />
      </button>
      {sep ? (
        <button type="button" className="ovc-btn ovc-remove" aria-label={t('settings.overlay.removeSeparator', 'Remove separator')} title={t('settings.overlay.removeSeparatorHint', 'Remove this separator')}
          data-testid={`overlay-slot-remove-${slot.id}`}
          onClick={() => safe(() => renderSettingsStore.removeOverlaySeparator(slot.id))}>
          <IconX size={14} />
        </button>
      ) : <span className="ovc-btn ovc-spacer" aria-hidden />}
    </div>
  );
}

export function OverlayCustomizer() {
  const t = useT();
  const s = useRenderSettings();
  const [dragSlot, setDragSlot] = useState<OverlaySlotId | null>(null);

  // Defensive defaults — guard against missing fields from stale localStorage
  const showSelectionOverlay = s.showSelectionOverlay ?? DEFAULTS.showSelectionOverlay;
  const overlayPartsOnSelect = s.overlayPartsOnSelect ?? DEFAULTS.overlayPartsOnSelect;
  const overlayNetsOnSelect  = s.overlayNetsOnSelect  ?? DEFAULTS.overlayNetsOnSelect;
  const overlayPosition      = s.overlayPosition      ?? DEFAULTS.overlayPosition;
  const overlayOrientation   = s.overlayOrientation   ?? DEFAULTS.overlayOrientation;
  const searchAutoDim        = s.searchAutoDim        ?? DEFAULTS.searchAutoDim;
  const layout: OverlaySlot[] = (s.overlayLayout ?? DEFAULTS.overlayLayout) as OverlaySlot[];
  const hiddenCount = layout.filter(x => !x.visible).length;

  const handleDragStart = (id: OverlaySlotId) => (e: DragEvent) => {
    e.dataTransfer.setData(DRAG_MIME, id);
    e.dataTransfer.effectAllowed = 'move';
    setDragSlot(id);
  };
  const handleDragEnd = () => setDragSlot(null);
  const handleDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes(DRAG_MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
  };
  const handleRowDrop = (beforeId: OverlaySlotId) => (e: DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    const movedId = e.dataTransfer.getData(DRAG_MIME) as OverlaySlotId;
    if (!movedId || movedId === beforeId) return;
    safe(() => renderSettingsStore.moveOverlaySlotBefore(movedId, beforeId));
  };
  const handleListDrop = (e: DragEvent) => {
    e.preventDefault();
    const movedId = e.dataTransfer.getData(DRAG_MIME) as OverlaySlotId;
    if (!movedId) return;
    safe(() => renderSettingsStore.moveOverlaySlotBefore(movedId, null));
  };

  return (
    <div className="overlay-customizer">
      <div className="settings-subsection-label">
        {hiddenCount > 0
          ? t('settings.overlay.listTitleHidden', 'On the bar, in order · {n} hidden', { n: hiddenCount })
          : t('settings.overlay.listTitle', 'On the bar, in order')}
      </div>
      <p className="settings-hint" style={{ margin: '0 0 6px' }}>
        {t('settings.overlay.listHint', 'Eye shows or hides, arrows move, drag also moves. The same list is one right-click away on the bar itself.')}
      </p>
      <div className="ovc-list" data-testid="overlay-customizer-list" onDragOver={handleDragOver} onDrop={handleListDrop}>
        {layout.map((slot, i) => (
          <SlotRow
            key={slot.id}
            slot={slot}
            index={i}
            count={layout.length}
            dragging={dragSlot === slot.id}
            onDragStart={handleDragStart(slot.id)}
            onDragEnd={handleDragEnd}
            onDragOver={handleDragOver}
            onDrop={handleRowDrop(slot.id)}
          />
        ))}
      </div>

      <div className="settings-row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="settings-reset-btn" data-testid="overlay-add-separator-btn"
          title={t('settings.overlay.addSeparatorHint', 'Add a gap between two groups of buttons')}
          onClick={() => safe(() => renderSettingsStore.addOverlaySeparator())}>
          {t('settings.overlay.addSeparator', '+ Separator')}
        </button>
        <button type="button" className="settings-reset-btn" data-testid="overlay-reset-layout-btn"
          title={t('settings.overlay.resetLayoutHint', 'Default order and visibility, row on the left. Selection behaviour below is not touched.')}
          onClick={() => safe(() => renderSettingsStore.resetOverlayLayout())}>
          {t('settings.overlay.resetLayout', '↺ Reset layout')}
        </button>
        <span style={{ flex: 1 }} />
      </div>
      <div className="settings-row" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12 }}>
        <span role="radiogroup" aria-label={t('settings.overlay.positionGroup', 'Overlay position')} style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
          <span className="settings-label" style={{ marginBottom: 0 }}>{t('board.barMenu.position', 'Position')}</span>
          {([['left', t('board.barMenu.left', 'Left')], ['center', t('board.barMenu.centred', 'Centred')], ['floating', /* i18n: the board ribbon floats where the user dragged it */ t('settings.overlay.floating', 'Floating')]] as const).map(([pos, label]) => (
            <label key={pos} title={pos === 'floating' ? t('settings.overlay.floatingHint', 'Drag the bar by its handle') : undefined}>
              <input type="radio" name="overlay-position" checked={overlayPosition === pos}
                onChange={() => safe(() => renderSettingsStore.setOverlayPosition(pos))} />
              {' '}{label}
            </label>
          ))}
        </span>
        <span role="radiogroup" aria-label={t('settings.overlay.orientationGroup', 'Overlay orientation')} style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
          <span className="settings-label" style={{ marginBottom: 0 }}>{t('board.barMenu.orientation', 'Orientation')}</span>
          {([['horizontal', t('board.barMenu.horizontal', 'Horizontal')], ['vertical', t('board.barMenu.vertical', 'Vertical')]] as const).map(([o, label]) => (
            <label key={o}>
              <input type="radio" name="overlay-orientation" checked={overlayOrientation === o}
                onChange={() => safe(() => renderSettingsStore.setOverlayOrientation(o))} />
              {' '}{label}
            </label>
          ))}
        </span>
      </div>

      <div className="settings-subsection-label" style={{ marginTop: 14 }}>{t('settings.overlay.onSelectTitle', 'When you pick something')}</div>
      <div className="settings-row" role="radiogroup" aria-label={t('settings.overlay.onSelectParts', 'On-select behavior for parts')}>
        <span className="settings-label" style={{ display: 'block', marginBottom: 2 }}>{/* i18n: row label: what happens when a part is picked */ t('settings.overlay.aPart', 'A part')}</span>
        {ON_SELECT_MODES.map(m => (
          <label key={m.v} style={{ marginRight: 12 }}>
            <input type="radio" name="overlay-parts-on-select" checked={overlayPartsOnSelect === m.v}
              onChange={() => safe(() => renderSettingsStore.setOverlayPartsOnSelect(m.v))} />
            {' '}{t(m.label)}
          </label>
        ))}
      </div>
      <div className="settings-row" role="radiogroup" aria-label={t('settings.overlay.onSelectNets', 'On-select behavior for nets')}>
        <span className="settings-label" style={{ display: 'block', marginBottom: 2 }}>{/* i18n: row label: what happens when a net is picked */ t('settings.overlay.aNet', 'A net')}</span>
        {ON_SELECT_MODES.map(m => (
          <label key={m.v} style={{ marginRight: 12 }}>
            <input type="radio" name="overlay-nets-on-select" checked={overlayNetsOnSelect === m.v}
              onChange={() => safe(() => renderSettingsStore.setOverlayNetsOnSelect(m.v))} />
            {' '}{t(m.label)}
          </label>
        ))}
      </div>
      <div className="settings-row">
        <label>
          <input type="checkbox" checked={showSelectionOverlay}
            onChange={e => safe(() => renderSettingsStore.setShowSelectionOverlay(e.target.checked))} />
          {' '}{t('settings.overlay.selectionName', "Show the selected part's name under the bar")}
        </label>
      </div>
      <div className="settings-row">
        <label>
          <input type="checkbox" checked={searchAutoDim}
            onChange={e => safe(() => renderSettingsStore.setSearchAutoDim(e.target.checked))} />
          {' '}{t('settings.overlay.searchAutoDim', 'Auto-dim while a searched part or net is selected')}
        </label>
      </div>

      <button className="settings-reset-btn" data-testid="overlay-reset-btn"
        title={t('settings.overlay.resetAllHint', 'Layout, position and selection behaviour back to defaults')}
        onClick={() => safe(() => renderSettingsStore.resetOverlayDefaults())}>
        {t('settings.overlay.resetAll', '↺ Reset all of the above')}
      </button>
    </div>
  );
}
