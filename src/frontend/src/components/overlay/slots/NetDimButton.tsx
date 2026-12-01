import { IconBulb, IconBulbFilled, IconBulbOff } from '@tabler/icons-react';
import { boardStore } from '../../../store/board-store';
import type { SlotCtx } from '../slot-ctx';
import { msg } from '../../../i18n';
import { useT } from '../../../i18n/react';

const MODE_INFO = {
  off:       { icon: IconBulbOff,    title: /* i18n: 'dim' = darken everything except the selection */ msg('ribbon.dim.off', 'Selection dimming: OFF (click for dim)') },
  dim:       { icon: IconBulb,       title: msg('ribbon.dim.on', 'Selection dimming: ON (click for darklight)') },
  darklight: { icon: IconBulbFilled, title: msg('ribbon.dim.darklight', 'Darklight: spotlight around selected (click to turn off)') },
} as const;

export function NetDimButton({ ctx }: { ctx: SlotCtx }) {
  const t = useT();
  const { dimMode } = ctx.thisTab;
  const info = MODE_INFO[dimMode];
  const Icon = info.icon;
  return (
    <button
      className={`board-netlines-toggle ${dimMode !== 'off' ? 'active' : ''}`}
      onClick={() => boardStore.cycleDimMode()}
      title={t(info.title)}
    >
      <Icon size={16} />
    </button>
  );
}
