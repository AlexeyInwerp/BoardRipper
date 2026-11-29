import { IconTooltip } from '@tabler/icons-react';
import { boardStore } from '../../../store/board-store';
import type { SlotCtx } from '../slot-ctx';
import { useT } from '../../../i18n/react';

export function HoverInfoButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const { showHoverInfo } = ctx.thisTab;
  return (
    <button
      className={`board-netlines-toggle ${showHoverInfo ? 'active' : ''}`}
      onClick={() => boardStore.toggleHoverInfo()}
      title={showHoverInfo ? t('ribbon.hoverInfo.on', 'Hover info: ON') : t('ribbon.hoverInfo.off', 'Hover info: OFF')}
    >
      <IconTooltip size={16} />
    </button>
  );
}
