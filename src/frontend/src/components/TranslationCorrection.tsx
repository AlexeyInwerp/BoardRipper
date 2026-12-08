/**
 * "Correct this translation" — the right-click item and the dialog.
 *
 * While the interface is not English and the session has had a board or PDF
 * open, a right-click on translated text (a label, a button, a tooltip's
 * owner) offers "Correct this translation". Elements with a right-click menu
 * of their own (the board canvas, the ribbon, the minimap) keep theirs: an
 * event something else already handled is left alone, and the dialog has a
 * search for any text on screen, reached from Settings ▸ Language too.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { QuickMenu } from './QuickMenu';
import { useT, useLanguage } from '../i18n/react';
import { LANGUAGES, catalogText, renderedMessages, type RenderedMessage } from '../i18n';
import {
  contributeAvailable, messageAt, sendCorrection, checkCorrection, contributorName, sentCount,
} from '../i18n/contribute';
import notes from '../i18n/locales/en.notes.json';
import { boardStore } from '../store/board-store';
import { Emitter } from '../store/emitter';

// one tiny store so Settings can open the dialog too
class CorrectionStore extends Emitter {
  open: { msg: RenderedMessage | null; shown: string } | null = null;
  show(msg: RenderedMessage | null, shown = '') { this.open = { msg, shown }; this.notify(); }
  close() { this.open = null; this.notify(); }
}
export const correctionStore = new CorrectionStore();
/** Open the dialog on its search, from Settings ▸ Language. */
export function openCorrectionSearch(): void { correctionStore.show(null); }

const NOTES = notes as Record<string, string>;

export function TranslationCorrection() {
  const t = useT();
  const lang = useLanguage();
  const [menu, setMenu] = useState<{ x: number; y: number; msg: RenderedMessage; shown: string } | null>(null);
  const [, force] = useState(0);
  useEffect(() => correctionStore.subscribe(() => force(n => n + 1)), []);

  useEffect(() => {
    // The app blocks the browser's own menu everywhere, so a handled event cannot be told
    // from an unhandled one by defaultPrevented. Instead: wait one frame, and open only if
    // no menu of the app's own (ribbon, rail, minimap, board or PDF menu) opened for it.
    const OWN_MENUS = '.quick-menu, .context-menu, [role="menu"]';
    const onContext = (e: MouseEvent) => {
      if (!contributeAvailable()) return;
      const target = e.target as Element | null;
      if (!target || target.closest('canvas, input, textarea, [contenteditable="true"], .tc-dialog, ' + OWN_MENUS)) return;
      const found = messageAt(target);
      if (!found) return;
      const before = document.querySelectorAll(OWN_MENUS).length;
      const x = e.clientX, y = e.clientY;
      requestAnimationFrame(() => {
        if (document.querySelectorAll(OWN_MENUS).length > before) return;
        setMenu({ x, y, msg: found, shown: found.shown });
      });
    };
    window.addEventListener('contextmenu', onContext);
    return () => window.removeEventListener('contextmenu', onContext);
  }, [lang]);

  const open = correctionStore.open;
  return (
    <>
      {menu && (
        <QuickMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          ariaLabel={t('correct.menuLabel', 'Translation')}
          testId="correct-menu"
          items={[
            { label: t('correct.menuItem', 'Correct this translation…'), testId: 'correct-menu-item', onSelect: () => { const m = menu; setMenu(null); correctionStore.show(m.msg, m.shown); } },
            { label: t('correct.menuSearch', 'Correct another text…'), onSelect: () => { setMenu(null); correctionStore.show(null); } },
          ]}
        />
      )}
      {open && <CorrectionDialog key={open.msg?.key ?? 'search'} initial={open.msg} onClose={() => correctionStore.close()} />}
    </>
  );
}

