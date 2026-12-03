/**
 * PdfNightMenu — the PDF toolbar's night-mode control (issue #41).
 *
 * The ◐ button opens a menu on click, like the wand beside it: Off, the three
 * styles — invert, dark paper with colours kept, or custom colours — the exact
 * paper and ink colours for custom, and the controls for coloured lines. The
 * button is lit while night mode is on. State is global and persisted in
 * `store/pdf-night-store.ts`.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconChevronDown } from '@tabler/icons-react';
import { pdfNightStore, usePdfNight, type NightStyle } from '../store/pdf-night-store';
import { msg, type MessageRef } from '../i18n';
import { useT } from '../i18n/react';
import './PdfFilterMenu.css';

const STYLES: { style: NightStyle; label: MessageRef; hint: MessageRef }[] = [
  // i18n: PDF night-mode style — dark background, coloured lines keep their hue
  { style: 'dark', label: msg('pdf.night.style.dark', 'Dark paper, keep colours'), hint: msg('pdf.night.style.darkHint', 'Black background; red and blue lines stay red and blue, lighter') },
  // i18n: PDF night-mode style — every colour inverted
  { style: 'invert', label: msg('pdf.night.style.invert', 'Invert colours'), hint: msg('pdf.night.style.invertHint', 'Every colour flipped (red turns cyan)') },
  // i18n: PDF night-mode style — user-chosen paper and ink colours
  { style: 'custom', label: msg('pdf.night.style.custom', 'Custom colours'), hint: msg('pdf.night.style.customHint', 'Choose the exact background and text colour') },
];

/** The style named in the button's tooltip: "PDF colours: {style}". */
const STYLE_TITLE: Record<NightStyle, MessageRef> = {
  // i18n: lower-case, follows "PDF colours:" in a tooltip
  dark: msg('pdf.night.title.dark', 'dark paper, colours kept'),
  // i18n: lower-case, follows "PDF colours:" in a tooltip
  invert: msg('pdf.night.title.invert', 'invert colours'),
  // i18n: lower-case, follows "PDF colours:" in a tooltip
  custom: msg('pdf.night.title.custom', 'custom colours'),
};

