import { useEffect, useState } from 'react';
import { shortcuts, formatShortcut, CATEGORY_LABELS, CATEGORY_ORDER } from '../store/keyboard-shortcuts';
import { useT } from '../i18n/react';

/**
 * Press `?` (Shift+/) anywhere outside a text field to toggle a keyboard-
 * shortcut cheat sheet — the registry is otherwise only visible on the empty
 * home screen, unreachable once a board is open. Esc or outside-click closes.
 */
export function ShortcutsOverlay() {
  const [open, setOpen] = useState(false);
  const t = useT();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) { setOpen(false); return; }
      if (e.key !== '?') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      setOpen(v => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  return (
    <div className="shortcuts-overlay-backdrop" onClick={() => setOpen(false)}>
      <div className="shortcuts-overlay" role="dialog" aria-label={t('shortcuts.title', 'Keyboard shortcuts')} onClick={e => e.stopPropagation()}>
        <div className="shortcuts-overlay-header">
          <span>{t('shortcuts.title', 'Keyboard shortcuts')}</span>
          <button className="shortcuts-overlay-close" onClick={() => setOpen(false)} aria-label={/* i18n: close button of a dialog */ t('common.close', 'Close')}>✕</button>
        </div>
        <div className="home-shortcut-grid">
          {CATEGORY_ORDER.map(cat => {
            const items = shortcuts.filter(s => s.category === cat && !s.hideInList);
            if (items.length === 0) return null;
            return (
              <div key={cat} className="home-shortcut-col">
                <h3 className="home-shortcut-category">{t(CATEGORY_LABELS[cat])}</h3>
                <ul className="home-shortcut-list">
                  {items.map(s => (
                    <li key={s.id} className="home-shortcut-row">
                      <span className="home-shortcut-label">{t(s.label)}</span>
                      <kbd className="home-shortcut-key">{formatShortcut(s.id)}</kbd>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
