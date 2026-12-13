/**
 * The board transforms that moved down from the app toolbar in v0.39:
 * Butterfly (both sides side by side), rotate left / right, PCB traces, and
 * the ⋯ menu for the rarer one-shot transforms (180°, mirror) and the
 * flip-axis preference. Every action is the same boardStore call the toolbar
 * made; only the button's home changed.
 */
import { useCallback, useState } from 'react';
import { IconFlipHorizontal, IconRotate, IconRotateClockwise, IconRoute, IconRouteAltLeft, IconDots, IconArrowsVertical, IconArrowsHorizontal } from '@tabler/icons-react';
import { boardStore } from '../../../store/board-store';
import { formatShortcut } from '../../../store/keyboard-shortcuts';
import { QuickMenu } from '../../QuickMenu';
import type { SlotCtx } from '../slot-ctx';
import { useT } from '../../../i18n/react';

export function ButterflyButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  // Every format: on a layered board the renderer hides the copper while the
  // two sides are laid out flat (the store says so in a toast).
  const on = ctx.thisTab.butterfly;
  return (
    <button
      type="button"
      className={`board-netlines-toggle${on ? ' active' : ''}`}
      data-testid="butterfly-btn"
      aria-pressed={on}
      title={t('ribbon.butterfly.title', 'Butterfly · both sides side by side')}
      onClick={() => boardStore.toggleButterfly()}
    >
      <IconFlipHorizontal size={16} />
    </button>
  );
}

export function RotateCcwButton() {
  const t = useT();
  return (
    <button type="button" className="board-netlines-toggle" data-testid="rotate-ccw"
      title={t('ribbon.rotate.left', 'Rotate left 90° ({key})', { key: formatShortcut('rotateCCW') })} onClick={() => boardStore.rotateCCW()}>
      <IconRotate size={16} />
    </button>
  );
}

export function RotateCwButton() {
  const t = useT();
  return (
    <button type="button" className="board-netlines-toggle" data-testid="rotate-cw"
      title={t('ribbon.rotate.right', 'Rotate right 90° ({key})', { key: formatShortcut('rotateCW') })} onClick={() => boardStore.rotateCW()}>
      <IconRotateClockwise size={16} />
    </button>
  );
}

export function TracesButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const tab = ctx.thisTab;
  // Only formats that carry copper, and not layered ones (the Layers panel owns those).
  if (!tab.hasTraces || tab.hasLayers) return null;
  // Butterfly hides the copper regardless of this toggle; show that instead
  // of a lit button whose traces are not there.
  if (tab.butterfly) {
    return (
      <button type="button" className="board-netlines-toggle" data-testid="traces-btn" disabled
        aria-pressed={false} title={t('ribbon.traces.hiddenByButterfly', 'PCB traces are hidden while Butterfly is on')}>
        <IconRoute size={16} />
      </button>
    );
  }
  return (
    <button
      type="button"
      className={`board-netlines-toggle${tab.showTraces ? ' active' : ''}`}
      data-testid="traces-btn"
      aria-pressed={tab.showTraces}
      title={tab.showTraces ? t('ribbon.traces.shown', 'PCB traces: shown') : t('ribbon.traces.hidden', 'PCB traces: hidden')}
      onClick={() => boardStore.toggleTraces()}
    >
      <IconRoute size={16} />
    </button>
  );
}

/** Route view: hide every trace, via and pour except the lit net's route —
 *  its own copper plus unnamed segments joined to it through vias. Every
 *  format with traces, layered or not. */
export function TraceSoloButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const tab = ctx.thisTab;
  if (!tab.hasCopper) return null;
  const on = tab.traceSolo, dim = tab.traceSoloDim;
  return (
    <button
      type="button"
      className={`board-netlines-toggle${on ? ' active' : ''}`}
      data-testid="trace-solo-btn"
      data-mode={!on ? 'off' : dim ? 'dim' : 'only'}
      aria-pressed={on}
      disabled={tab.butterfly}
      title={tab.butterfly
        ? t('ribbon.traces.hiddenByButterfly', 'PCB traces are hidden while Butterfly is on')
        : !on ? t('ribbon.traceSolo.off', 'Route only: off · show only the selected net\'s copper')
        : dim ? t('ribbon.traceSolo.dim', 'Route only: the rest dimmed · click: off')
        : t('ribbon.traceSolo.only', 'Route only: on · only the selected net\'s traces, vias and pours · click: keep the rest, dimmed')}
      onClick={() => boardStore.toggleTraceSolo()}
    >
      <IconRouteAltLeft size={16} style={dim ? { opacity: 0.6 } : undefined} />
    </button>
  );
}

