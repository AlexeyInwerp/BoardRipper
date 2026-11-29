import { IconObjectScan } from '@tabler/icons-react';
import type { SlotCtx } from '../slot-ctx';
import { useT } from '../../../i18n/react';

export function FitBoardButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  return (
    <button
      className="board-netlines-toggle"
      onClick={() => { const r = ctx.rendererRef.current; if (!r) return; r.fitToBoard(); r.noteFitViewpoint(); }}
      title={t('ribbon.fit.title', 'Zoom to fit board')}
    >
      <IconObjectScan size={16} />
    </button>
  );
}