export function PdfNightMenu() {
  const t = useT();
  const s = usePdfNight();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // The document the button lives in: a panel popped out into its own window
  // must open, dismiss and clamp its menu there, not in the main window.
  const [doc, setDoc] = useState<Document>(document);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const win = doc.defaultView ?? window;
    doc.addEventListener('pointerdown', onDown, true);
    doc.addEventListener('keydown', onKey);
    win.addEventListener('resize', close);
    return () => {
      doc.removeEventListener('pointerdown', onDown, true);
      doc.removeEventListener('keydown', onKey);
      win.removeEventListener('resize', close);
    };
  }, [open, close, doc]);

  // Anchor under the button group, right-aligned, clamped to the viewport.
  useLayoutEffect(() => {
    if (!open) return;
    const b = btnRef.current?.getBoundingClientRect();
    const el = menuRef.current;
    if (!b || !el) return;
    const r = el.getBoundingClientRect();
    const win = doc.defaultView ?? window;
    el.style.left = `${Math.max(4, Math.min(b.right - r.width, win.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(b.bottom + 4, win.innerHeight - r.height - 4))}px`;
  }, [open, s.style, doc]);

  const customOn = s.on && s.style === 'custom';

  return (
    <div className="pdf-corrector-wrapper">
      <button
        ref={btnRef}
        type="button"
        className={`pdf-toolbar-btn pdf-corrector-btn pdf-filter-btn pdf-night-btn${s.on ? ' active' : ''}${open ? ' open' : ''}`}
        data-testid="pdf-night-btn"
        data-night-style={s.style}
        aria-haspopup="menu"
        aria-expanded={open}
        title={s.on ? t('pdf.night.buttonTitleOn', 'PDF colours: {style}', { style: t(STYLE_TITLE[s.style]) }) : t('pdf.night.buttonTitle', 'PDF colours')}
        onClick={e => { setDoc(e.currentTarget.ownerDocument); setOpen(v => !v); }}
      >
        <span aria-hidden="true">&#x25D0;</span>
        <IconChevronDown size={10} className="pdf-filter-caret" />
      </button>
      {open && createPortal(
        <div ref={menuRef} className="quick-menu pdf-filter-menu pdf-night-menu" role="menu" aria-label={t('pdf.night.menuLabel', 'PDF colours')} data-testid="pdf-night-menu">
          <div className="quick-menu-header">{/* i18n: menu header; the setting applies to every open PDF */ t('pdf.night.header', 'PDF colours · all PDFs')}</div>
          <button type="button" role="menuitemradio" aria-checked={!s.on} data-testid="pdf-night-off"
                  onClick={() => { pdfNightStore.setOn(false); close(); }}>
            <span className="quick-menu-tick">{!s.on ? '✓' : ''}</span>
            {/* i18n: night mode off — the PDF shown as printed */ t('pdf.night.off', 'Off')}
          </button>
          {STYLES.map(({ style, label, hint }) => {
            const checked = s.on && s.style === style;
            return (
              <button key={style} type="button" role="menuitemradio" aria-checked={checked}
                      data-testid={`pdf-night-${style}`} title={t(hint)}
                      onClick={() => pdfNightStore.setStyle(style)}>
                <span className="quick-menu-tick">{checked ? '✓' : ''}</span>
                {t(label)}
              </button>
            );
          })}
          <div className={`pdf-night-colors${customOn ? '' : ' off'}`}>
            <label>
              <input type="color" data-testid="pdf-night-bg" value={s.bg}
                     onChange={e => { pdfNightStore.setColors({ bg: e.target.value }); pdfNightStore.setStyle('custom'); }} />
              {/* i18n: colour picker — the paper colour of the PDF */ t('pdf.night.background', 'Background')}
            </label>
            <label>
              <input type="color" data-testid="pdf-night-fg" value={s.fg}
                     onChange={e => { pdfNightStore.setColors({ fg: e.target.value }); pdfNightStore.setStyle('custom'); }} />
              {/* i18n: colour picker — the ink colour of text and lines */ t('pdf.night.textAndLines', 'Text and lines')}
            </label>
          </div>
          <div className="quick-menu-sep" role="separator" />
          <div className="quick-menu-header">{t('pdf.night.colouredHeader', 'Coloured text and lines')}</div>
          <div className={`pdf-night-sliders${s.on ? '' : ' off'}`}>
            <label title={t('pdf.night.colourHint', '0 % turns every coloured line into a shade of the text colour')}>
              <span>{/* i18n: saturation slider label */ t('pdf.night.colour', 'Colour')}</span>
              <input type="range" min={0} max={200} step={5} value={s.colour} data-testid="pdf-night-colour"
                     onChange={e => pdfNightStore.setColour(Number(e.target.value))} />
              <span className="pdf-night-val" translate="no">{s.colour === 0 ? /* i18n: saturation readout at 0 % — no colour left */ t('pdf.night.grey', 'Grey') : `${s.colour} %`}</span>
            </label>
            <label title={t('pdf.night.contrastHint', 'Pulls pale lines toward the text colour so they stay readable on the new background')}>
              <span>{/* i18n: contrast slider label */ t('pdf.night.contrast', 'Contrast')}</span>
              <input type="range" min={0} max={100} step={5} value={s.contrast} data-testid="pdf-night-contrast"
                     className={s.contrastAuto ? 'auto' : ''}
                     onChange={e => pdfNightStore.setContrast(Number(e.target.value))} />
              <button type="button" role="checkbox" aria-checked={s.contrastAuto}
                      className={`pdf-night-auto${s.contrastAuto ? ' on' : ''}`} data-testid="pdf-night-contrast-auto"
                      title={t('pdf.night.autoHint', 'Choose the contrast from the background and text colours')}
                      onClick={() => pdfNightStore.setContrastAuto(!s.contrastAuto)}>
                {/* i18n: toggle — contrast chosen automatically */ t('pdf.night.auto', 'Auto')}
              </button>
            </label>
          </div>
          <button type="button" role="menuitem" data-testid="pdf-night-reset"
                  onClick={() => pdfNightStore.resetColors()}>
            <span className="quick-menu-tick" />
            {t('pdf.night.reset', 'Reset colours')}
          </button>
        </div>,
        doc.body,
      )}
    </div>
  );
}