function CorrectionDialog({ initial, onClose }: { initial: RenderedMessage | null; onClose: () => void }) {
  const t = useT();
  const lang = useLanguage();
  const [msg, setMsg] = useState<RenderedMessage | null>(initial);
  const [query, setQuery] = useState('');
  const current = msg ? catalogText(msg.key, msg.en) : '';
  const [text, setText] = useState(current);
  const [by, setBy] = useState(contributorName());
  const [state, setState] = useState<{ kind: 'idle' | 'sending' } | { kind: 'error'; message: string }>({ kind: 'idle' });
  const areaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setText(current); }, [msg?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (msg) areaRef.current?.focus(); }, [msg]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (msg || q.length < 2) return [];
    return renderedMessages().filter(m => m.text.toLowerCase().includes(q) || m.en.toLowerCase().includes(q)).slice(0, 30);
  }, [query, msg]);

  const langName = LANGUAGES.find(l => l.id === lang)?.name ?? lang;
  const problem = msg ? checkCorrection(msg.en, text, current) : 'empty';
  const problemText = problem === 'placeholders' ? t('correct.problem.placeholders', 'Keep every {braced} name of the original exactly as it is.', { braced: '{…}' })
    : problem === 'link' ? t('correct.problem.link', 'No links or markup, please.')
    : null;

  const send = async () => {
    if (!msg || problem) return;
    setState({ kind: 'sending' });
    const res = await sendCorrection({ lang, key: msg.key, text: text.trim(), shown: current, by: by.trim() });
    if (res === 'sent' || res === 'duplicate' || res === 'queued') {
      const n = sentCount();
      boardStore.addToast(
        res === 'queued' ? t('correct.toast.queued', 'Saved — it will be sent when the connection is back. Thank you!')
          : t('correct.toast.sent', '{n, plural, one {Thank you — your first correction is on its way to review.} other {Thank you — that is # corrections from you so far.}}', { n }),
        'info', undefined, 5000);
      onClose();
    } else setState({ kind: 'error', message: res.error });
  };

  return (
    <div className="tc-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="tc-dialog" role="dialog" aria-label={t('correct.title', 'Correct a translation')} data-testid="correct-dialog">
        <div className="tc-head">
          <h2>{t('correct.title', 'Correct a translation')}</h2>
          <button type="button" className="tc-close" onClick={onClose} aria-label={t('common.close', 'Close')}>✕</button>
        </div>
        {!msg ? (
          <>
            <p className="tc-hint">{t('correct.searchHint', 'Find the text you want to correct — as it reads on screen now, or in English.')}</p>
            <input className="tc-search" autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder={t('correct.searchPlaceholder', 'Search the texts on screen…')} data-testid="correct-search" />
            <ul className="tc-hits">
              {hits.map(h => (
                <li key={h.key}><button type="button" onClick={() => setMsg(h)}><span className="tc-hit-text">{h.text}</span><span className="tc-hit-en" translate="no">{h.en}</span></button></li>
              ))}
              {query.trim().length >= 2 && hits.length === 0 && <li className="tc-none">{t('correct.noHits', 'Nothing on screen matches. Open the place where the text appears, then search again.')}</li>}
            </ul>
          </>
        ) : (
          <>
            {NOTES[msg.key] && <p className="tc-note" translate="no">{NOTES[msg.key]}</p>}
            <div className="tc-field"><span className="tc-label">{t('correct.english', 'English original')}</span><div className="tc-en" translate="no">{msg.en}</div></div>
            <div className="tc-field"><span className="tc-label">{t('correct.current', 'Now in {language}', { language: langName })}</span><div className="tc-current">{current}</div></div>
            <label className="tc-field"><span className="tc-label">{t('correct.better', 'Better wording')}</span>
              <textarea ref={areaRef} value={text} onChange={e => { setText(e.target.value); setState({ kind: 'idle' }); }} rows={Math.min(8, Math.max(2, Math.ceil(text.length / 60)))} data-testid="correct-text" />
            </label>
            {problemText && <p className="tc-problem">{problemText}</p>}
            <label className="tc-field tc-name"><span className="tc-label">{t('correct.name', 'Your name or nickname (optional, shown in the credits)')}</span>
              <input value={by} maxLength={40} onChange={e => setBy(e.target.value)} />
            </label>
            {state.kind === 'error' && <p className="tc-problem">{t('correct.failed', 'Not accepted: {reason}', { reason: state.message })}</p>}
            <div className="tc-actions">
              <span className="tc-privacy">{t('correct.privacy', 'Sends this text, the original and your name to the BoardRipper maintainer for review. Nothing else from your board leaves this machine.')}</span>
              <button type="button" onClick={() => setMsg(null)} className="tc-secondary" hidden={!!initial}>{t('correct.back', 'Back')}</button>
              <button type="button" className="tc-primary" disabled={!!problem || state.kind === 'sending'} onClick={send} data-testid="correct-send">
                {state.kind === 'sending' ? t('correct.sending', 'Sending…') : t('correct.send', 'Send correction')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
