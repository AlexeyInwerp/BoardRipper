import { boardStore } from '../../../store/board-store';
import type { SlotCtx } from '../slot-ctx';
import { useT } from '../../../i18n/react';

export function PdfFollowButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const { followPdf, pdfFileNames } = ctx.thisTab;
  return (
    <button
      className={`board-netlines-toggle ${followPdf ? 'active' : ''}`}
      onClick={() => boardStore.toggleFollowPdf()}
      disabled={pdfFileNames.length === 0}
      title={pdfFileNames.length === 0
        ? t('ribbon.pdfFollow.needsPdf', "PDF follow needs a linked PDF — use the ∞ button on this board's tab (or the PDF toolbar) to link one")
        : followPdf ? t('ribbon.pdfFollow.on', 'PDF follow: ON') : t('ribbon.pdfFollow.off', 'PDF follow: OFF')}
    >
      ⇶
    </button>
  );
}
