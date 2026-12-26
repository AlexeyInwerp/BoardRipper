import { useState, useSyncExternalStore } from 'react';
import { IconAdjustments, IconCube, IconCpu, IconCpuOff, IconFlipVertical, IconFocusCentered, IconHandStop, IconRotate360, IconStackBack, IconStackFront, IconZoomIn, IconZoomOut, IconView360 } from '@tabler/icons-react';
import { view3dStore, QUALITY_PRESETS, SEL_COLOURS, BOARD_LOOKS, type BoardLook, type SelColour, type View3DQuality, type View3DSettings } from '../../../store/view3d-store';
import { QuickMenu, type QuickMenuItem } from '../../QuickMenu';
import type { SlotCtx } from '../slot-ctx';
import { boardStore } from '../../../store/board-store';
import { formatShortcut } from '../../../store/keyboard-shortcuts';
import { msg, type MessageRef } from '../../../i18n';
import { useT } from '../../../i18n/react';

const use3d = () => useSyncExternalStore(c => view3dStore.subscribe(c), () => view3dStore.snapshot());

/** Switches this board tab between the 2D view and the 3D one; while in 3D,
 *  zoom out / in, what a drag does (turn ↔ pan) and the 3D settings sit beside it. */
export function View3DButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const on = use3d().has(ctx.tabId); const s3 = view3dStore.settings;
  const ui = view3dStore.uiOf(ctx.tabId);
  const h = () => view3dStore.handle(ctx.tabId);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        className={`board-netlines-toggle ${on ? 'active' : ''}`}
        data-testid="view3d-btn"
        aria-pressed={on}
        onClick={() => view3dStore.toggle(ctx.tabId)}
        title={on ? t('ribbon.view3d.on', '3D view: on — back to 2D') : t('ribbon.view3d.off', '3D view: parts estimated from the file')}
      >
        <IconCube size={16} />
      </button>
      {on && (
        <>
          <button className="board-netlines-toggle" data-testid="board-3d-zoom-out" onClick={() => h()?.zoomBy(1 / 0.75)} title={t('ribbon.view3d.zoomOut', 'Zoom out · −')}><IconZoomOut size={16} /></button>
          <button className="board-netlines-toggle" data-testid="board-3d-zoom-in" onClick={() => h()?.zoomBy(0.75)} title={t('ribbon.view3d.zoomIn', 'Zoom in · +')}><IconZoomIn size={16} /></button>
          <button
            className={`board-netlines-toggle ${ui.drag === 'pan' ? 'active' : ''}`}
            data-testid="board-3d-drag-mode"
            aria-pressed={ui.drag === 'pan'}
            onClick={() => view3dStore.setDrag(ctx.tabId, ui.drag === 'orbit' ? 'pan' : 'orbit')}
            title={ui.drag === 'orbit' ? t('ribbon.view3d.dragOrbit', 'Drag turns the board, right-drag pans · click: drag pans') : t('ribbon.view3d.dragPan', 'Drag pans, right-drag turns the board · click: drag turns')}
          >
            {ui.drag === 'orbit' ? <IconRotate360 size={16} /> : <IconHandStop size={16} />}
          </button>
          <button
            className={`board-netlines-toggle ${s3.parts !== 'solid' ? 'active' : ''}`}
            data-testid="board-3d-parts"
            aria-pressed={s3.parts !== 'solid'}
            onClick={() => view3dStore.setSettings({ parts: s3.parts === 'solid' ? 'ghost' : s3.parts === 'ghost' ? 'off' : 'solid' })}
            title={s3.parts === 'solid' ? t('ribbon.view3d.partsSolid', 'Parts solid · click: ghost them') : s3.parts === 'ghost' ? t('ribbon.view3d.partsGhost', 'Parts ghosted · click: hide them') : t('ribbon.view3d.partsHidden', 'Parts hidden · click: show them')}
          >
            {s3.parts === 'off' ? <IconCpuOff size={16} /> : <IconCpu size={16} style={s3.parts === 'ghost' ? { opacity: 0.45 } : undefined} />}
          </button>
          {/* the 2D ⋯ menu's Mirror — that menu is hidden in 3D, and the 3D view follows the tab's mirror */}
          <button
            className={`board-netlines-toggle ${ctx.thisTab.mirrored ? 'active' : ''}`}
            data-testid="board-3d-mirror"
            aria-pressed={ctx.thisTab.mirrored}
            onClick={() => { if (ctx.thisTab.mirrored) boardStore.clearMirror(); else boardStore.flipHorizontal(); }}
            title={ctx.thisTab.mirrored ? t('ribbon.view3d.mirrorOn', 'Mirrored · click: back to the board as made') : t('ribbon.view3d.mirrorOff', 'Mirror the board left to right ({key})', { key: formatShortcut('mirrorBoard') })}
          >
            <IconFlipVertical size={16} />
          </button>
          <button
            className={`board-netlines-toggle ${menu ? 'active' : ''}`}
            data-testid="board-3d-settings"
            aria-expanded={!!menu}
            onClick={e => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu(menu ? null : { x: r.left, y: r.bottom + 4 }); }}
            title={t('ribbon.view3d.settingsTitle', '3D view settings: selection colours, names, net lines, see-through, shadows')}
          >
            <IconAdjustments size={16} />
          </button>
          {menu && <View3DSettingsMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} tabId={ctx.tabId} />}
        </>
      )}
    </>
  );
}

