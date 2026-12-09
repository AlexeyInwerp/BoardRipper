/**
 * A one-line label that condenses itself to fit a fixed cell.
 *
 * Captions under icons (the activity rail, icon tabs) sit in cells sized for
 * English words; "Инструменты" or "Einstellungen" are a third wider. Rather
 * than clip, the text is squeezed horizontally (scaleX) down to `min`; past
 * that the translation itself is too long, and the overflow shows up in the
 * clipping spec instead of being hidden here.
 */
import { useLayoutEffect, useRef } from 'react';

export function FitText({ text, className, min = 0.72, slack = 4 }: { text: string; className?: string; min?: number; slack?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.transform = '';
      const host = el.parentElement;
      if (!host) return;
      const room = host.clientWidth - slack;
      const need = el.scrollWidth;
      if (need > room && room > 0) el.style.transform = `scaleX(${Math.max(min, room / need).toFixed(3)})`;
    };
    fit();
    let alive = true;
    document.fonts?.ready.then(() => { if (alive) fit(); }).catch(() => {});
    return () => { alive = false; };
  }, [text, min, slack]);
  return <span ref={ref} className={className} style={{ display: 'inline-block', transformOrigin: 'center' }}>{text}</span>;
}

let measureCtx: CanvasRenderingContext2D | null = null;
/**
 * Ref callback for a text field sized for an English placeholder: widens the
 * field (never narrows it) until its placeholder fits — "Компоненты" in an
 * 80-px field read "Компонентı".
 */
export function fitPlaceholder(el: HTMLInputElement | null): void {
  if (!el || !el.placeholder) return;
  el.style.minWidth = '';
  const cs = getComputedStyle(el);
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return;
  measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const need = Math.ceil(measureCtx.measureText(el.placeholder).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 4);
  if (need > el.clientWidth) el.style.minWidth = `${need}px`;
}
