import { reasonOf } from '../editor/suggested';
import { useT } from '../i18n/react';

/** The small "?" after a net name that is a suggestion, not certain. */
export function SuggestedMark({ why }: { why: string | undefined }) {
  const t = useT();
  if (!why) return null;
  const reason = reasonOf(why);
  return (
    <span className="suggested-mark" data-testid="suggested-mark"
      title={reason ? t('sidebar.info.suggested.why', 'Suggested name, not certain: {why}', { why: reason }) : t('sidebar.info.suggested.title', 'Suggested name, not certain')}>?</span>
  );
}