const COLOUR_LABEL: Record<SelColour, MessageRef> = {
  cyan: msg('ribbon.view3d.colour.cyan', 'Cyan'),
  lime: msg('ribbon.view3d.colour.lime', 'Lime'),
  magenta: msg('ribbon.view3d.colour.magenta', 'Magenta'),
  orange: msg('ribbon.view3d.colour.orange', 'Orange'),
  violet: msg('ribbon.view3d.colour.violet', 'Violet'),
  white: msg('ribbon.view3d.colour.white', 'White'),
};

/** The 3D view's own settings, in the ribbon's menu style. Global and persisted:
 *  a colour that reads on one board reads on the next. */
function View3DSettingsMenu({ x, y, onClose, tabId }: { x: number; y: number; onClose: () => void; tabId?: number }) {
  const t = useT();
  use3d();
  const s = view3dStore.settings;
  const set = (p: Partial<View3DSettings>) => view3dStore.setSettings(p);
  const hex = (c: SelColour) => '#' + SEL_COLOURS[c].toString(16).padStart(6, '0');
  const colourRow = (key: 'netColour' | 'pinColour' | 'partColour', label: string, choices: SelColour[]): QuickMenuItem =>
    ({ kind: 'choice', label, value: s[key], testId: `view3d-${key}`, onChange: v => set({ [key]: v as SelColour }), options: choices.map(c => ({ value: c, label: t(COLOUR_LABEL[c]), swatch: hex(c) })) });
  // i18n: {v} is a number; keep the unit
  const pct = (v: number) => t('ribbon.view3d.percent', '{v} %', { v });
  // i18n: {v} is a number of pixels; keep the unit
  const px = (v: number) => t('ribbon.view3d.px', '{v} px', { v });
  const items: QuickMenuItem[] = [
    { kind: 'choice', label: /* i18n: render-quality preset chooser (Quality / Balanced / Fast) */ t('ribbon.view3d.quality', 'Quality'), value: s.quality, testId: 'view3d-quality', onChange: v => set({ quality: v as View3DQuality }), options: (Object.keys(QUALITY_PRESETS) as View3DQuality[]).map(q => ({ value: q, label: t(QUALITY_PRESETS[q].label), hint: t(QUALITY_PRESETS[q].hint) })) },
    { kind: 'sep' },
    // i18n: colour setting for the highlighted net
    colourRow('netColour', t('ribbon.view3d.litNet', 'Lit net'), ['cyan', 'magenta', 'lime', 'orange']),
    // i18n: colour setting for the pin that was clicked
    colourRow('pinColour', t('ribbon.view3d.pickedPin', 'Picked pin'), ['lime', 'cyan', 'white', 'orange']),
    colourRow('partColour', t('ribbon.view3d.selectedPart', 'Selected part'), ['violet', 'white', 'orange', 'magenta']),
    { kind: 'sep' },
    { kind: 'header', label: /* i18n: header of a list of check boxes: Show … part names, net names, shadows */ t('ribbon.view3d.show', 'Show') },
    { kind: 'check', label: t('ribbon.view3d.partNames', 'Part names'), checked: s.partNames, testId: 'view3d-partNames', onSelect: () => set({ partNames: !s.partNames }) },
    { kind: 'check', label: t('ribbon.view3d.netNames', 'Net names on pins (close up)'), checked: s.netNames, testId: 'view3d-netNames', onSelect: () => set({ netNames: !s.netNames }) },
    { kind: 'check', label: t('ribbon.view3d.seeThrough', 'Large parts see-through up close'), checked: s.seeThrough, testId: 'view3d-seeThrough', onSelect: () => set({ seeThrough: !s.seeThrough }) },
    { kind: 'check', label: t('ribbon.view3d.shadows', 'Shadows'), checked: s.shadows && QUALITY_PRESETS[s.quality].shadows, disabled: !QUALITY_PRESETS[s.quality].shadows, testId: 'view3d-shadows', onSelect: () => set({ shadows: !s.shadows }) },
    { kind: 'sep' },
    { kind: 'check', label: t('ribbon.view3d.copperLayers', 'Copper layers in the Layers-tab colours'), hint: t('ribbon.view3d.copperLayersHint', 'every layer as geometry; the outer faces keep their mask underneath'), checked: s.copperLayers, testId: 'view3d-copperLayers', onSelect: () => set({ copperLayers: !s.copperLayers }) },
    { kind: 'check', label: t('ribbon.view3d.xray', 'X-ray (see-through board)'), hint: t('ribbon.view3d.xrayHint', 'always on while the copper layers show'), checked: s.xray || s.copperLayers, disabled: s.copperLayers, testId: 'view3d-xray', onSelect: () => set({ xray: !s.xray }) },
    { kind: 'check', label: /* i18n: 3D menu check box: show the board's vias */ t('ribbon.view3d.vias', 'Vias'), hint: t('ribbon.view3d.viasHint', 'the lit net\'s vias always show'), checked: s.vias, testId: 'view3d-vias', onSelect: () => set({ vias: !s.vias }) },
    { kind: 'range', label: t('ribbon.view3d.viaSize', 'Via size'), value: Math.round(s.viaScale * 100), min: 25, max: 300, step: 25, format: pct, testId: 'view3d-viaScale', onChange: v => set({ viaScale: v / 100 }) },
    { kind: 'range', label: t('ribbon.view3d.viaOpacity', 'Via opacity'), value: Math.round(s.viaOpacity * 100), min: 5, max: 100, step: 5, format: pct, testId: 'view3d-viaOpacity', onChange: v => set({ viaOpacity: v / 100 }) },
    { kind: 'choice', label: /* i18n: surface look of the 3D board: tan, smoke, glass… */ t('ribbon.view3d.boardLook', 'Board look'), value: s.boardLook, testId: 'view3d-boardLook', disabled: !(s.copperLayers || s.xray), onChange: v => set({ boardLook: v as BoardLook }), options: (Object.keys(BOARD_LOOKS) as BoardLook[]).map(l => ({ value: l, label: t(BOARD_LOOKS[l]) })) },
    { kind: 'choice', label: /* i18n: menu header for the part-body options */ t('ribbon.view3d.parts', 'Parts'), value: s.parts, testId: 'view3d-parts', onChange: v => set({ parts: v as View3DSettings['parts'] }), options: [{ value: 'solid', label: /* i18n: how 3D part bodies are drawn: opaque */ t('ribbon.view3d.partsOption.solid', 'Solid') }, { value: 'ghost', label: /* i18n: how 3D part bodies are drawn: translucent */ t('ribbon.view3d.partsOption.ghost', 'Ghost'), hint: t('ribbon.view3d.partsOption.ghostHint', 'mostly transparent, so bodies do not mix with the copper') }, { value: 'off', label: /* i18n: how 3D part bodies are drawn: not at all */ t('ribbon.view3d.partsOption.hidden', 'Hidden') }] },
    { kind: 'range', label: /* i18n: how strongly the copper layers other than the one picked in the Layers tab are dimmed */ t('ribbon.view3d.layerDim', 'Unselected layers'), value: Math.round(s.layerDim * 100), min: 2, max: 100, step: 2, format: pct, testId: 'view3d-layerDim', onChange: v => set({ layerDim: v / 100 }) },
    { kind: 'range', label: /* i18n: opacity of the copper pours (filled copper areas) in 3D */ t('ribbon.view3d.pourOpacity', 'Pour opacity'), value: Math.round(s.pourOpacity * 100), min: 0, max: 100, step: 5, format: pct, testId: 'view3d-pourOpacity', onChange: v => set({ pourOpacity: v / 100 }) },
    { kind: 'check', label: t('ribbon.view3d.litViasOnly', 'Only the lit net\'s vias'), hint: t('ribbon.view3d.litViasOnlyHint', 'while a net is lit, the other vias hide'), checked: s.litViasOnly, testId: 'view3d-litViasOnly', onSelect: () => set({ litViasOnly: !s.litViasOnly }) },
    { kind: 'range', label: /* i18n: pull the copper layers apart vertically, like an exploded-view drawing */ t('ribbon.view3d.explode', 'Explode layers'), value: Math.round(s.explode * 100), min: 0, max: 100, step: 5, format: pct, testId: 'view3d-explode', onChange: v => set({ explode: v / 100 }) },
    { kind: 'sep' },
    { kind: 'range', label: /* i18n: size of the dots marking pins in the 3D view */ t('ribbon.view3d.markerSize', 'Marker size'), value: s.markerPx, min: 6, max: 40, step: 1, format: px, testId: 'view3d-markerPx', onChange: v => set({ markerPx: v }) },
    { kind: 'range', label: /* i18n: line width of the selected part's outline */ t('ribbon.view3d.outlineWidth', 'Outline width'), value: s.outlinePx, min: 1, max: 8, step: 0.5, format: px, testId: 'view3d-outlinePx', onChange: v => set({ outlinePx: v }) },
    { kind: 'sep' },
    // i18n: camera preset: looking at the board almost from its edge, so the layer stack shows
    { label: t('ribbon.view3d.edgeOn', 'Edge-on view'), hint: t('ribbon.view3d.edgeOnHint', 'the stack from the side; Explode pulls the layers apart'), testId: 'view3d-edge', onSelect: () => { if (tabId != null) view3dStore.setPreset(tabId, 'edge'); onClose(); } },
    { label: t('ribbon.view3d.reset', 'Reset to defaults'), testId: 'view3d-reset', onSelect: () => view3dStore.resetSettings() },
  ];
  return <QuickMenu x={x} y={y} onClose={onClose} ariaLabel={t('ribbon.view3d.settingsLabel', '3D view settings')} testId="view3d-settings-menu" items={items} />;
}