export function TransformMenuButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const tab = ctx.thisTab;
  // The flip-axis label describes the SCREEN direction. Under 90°/270°
  // rotation board X↔screen Y, so invert to match what the user sees.
  const screenVertical = screenFlipVertical(tab);
  return (
    <>
      <button
        type="button"
        className={`board-netlines-toggle${menu ? ' active' : ''}`}
        data-testid="transform-menu"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        title={t('ribbon.transform.title', 'More transforms: 180°, mirror, flip axis')}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setMenu(menu ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        <IconDots size={16} />
      </button>
      {menu && (
        <QuickMenu
          x={menu.x}
          y={menu.y}
          onClose={close}
          ariaLabel={t('ribbon.transform.label', 'More transforms')}
          testId="transform-menu-popup"
          items={[
            { kind: 'header', label: /* i18n: menu header: rotate / mirror / flip options */ t('ribbon.transform.header', 'Transform') },
            { label: t('ribbon.transform.rotate180', 'Rotate 180°'), testId: 'transform-rotate-180', onSelect: () => boardStore.rotate180() },
            { label: t('ribbon.transform.mirrorH', 'Mirror horizontally'), testId: 'transform-mirror-h', hint: formatShortcut('mirrorBoard'), onSelect: () => boardStore.flipHorizontal() },
            { label: t('ribbon.transform.mirrorV', 'Mirror vertically'), testId: 'transform-mirror-v', onSelect: () => boardStore.flipVertical() },
            { kind: 'sep' },
            { kind: 'header', label: /* i18n: around which axis the board turns when flipped to its other side */ t('ribbon.transform.flipAxis', 'Flip axis') },
            { kind: 'check', label: /* i18n: the flip axis: the board turns over around a vertical line */ t('ribbon.transform.vertical', 'Vertical'), checked: screenVertical, testId: 'transform-flip-vertical',
              onSelect: () => { if (!screenVertical) boardStore.toggleFlipAxis(); } },
            { kind: 'check', label: /* i18n: the flip axis: the board turns over around a horizontal line */ t('ribbon.transform.horizontal', 'Horizontal'), checked: !screenVertical, testId: 'transform-flip-horizontal',
              onSelect: () => { if (screenVertical) boardStore.toggleFlipAxis(); } },
          ]}
        />
      )}
    </>
  );
}

/** The screen direction the board turns over on, as the user sees it. Under
 *  90°/270° board X is screen Y, so the stored axis reads the other way. */
function screenFlipVertical(tab: SlotCtx['thisTab']): boolean {
  const axesSwapped = Math.round(tab.rotation / 90) % 2 === 1;
  return (tab.flipAxis === 'x') !== axesSwapped;
}

/** One-click flip-axis toggle, drawn between Top and Bottom inside the Side
 *  switch (the ⋯ menu has the same choice). The icon shows the current axis:
 *  ⇅ the board turns over top to bottom, ⇄ left to right. */
export function FlipAxisButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const vertical = screenFlipVertical(ctx.thisTab);
  const Icon = vertical ? IconArrowsVertical : IconArrowsHorizontal;
  return (
    <button
      type="button"
      className="overlay-seg-btn overlay-seg-axis"
      data-testid="flip-axis-btn"
      data-axis={vertical ? 'vertical' : 'horizontal'}
      title={vertical
        ? t('ribbon.flipAxis.vertical', 'Flip axis: vertical — click for horizontal')
        : t('ribbon.flipAxis.horizontal', 'Flip axis: horizontal — click for vertical')}
      onClick={() => boardStore.toggleFlipAxis()}
    >
      <Icon size={16} />
    </button>
  );
}
