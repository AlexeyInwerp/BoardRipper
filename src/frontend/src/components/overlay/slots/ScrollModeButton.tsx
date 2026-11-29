import { IconHandMove, IconZoomIn } from '@tabler/icons-react';
import { useT } from '../../../i18n/react';
import { invertScrollBindings, scrollSwapTooltip } from '../../../store/scroll-mode';
import type { SlotCtx } from '../slot-ctx';

export function ScrollModeButton({ ctx }: { ctx: SlotCtx }) {
  useT(); // subscribes: the title text below is built by a store helper that calls t()
  return (
    <button
      className="board-netlines-toggle"
      onClick={invertScrollBindings}
      title={scrollSwapTooltip('board')}
    >
      {ctx.bareAction === 'pan' ? <IconHandMove size={16} /> : <IconZoomIn size={16} />}
    </button>
  );
}