/** The Side switch in 3D: which way the camera looks — angled, at the top, at the bottom. */
export function View3DSideSwitch({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  use3d();
  const preset = view3dStore.uiOf(ctx.tabId).preset;
  const btn = (p: 'iso' | 'top' | 'bottom', label: string, Icon: typeof IconStackFront, title: string) => (
    <button type="button" className={`overlay-seg-btn${preset === p ? ' active' : ''}`} data-testid={`board-3d-${p}`} aria-pressed={preset === p} title={title} onClick={() => view3dStore.setPreset(ctx.tabId, p)}>
      <Icon size={15} stroke={1.9} /><span className="overlay-seg-lbl">{label}</span>
    </button>
  );
  return (
    <div className="overlay-seg" role="group" aria-label={/* i18n: menu header for the camera presets */ t('ribbon.view3d.camera', '3D camera')} data-testid="side-switch-3d">
      {/* i18n: camera preset: looking at the board from an angle, not straight down */}
      {btn('iso', t('ribbon.view3d.angled', 'Angled'), IconView360, t('ribbon.view3d.angledTitle', 'Angled view'))}
      {btn('top', t('ribbon.side.top', 'Top'), IconStackFront, t('ribbon.view3d.lookTop', 'Look at the top side'))}
      {btn('bottom', t('ribbon.side.bottom', 'Bottom'), IconStackBack, t('ribbon.view3d.lookBottom', 'Look at the bottom side'))}
    </div>
  );
}

/** Fit in 3D: the whole board in view, keeping the angle. */
export function View3DFitButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  return (
    <button className="board-netlines-toggle" data-testid="board-3d-fit" onClick={() => view3dStore.handle(ctx.tabId)?.fit()} title={t('ribbon.view3d.fit', 'Fit the board · 0')}>
      <IconFocusCentered size={16} />
    </button>
  );
}
