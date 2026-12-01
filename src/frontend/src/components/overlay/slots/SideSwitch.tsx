/**
 * Side — the control a repair session touches most, so it leads the ribbon
 * and keeps its words. Click to show a side; Shift-click for both. The
 * keyboard's flip shortcut (hold to peek) is unchanged and named in the tip.
 * Moved down from the app toolbar in v0.39; behaviour identical.
 */
import { IconStackFront, IconStackBack } from '@tabler/icons-react';
import { boardStore } from '../../../store/board-store';
import { formatShortcut } from '../../../store/keyboard-shortcuts';
import type { SlotCtx } from '../slot-ctx';
import { useRenderSettings } from '../../../hooks/useRenderSettings';
import { FlipAxisButton } from './TransformButtons';
import { useT } from '../../../i18n/react';

export function SideSwitch({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const tab = ctx.thisTab;
  // The store tracks the file's side='top' layer; on files whose primary
  // side is the bottom the labels swap so "Top" means what the user sees.
  const uiTop    = tab.primarySide === 'bottom' ? tab.showBottom : tab.showTop;
  const uiBottom = tab.primarySide === 'bottom' ? tab.showTop    : tab.showBottom;
  const key = formatShortcut('flipBoard');
  // The flip-axis toggle sits between the halves while its slot is on.
  const showAxis = useRenderSettings().overlayLayout.some(s => s.id === 'sideFlipAxis' && s.visible);
  return (
    <div className="overlay-seg" role="group" aria-label={/* i18n: accessible name of the Top/Bottom switch */ t('ribbon.side.label', 'Board side')} data-testid="side-switch">
      <button
        type="button"
        className={`overlay-seg-btn${uiTop ? ' active' : ''}`}
        data-testid="side-top"
        aria-pressed={uiTop}
        title={t('ribbon.side.topTitle', 'Top side · {key} flips · hold it to peek · Shift-click for both sides', { key })}
        onClick={(e) => boardStore.selectTop(e.shiftKey)}
      >
        <IconStackFront size={15} stroke={1.9} /><span className="overlay-seg-lbl">{/* i18n: the side of the board — components side; one word on a segmented Top/Bottom switch */ t('ribbon.side.top', 'Top')}</span>
      </button>
      {showAxis && <FlipAxisButton ctx={ctx} />}
      <button
        type="button"
        className={`overlay-seg-btn${uiBottom ? ' active' : ''}`}
        data-testid="side-bottom"
        aria-pressed={uiBottom}
        title={t('ribbon.side.bottomTitle', 'Bottom side · {key} flips · hold it to peek · Shift-click for both sides', { key })}
        onClick={(e) => boardStore.selectBottom(e.shiftKey)}
      >
        <IconStackBack size={15} stroke={1.9} /><span className="overlay-seg-lbl">{/* i18n: the other side of the board — solder side; one word on a segmented Top/Bottom switch */ t('ribbon.side.bottom', 'Bottom')}</span>
      </button>
    </div>
  );
}
