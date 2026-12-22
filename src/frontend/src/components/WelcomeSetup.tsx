/**
 * First-run welcome / input setup modal.
 *
 * "Demonstrate to set": the user picks one of four actions (Board Pan/Zoom,
 * PDF Pan/Zoom) and performs the gesture they want for it in a shared test
 * window. We detect the gesture, bind it, auto-fill its opposite, tick the
 * chip, and auto-advance to the next surface. OS momentum is detected live and
 * leaves DTIT Repair AI's own glide OFF so the two don't compound. Everything is
 * applied on Save; the verbose Debug-panel recognizer remains for inspection.
 *
 * Styling reuses the .library-modal-* shell plus .welcome-* additions.
 */

import { useSyncExternalStore, useState, useRef, useEffect, useCallback } from 'react';
import { welcomeStore } from '../store/welcome-store';
import { renderSettingsStore } from '../store/render-settings';
import { PDF_INERTIA_KEY } from '../panels/PdfViewerPanel';
import {
  boardScrollBindings,
  loadScrollBindings,
  saveScrollBindings,
  type BoardScrollBindings,
  type ScrollBindings,
} from '../store/scroll-bindings';
import {
  WheelGestureClassifier,
  InertiaDetector,
  classifyPointerDrag,
  recommendSetting,
  type GestureVerdict,
  type PointerSample,
  type Surface,
  type Action,
  type BoardSettingPatch,
} from '../store/input-recognizer';
import { log } from '../store/log-store';
import { msg, type MessageRef } from '../i18n';
import { useT } from '../i18n/react';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

type ActionKey = 'board-pan' | 'board-zoom' | 'pdf-pan' | 'pdf-zoom';
const QUIET_GAP_MS = 250;

function parse(key: ActionKey): { surface: Surface; action: Action } {
  const [surface, action] = key.split('-') as [Surface, Action];
  return { surface, action };
}

/** The gesture each wheel slot stands for, as listed under a Pan / Zoom chip. */
const SLOT_GESTURE: Record<'bare' | 'shift' | 'meta', MessageRef> = {
  // i18n: the plain mouse wheel / two-finger scroll, with no modifier key; one word
  bare: msg('welcome.gesture.scroll', 'scroll'),
  // i18n: scrolling while holding Shift; keep the key name
  shift: msg('welcome.gesture.shiftScroll', 'Shift+scroll'),
  // i18n: scrolling while holding Cmd (macOS) / the Windows key; keep the key name
  meta: msg('welcome.gesture.metaScroll', 'Cmd+scroll'),
};
// i18n: pressing and moving the mouse / a finger; one word, lower case, listed under a Pan / Zoom chip
const GESTURE_DRAG = msg('welcome.gesture.drag', 'drag');
// i18n: the two-finger pinch on a trackpad or touch screen; one word, lower case
const GESTURE_PINCH = msg('welcome.gesture.pinch', 'pinch');
// i18n: the PDF surface, as a short label on the setup chips and in "Show how you want to PAN the PDF"
const SURFACE_PDF = msg('welcome.surface.pdf', 'PDF');

function boardGesture(t: TFn, action: Action, b: BoardScrollBindings, dragToZoom: boolean): string {
  const parts: string[] = (['bare', 'shift', 'meta'] as const).filter(s => b[s] === action).map(s => t(SLOT_GESTURE[s]));
  if (action === 'pan') {
    if (!dragToZoom) parts.push(t(GESTURE_DRAG));
  } else {
    parts.push(t(GESTURE_PINCH));
    if (dragToZoom) parts.push(t(GESTURE_DRAG));
  }
  return parts.length ? parts.join(' · ') : '—';
}

function pdfGesture(t: TFn, action: Action, b: ScrollBindings): string {
  const parts: string[] = (['bare', 'shift', 'meta'] as const).filter(s => b[s] === action).map(s => t(SLOT_GESTURE[s]));
  // The PDF always pans by dragging and zooms by pinch (built in).
  parts.push(action === 'zoom' ? t(GESTURE_PINCH) : t(GESTURE_DRAG));
  return parts.join(' · ');
}

/**
 * A sentence with bold words inside it: the translated text carries a marker
 * per slot and is split there, so a translation may put each word anywhere.
 */
const slot = (name: string) => `\uE000${name}\uE000`;   // U+E000: private use, never in interface text
function rich(text: string, slots: Record<string, React.ReactNode>): React.ReactNode[] {
  return text.split(/\uE000([^\uE000]+)\uE000/).map((piece, i) => (i % 2 === 1 ? <span key={i}>{slots[piece] ?? null}</span> : piece));
}

export function WelcomeSetup() {
  const open = useSyncExternalStore(welcomeStore.subscribe, welcomeStore.getSnapshot);
  if (!open) return null;
  return <WelcomeSetupBody />;
}

