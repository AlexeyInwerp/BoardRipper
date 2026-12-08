/**
 * "Correct this translation" — corrections sent from inside the app.
 *
 * Offered while the interface is not English, during the translation test
 * phase, once the session has had a board or PDF open (a cheap sign that a
 * real user is at the keyboard). A correction goes to the public endpoint
 * next to the review page (tools/i18n-vet/contribute.php), which cleans and
 * checks it again; a send that fails for lack of network waits in
 * localStorage and goes out with the next one.
 *
 * Design: docs/specs/2026-11-25-i18n-review-and-design.md §5 ("Corrections
 * from the app").
 */
import { getLanguage, messageForText, type RenderedMessage } from './index';
import { placeholdersOf } from './format';
import { boardStore } from '../store/board-store';
import { pdfStore } from '../store/pdf-store';
import { isLiteBuild, isOfflineBuild } from '../store/build-mode';

declare const __APP_VERSION__: string;

export const CONTRIBUTE_URL = 'https://www.ripperdoc.de/boardripper/vet/contribute.php';
const OPT_OUT_KEY = 'boardripper-i18n-contribute-off';
const NAME_KEY = 'boardripper-i18n-contributor';
const CLIENT_KEY = 'boardripper-i18n-client';
const QUEUE_KEY = 'boardripper-i18n-contrib-queue';
const HAD_FILE_KEY = 'boardripper-i18n-had-file';
const SENT_KEY = 'boardripper-i18n-contrib-sent';

const storage = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string): void { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

// ── the "a file was open in this session" gate ───────────────────────────────
function noteOpenFiles(): void {
  if (boardStore.tabs.length > 0 || pdfStore.loadedFileNames.length > 0) {
    try { sessionStorage.setItem(HAD_FILE_KEY, '1'); } catch { /* ignore */ }
  }
}
let watching = false;
function watchFiles(): void {
  if (watching) return;
  watching = true;
  boardStore.subscribe(noteOpenFiles);
  pdfStore.subscribe(noteOpenFiles);
  noteOpenFiles();
}
function sessionHadFile(): boolean {
  noteOpenFiles();
  try { return sessionStorage.getItem(HAD_FILE_KEY) === '1'; } catch { return boardStore.tabs.length > 0; }
}

/** May this session offer "Correct this translation" right now? */
export function contributeAvailable(): boolean {
  watchFiles();
  const lang = getLanguage();
  if (lang === 'en' || lang === 'pseudo') return false;
  if (storage.get(OPT_OUT_KEY) === '1') return false;
  return sessionHadFile();
}
export function contributeOptedOut(): boolean { return storage.get(OPT_OUT_KEY) === '1'; }
export function setContributeOptOut(off: boolean): void { storage.set(OPT_OUT_KEY, off ? '1' : '0'); }

// ── which message did the user click on ──────────────────────────────────────
/** The translated message under an element: its own text, then its labels, walking up a few levels. */
export function messageAt(target: Element | null): (RenderedMessage & { shown: string }) | null {
  let el: Element | null = target;
  for (let depth = 0; el && depth < 5; depth++, el = el.parentElement) {
    if (el.closest('canvas, [translate="no"] canvas')) return null;
    const candidates: string[] = [];
    const own = [...el.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent ?? '').join(' ').trim();
    if (own) candidates.push(own);
    for (const a of ['title', 'aria-label', 'placeholder', 'data-title']) {
      const v = el.getAttribute(a); if (v) candidates.push(v);
    }
    const whole = (el as HTMLElement).innerText?.trim();
    if (whole && whole.length <= 400) candidates.push(whole);
    for (const c of candidates) {
      const m = messageForText(c);
      if (m) return { ...m, shown: c };
    }
  }
  return null;
}

// ── sending ──────────────────────────────────────────────────────────────────
export interface Correction { lang: string; key: string; text: string; shown: string; by: string }

function clientId(): string {
  let c = storage.get(CLIENT_KEY);
  if (!c) { c = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); storage.set(CLIENT_KEY, c); }
  return c;
}
function buildKind(): string {
  if (isOfflineBuild()) return 'offline';
  if (isLiteBuild()) return 'lite';
  if (typeof window !== 'undefined' && (window as unknown as { electronAPI?: unknown }).electronAPI) return 'desktop';
  return import.meta.env.DEV ? 'dev' : 'docker';
}
export function contributorName(): string { return storage.get(NAME_KEY) ?? ''; }
export function sentCount(): number { return Number(storage.get(SENT_KEY) ?? '0') || 0; }

/** Client-side checks before sending — the server repeats them. */
export function checkCorrection(en: string, text: string, current: string): 'empty' | 'same' | 'placeholders' | 'link' | null {
  const s = text.trim();
  if (!s) return 'empty';
  if (s === current.trim()) return 'same';
  if (/(https?:\/\/|www\.|<|>)/i.test(s)) return 'link';
  if (placeholdersOf(s).join(',') !== placeholdersOf(en).join(',')) return 'placeholders';
  return null;
}

async function post(body: object): Promise<{ ok: boolean; error?: string; duplicate?: boolean }> {
  const r = await fetch(CONTRIBUTE_URL, {
    method: 'POST',
    // text/plain keeps it a "simple" request: no preflight from Docker or file:// origins
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
  return d;
}

/** Send one correction; network failures are queued and retried with the next send. Returns the server's verdict or 'queued'. */
export async function sendCorrection(c: Correction): Promise<'sent' | 'duplicate' | 'queued' | { error: string }> {
  storage.set(NAME_KEY, c.by);
  const body = { ...c, client: clientId(), version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '', build: buildKind() };
  await flushQueue();
  try {
    const d = await post(body);
    if (d.ok) { storage.set(SENT_KEY, String(sentCount() + 1)); return d.duplicate ? 'duplicate' : 'sent'; }
    return { error: d.error ?? 'refused' };
  } catch {
    const q = readQueue(); q.push(body); storage.set(QUEUE_KEY, JSON.stringify(q.slice(-50)));
    return 'queued';
  }
}
function readQueue(): object[] {
  try { const v = JSON.parse(storage.get(QUEUE_KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
async function flushQueue(): Promise<void> {
  const q = readQueue();
  if (!q.length) return;
  const left: object[] = [];
  for (const b of q) {
    try { const d = await post(b); if (d.ok) storage.set(SENT_KEY, String(sentCount() + 1)); }
    catch { left.push(b); }
  }
  storage.set(QUEUE_KEY, JSON.stringify(left));
}

/** How many corrections the community has sent — shown as thanks. Null when the endpoint cannot be reached. */
export async function communityStats(): Promise<{ total: number; contributors: number; perLang: Record<string, number> } | null> {
  try {
    const r = await fetch(`${CONTRIBUTE_URL}?op=stats`);
    const d = await r.json();
    return d.ok ? d : null;
  } catch { return null; }
}