function WelcomeSetupBody() {
  const t = useT();
  const [boardPatch, setBoardPatch] = useState<BoardSettingPatch>({});
  const [pdf, setPdf] = useState<ScrollBindings>(() => loadScrollBindings());
  const [momentum, setMomentum] = useState(() => !renderSettingsStore.globalSettings.disableInertia);
  const [osMomentum, setOsMomentum] = useState(false);
  const [target, setTarget] = useState<ActionKey>('board-pan');
  const [boardTouched, setBoardTouched] = useState(false);
  const [pdfTouched, setPdfTouched] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const boardBindings = boardScrollBindings({ ...renderSettingsStore.globalSettings, ...boardPatch });
  const dtz = boardPatch.dragToZoom ?? renderSettingsStore.globalSettings.dragToZoom;

  const boxRef = useRef<HTMLDivElement>(null);
  const classifierRef = useRef(new WheelGestureClassifier());
  const inertiaRef = useRef(new InertiaDetector());
  const lastWheelRef = useRef(0);

  const gestureFor = (key: ActionKey): string => {
    const { surface, action } = parse(key);
    return surface === 'board' ? boardGesture(t, action, boardBindings, dtz) : pdfGesture(t, action, pdf);
  };

  const capture = useCallback((verdict: GestureVerdict) => {
    const { surface, action } = parse(target);
    const rec = recommendSetting({ surface, action, verdict, currentPdf: pdf });
    if (!rec.ok) {
      setFeedback({ ok: false, text: rec.summary });
      return;
    }
    if (rec.board) setBoardPatch(prev => ({ ...prev, ...rec.board }));
    if (rec.pdf) setPdf(rec.pdf);

    const nextBoardTouched = boardTouched || surface === 'board';
    const nextPdfTouched = pdfTouched || surface === 'pdf';
    setBoardTouched(nextBoardTouched);
    setPdfTouched(nextPdfTouched);
    // i18n: shown in the gesture test box; {gesture} names what was recognised, e.g. "two-finger scroll"
    setFeedback({ ok: true, text: t('welcome.detected', 'detected: {gesture}', { gesture: verdict.label }) });

    // Auto-advance to the first surface that hasn't been set yet.
    if (!nextBoardTouched) setTarget('board-pan');
    else if (!nextPdfTouched) setTarget('pdf-pan');
  }, [target, pdf, boardTouched, pdfTouched, t]);

  // Live capture: native wheel (passive:false) so we can preventDefault and
  // Ctrl+wheel pinch doesn't zoom the page. Inertia is fed every event (the
  // momentum tail needs the whole burst); the gesture is captured once per
  // burst, on the first event after a quiet gap.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { verdict } = classifierRef.current.feed(e);
      const inertia = inertiaRef.current.feed(e);
      if (inertia.hasInertia) {
        setMomentum(false);
        setOsMomentum(true);
      }
      const now = performance.now();
      const gap = lastWheelRef.current > 0 ? now - lastWheelRef.current : Infinity;
      lastWheelRef.current = now;
      if (gap > QUIET_GAP_MS) capture(verdict);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [capture]);

  // Click-drag capture. Listen on window so a drag that leaves the box still
  // completes; an AbortController tears both listeners down on pointerup.
  const onPointerDown = useCallback((e: React.PointerEvent) => {
    const drag = {
      startX: e.clientX, startY: e.clientY, startT: performance.now(),
      button: e.button, pointerType: e.pointerType,
      lastX: e.clientX, lastY: e.clientY, moveCount: 0,
      shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey,
    };
    const ctrl = new AbortController();
    const { signal } = ctrl;
    window.addEventListener('pointermove', (ev: PointerEvent) => {
      drag.moveCount++;
      drag.lastX = ev.clientX;
      drag.lastY = ev.clientY;
    }, { signal });
    window.addEventListener('pointerup', () => {
      ctrl.abort();
      const sample: PointerSample = {
        kind: 'pointer',
        pointerType: drag.pointerType,
        button: drag.button,
        buttons: 0,
        totalDx: drag.lastX - drag.startX,
        totalDy: drag.lastY - drag.startY,
        distance: Math.hypot(drag.lastX - drag.startX, drag.lastY - drag.startY),
        durationMs: performance.now() - drag.startT,
        moveCount: drag.moveCount,
        shiftKey: drag.shiftKey, metaKey: drag.metaKey, ctrlKey: drag.ctrlKey, altKey: drag.altKey,
      };
      const verdict = classifyPointerDrag(sample);
      if (verdict.confident) capture(verdict);
    }, { signal });
  }, [capture]);

  const onSave = () => {
    const cur = renderSettingsStore.globalSnapshot();
    renderSettingsStore.applyGlobal({ ...cur, ...boardPatch, disableInertia: !momentum });
    saveScrollBindings(pdf);
    localStorage.setItem(PDF_INERTIA_KEY, String(momentum));
    log.ui.log(`[welcome] saved: board=${JSON.stringify(boardBindings)}, pdf=${JSON.stringify(pdf)}, momentum=${momentum}`);
    welcomeStore.finish();
  };

  const { surface: tSurface, action: tAction } = parse(target);
  const touchedFor = (key: ActionKey) => (parse(key).surface === 'board' ? boardTouched : pdfTouched);

  const renderChip = (key: ActionKey) => {
    const { action } = parse(key);
    return (
      <button
        key={key}
        className={`welcome-chip${target === key ? ' is-active' : ''}${touchedFor(key) ? ' is-set' : ''}`}
        onClick={() => { setTarget(key); setFeedback(null); }}
      >
        <span className="welcome-chip-name">{action === 'pan' ? t('scroll.action.pan', 'Pan') : t('scroll.action.zoom', 'Zoom')}{touchedFor(key) ? ' ✓' : ''}</span>
        <span className="welcome-chip-gesture">{gestureFor(key)}</span>
      </button>
    );
  };

  return (
    <div className="library-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
      <div className="library-modal library-modal-wide welcome-modal">
        <div className="library-modal-title" id="welcome-title">{t('welcome.title', 'Welcome to DTIT Repair AI')}</div>
        <div className="library-modal-filename">
          {t('welcome.intro', 'The most important step is navigation setup. Pick an action, then do the gesture you want for it in the box. You can change everything later in Settings.')}
        </div>

        <div className="welcome-chiprow">
          <span className="welcome-chiprow-label">{t('resize.group.board', 'Board')}</span>
          {renderChip('board-pan')}
          {renderChip('board-zoom')}
        </div>
        <div className="welcome-chiprow">
          <span className="welcome-chiprow-label">{t(SURFACE_PDF)}</span>
          {renderChip('pdf-pan')}
          {renderChip('pdf-zoom')}
        </div>

        <div className="welcome-test" ref={boxRef} onPointerDown={onPointerDown}>
          <div className="welcome-test-prompt">
            {/* i18n: {action} is PAN or ZOOM in capitals, {surface} is "board" or "PDF"; both shown bold */
              rich(t('welcome.prompt', 'Show how you want to {action} the {surface}', { action: slot('action'), surface: slot('surface') }), {
                action: <b>{tAction === 'pan'
                  ? /* i18n: capitals on purpose — the action being set up, inside "Show how you want to PAN the board" */ t('welcome.prompt.pan', 'PAN')
                  : /* i18n: capitals on purpose — the action being set up, inside "Show how you want to ZOOM the board" */ t('welcome.prompt.zoom', 'ZOOM')}</b>,
                surface: <b>{tSurface === 'board'
                  ? /* i18n: lower case, inside "Show how you want to PAN the board" */ t('welcome.prompt.board', 'board')
                  : t(SURFACE_PDF)}</b>,
              })}
            <br />{/* i18n: the gestures the test box understands; "here" = in this box */ t('welcome.prompt.hint', 'scroll · swipe · pinch · drag here')}
          </div>
          {feedback && (
            <div className={`welcome-test-detected is-set${feedback.ok ? '' : ' is-err'}`}>
              {feedback.ok ? `→ ${feedback.text}` : feedback.text}
            </div>
          )}
        </div>

        <label className="welcome-check">
          <input type="checkbox" checked={momentum} onChange={e => { setMomentum(e.target.checked); }} />
          <span className="welcome-check-text">
            {/* i18n: {title} is the bold lead "BoardRipper momentum" */
              rich(t('welcome.momentum.text', '{title} — adds glide after a flick. Leave off if your device already scrolls with momentum.', { title: slot('title') }), {
                title: <b>{t('welcome.momentum.title', 'DTIT Repair AI momentum')}</b>,
              })}
            {osMomentum && <span className="welcome-check-note"> {/* i18n: follows "Leave off if your device already scrolls with momentum." — the OS momentum was detected and the option was switched off */ t('welcome.momentum.detected', 'Your device already does — left off.')}</span>}
          </span>
        </label>

        <div className="library-modal-actions">
          <button type="button" className="welcome-never-btn" onClick={() => welcomeStore.finish()}>
            {t('welcome.neverAgain', "Don't show again")}
          </button>
          <button type="button" onClick={() => welcomeStore.dismiss()}>{t('welcome.skip', 'Skip for now')}</button>
          <button type="button" className="library-modal-save" onClick={onSave}>{t('welcome.save', 'Save')}</button>
        </div>
      </div>
    </div>
  );
}
