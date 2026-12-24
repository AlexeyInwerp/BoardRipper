// MCP live-board bridge client.
//
// Opens a WebSocket to the backend (/api/mcp/bridge). The backend forwards
// live-board MCP tool calls here; this module answers from the in-memory
// BoardData (reads) or drives the existing stores (drive-UI). It is started
// only when the MCP server is enabled (see startMcpBridgeIfEnabled).

import { boardStore } from './board-store';
import { pdfStore } from './pdf-store';
import { worklistStore } from './worklist-store';
import { computeAdjacentNets, type BoardData } from '../parsers/types';
import { log } from './log-store';
import { isLiteBuild } from './build-mode';
import { t } from '../i18n';
import { classifyNetName, buildOverview, pageText, searchTextPages } from './mcp-bridge-helpers';
import { renderPdfPageImage, regionAroundText, clampRegion, type PageRegion } from './pdf-render';
import { getActiveApp } from '../renderer/renderer-registry';
import { openLibraryFileById } from './file-actions';
import { editReadOp, editWriteOp } from './mcp-edit-ops';
import { reasonOf } from '../editor/suggested';

type Frame = { id: number; op: string; params: any };

let socket: WebSocket | null = null;
let sessionId = '';
let started = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let focusHandler: (() => void) | null = null;
let visHandler: (() => void) | null = null;
let boardUnsub: (() => void) | null = null;
let lastBoardGen = '';
/** Cached per-install MCP bearer secret. `null` = not yet successfully fetched
 *  (so the next connect re-fetches); a string (possibly '') = fetched. */
let mcpSecret: string | null = null;
let secretInFlight: Promise<string> | null = null;

/** Fetch (and cache) the per-install MCP bearer secret from /api/mcp/token so
 *  the bridge handshake can authenticate (M14). Returns '' when the token can't
 *  be fetched yet — the caller sends an empty secret, the backend rejects it,
 *  and the reconnect loop retries once the token is reachable. On a fetch error
 *  `mcpSecret` stays null so the next connect re-fetches. */
function fetchMcpSecret(): Promise<string> {
  if (mcpSecret !== null) return Promise.resolve(mcpSecret);
  if (secretInFlight) return secretInFlight;
  secretInFlight = fetch('/api/mcp/token')
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { token?: unknown } | null) => {
      if (j && typeof j.token === 'string') mcpSecret = j.token;
      return mcpSecret ?? '';
    })
    .catch(() => '')
    .finally(() => { secretInFlight = null; });
  return secretInFlight;
}

/** Stable per-browser identity: links every session this browser opens to its
 *  pairing token (Settings ▸ Integrations ▸ "This browser's agent"). Persisted
 *  in localStorage so it survives reloads; a fresh profile mints a new one. */
export function getMcpClientIdentity(): { id: string; label: string } {
  let id = '';
  try { id = localStorage.getItem('br-mcp-client-id') ?? ''; } catch { /* private mode */ }
  if (!/^[0-9a-f]{32}$/.test(id)) {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    id = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('br-mcp-client-id', id); } catch { /* ignore */ }
  }
  let label = '';
  try { label = localStorage.getItem('br-mcp-client-label') ?? ''; } catch { /* ignore */ }
  if (!label) label = `Browser ${id.slice(0, 6)}`;
  return { id, label };
}

/** Persist the user-chosen label for this browser's pairing (Settings). */
export function setMcpClientLabel(label: string) {
  try { localStorage.setItem('br-mcp-client-label', label); } catch { /* ignore */ }
}

function boardDescriptor() {
  const b = boardStore.board;
  const tab = boardStore.activeTab;
  return {
    session: sessionId,
    name: tab ? boardStore.tabTitle(tab) : null,
    parts: b ? b.parts.length : 0,
    nets: b ? b.nets.size : 0,
    pdfs: pdfStore.openPdfEntries().map((e) => ({
      name: e.fileName, page: pdfStore.pageOf(e.fileName), pageCount: pdfStore.pageCountOf(e.fileName), fileId: e.fileId ?? null,
    })),
    // Changes iff the active board changes OR its parsed data lands. The tab id
    // + filename are set at makeTab() time — BEFORE the board parses — so keying
    // on them alone latches the initial empty (0/0) descriptor: parse completes
    // without changing the string, so the change-gated push in startMcpBridge
    // never re-fires and board_sessions/board_active stay stuck at parts:0/nets:0.
    // Folding in the counts makes the string flip when data lands (and on
    // revision switches that change counts), forcing a fresh push.
    generation: `${boardStore.activeTabId ?? ''}:${tab ? boardStore.tabTitle(tab) : ''}:${b ? b.parts.length : 0}:${b ? b.nets.size : 0}`,
  };
}

/** Apply substring filter + limit/offset pagination, returning a page envelope. */
function paginate<T>(items: T[], limit: number, offset: number) {
  const total = items.length;
  const lim = limit > 0 && limit <= 1000 ? limit : 200;
  const off = offset > 0 ? offset : 0;
  const page = items.slice(off, off + lim);
  return { total, offset: off, has_more: off + page.length < total, page };
}

function send(obj: any) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(obj));
}

/** Start the bridge once. Safe to call multiple times. */
export function startMcpBridge() {
  if (started) return;
  started = true;
  sessionId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  focusHandler = () => send({ type: 'focus', session: sessionId });
  visHandler = () => { if (!document.hidden) send({ type: 'focus', session: sessionId }); };
  window.addEventListener('focus', focusHandler);
  document.addEventListener('visibilitychange', visHandler);
  // Push a fresh board descriptor whenever the active board changes (M13) so
  // board_sessions / board_active never report a stale or empty descriptor.
  // Track the last-sent generation string and push only on change to avoid spam.
  lastBoardGen = boardDescriptor().generation;
  boardUnsub = boardStore.subscribe(() => {
    const gen = boardDescriptor().generation;
    if (gen === lastBoardGen) return;
    lastBoardGen = gen;
    notifyBoardChanged();
  });
  connect();
}

/** Stop the bridge for good: cancel any pending reconnect, close the socket
 *  without re-opening, and drop listeners. Idempotent. Call when MCP is
 *  disabled so a disconnected bridge stays gone instead of retrying forever. */
export function stopMcpBridge() {
  if (!started && socket === null && reconnectTimer === null) return;
  started = false;
  if (reconnectTimer !== null) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (focusHandler) { window.removeEventListener('focus', focusHandler); focusHandler = null; }
  if (visHandler) { document.removeEventListener('visibilitychange', visHandler); visHandler = null; }
  if (boardUnsub) { boardUnsub(); boardUnsub = null; }
  if (socket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;  // critical: stop onclose from scheduling a reconnect
    socket.onerror = null;
    try { socket.close(); } catch { /* ignore */ }
    socket = null;
  }
  log.mcp.log('bridge stopped (MCP disabled)');
}

/** Check whether MCP is enabled on the backend and, if so, start the bridge. */
export function startMcpBridgeIfEnabled() {
  if (isLiteBuild()) return;   // lite web build: no backend, no bridge
  fetch('/api/mcp/status')
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => {
      if (s && s.enabled) startMcpBridge();
    })
    .catch(() => {});
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  try {
    socket = new WebSocket(`${proto}://${location.host}/api/mcp/bridge`);
  } catch (e) {
    log.mcp.error('bridge connect failed', e);
    return;
  }
  socket.onopen = () => {
    log.mcp.log(`bridge connected (session ${sessionId})`);
    // Authenticate the handshake (M14): the backend requires the per-install MCP
    // secret in the first frame. Fetch it (cached), then send hello. `send`
    // no-ops if the socket already closed; if the token wasn't reachable we send
    // an empty secret and the reconnect loop retries once it is.
    void fetchMcpSecret().then((secret) => {
      send({ type: 'hello', session: sessionId, secret, client: getMcpClientIdentity(), board: boardDescriptor() });
    });
  };
  socket.onmessage = (ev) => {
    let frame: Frame;
    try {
      frame = JSON.parse(ev.data);
    } catch {
      return;
    }
    void handle(frame);
  };
  socket.onclose = (ev) => {
    socket = null;
    if (!started) return; // intentional stop — do not reconnect
    if (ev.code === 1008) {
      // Policy-violation close = our hello was rejected. The install secret
      // was rotated (e.g. the one-time session-separation token reset) while
      // we held a stale cached copy — drop the cache so the next attempt
      // re-fetches the fresh token and the page re-joins without a reload.
      mcpSecret = null;
      log.mcp.warn('bridge rejected (token rotated?) — refetching MCP token before reconnect');
    } else {
      log.mcp.warn('bridge closed; re-checking MCP status before reconnect');
    }
    scheduleReconnect();
  };
  socket.onerror = () => socket?.close();
}

/** Reconnect after a delay, but first re-verify MCP is still enabled. If it was
 *  disabled (toggled off / removed) we stop for good rather than looping. Only a
 *  genuinely unreachable status endpoint (e.g. server restart) keeps retrying. */
function scheduleReconnect() {
  if (!started || reconnectTimer !== null) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!started) return;
    fetch('/api/mcp/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => {
        if (!started) return;
        if (s && s.enabled) connect();
        else stopMcpBridge();
      })
      .catch(() => { if (started) connect(); });
  }, 3000);
}

/** Push a fresh board descriptor (call when the active board changes). */
export function notifyBoardChanged() {
  send({ type: 'board_changed', session: sessionId, board: boardDescriptor() });
}

async function handle(frame: Frame) {
  try {
    const result = await dispatch(frame.op, frame.params ?? {});
    send({ type: 'reply', session: sessionId, reply: { id: frame.id, ok: true, result } });
  } catch (e: any) {
    log.mcp.error(`op ${frame.op} failed`, e);
    send({ type: 'reply', session: sessionId, reply: { id: frame.id, ok: false, error: String(e?.message ?? e) } });
  }
}

function requireBoard(): BoardData {
  const b = boardStore.board;
  if (!b) throw new Error('no board open in BoardRipper');
  return b;
}

/** A board tab by name: an edited copy goes by its own title, so it is never
 *  taken for the original open beside it. */
function tabNamed(name: string) {
  const want = name.toLowerCase(), title = (x: (typeof boardStore.tabs)[number]) => boardStore.tabTitle(x).toLowerCase();
  return boardStore.tabs.find((x) => title(x) === want)
    ?? boardStore.tabs.find((x) => !x.draft && title(x).includes(want)) ?? boardStore.tabs.find((x) => title(x).includes(want))
    ?? boardStore.tabs.find((x) => x.fileName.toLowerCase().includes(want));
}

/** Resolve the board to inspect for a read tool: a specific tab when `tab` is
 *  given (numeric id or file-name substring, from board_tabs), else the active
 *  tab. Lets the agent query a background tab (e.g. compare a part across two
 *  boards) without switch_tab flipping the user's view. */
function boardForTab(tab: unknown): BoardData {
  if (tab === undefined || tab === null || tab === '') return requireBoard();
  const tabs = boardStore.tabs;
  const s = String(tab);
  let t = /^\d+$/.test(s) ? tabs.find((x) => x.id === Number(s)) : undefined;
  t ??= tabNamed(s);
  if (!t) throw new Error(`tab not found: ${s}`);
  if (!t.board) throw new Error(`tab has no board loaded: ${t.fileName}`);
  return t.board;
}

/** The PDF to read: by file name when given (exact, then containing),
 *  else the active one. */
function pickPdf(file: unknown) {
  const want = typeof file === 'string' ? file.trim().toLowerCase() : '';
  if (!want) return activePdf();
  const names = pdfStore.loadedFileNames;
  const name = names.find(n => n.toLowerCase() === want) ?? names.find(n => n.toLowerCase().includes(want));
  const d = name ? pdfStore.documentByName(name) : null;
  if (!d) throw new Error(`no open PDF matches "${file}". Open: ${names.join(', ') || 'none'}`);
  return d;
}

/** Pages whose extracted text contains `text`, in order; every page when the
 *  text layer is not extracted yet (regionAroundText reads each page itself). */
function findPagesWithText(d: { textPages: { str: string }[][]; pageCount: number }, text: string): number[] {
  const q = text.toLowerCase();
  const out: number[] = [];
  for (let i = 0; i < d.pageCount; i++) {
    const items = d.textPages[i];
    if (!items || items.some(it => it.str.toLowerCase().includes(q))) out.push(i + 1);
  }
  return out;
}

/** The focused PDF document, or throw — used by pdf_page_text / pdf_search_open,
 *  which read the OPEN PDF's cached text layer (distinct from the library-wide
 *  pdf_search tool, which is backend-native and works with no PDF open). */
function activePdf() {
  const d = pdfStore.activeDoc;
  if (!d) throw new Error('no PDF open in BoardRipper');
  return d;
}

function findPart(b: BoardData, refdes: string) {
  const want = String(refdes).toLowerCase();
  return b.parts.find((pt) => pt.name.toLowerCase() === want);
}

// Compact part row including the descriptive metadata (value/serial often hold
// the real part name/number) — used by list_parts and find_parts.
function partSummary(pt: BoardData['parts'][number]) {
  return {
    refdes: pt.name,
    side: pt.side,
    value: pt.meta?.value ?? null,
    serial: pt.meta?.serial ?? null,
    package: pt.meta?.package ?? null,
    part_type: pt.meta?.partType ?? null,
    description: pt.meta?.description ?? null,
    sheet: pt.meta?.sheet ?? null,
  };
}

/** Cap a canvas to `maxPx` on its longest side (MCP image-payload constraint:
 *  images ≤2000px longest side). Retina board snapshots commonly extract at
 *  2400–4000px; downscaling here also keeps the WS/base64 payload bounded.
 *  Mirrors the cap style in pdf-render.ts's renderPdfPageToPng. Returns the
 *  source canvas unchanged when already within budget. */
function capCanvasSize(src: HTMLCanvasElement, maxPx: number): HTMLCanvasElement {
  const longest = Math.max(src.width, src.height);
  if (longest <= maxPx) return src;
  const scale = maxPx / longest;
  const w = Math.round(src.width * scale);
  const h = Math.round(src.height * scale);
  const dst = document.createElement('canvas');
  dst.width = w;
  dst.height = h;
  const ctx = dst.getContext('2d')!;
  ctx.drawImage(src, 0, 0, w, h);
  return dst;
}

function netPins(b: BoardData, netName: string) {
  const net = b.nets.get(netName);
  if (!net) return null;
  return net.pinIndices.map((pi) => {
    const part = b.parts[pi.partIndex];
    const pin = part?.pins[pi.pinIndex];
    return { part: part?.name ?? null, pin: pin?.name ?? pin?.number ?? String(pi.pinIndex) };
  });
}

// Full component info incl. pins + descriptive metadata. Shared by part_info
// (by refdes) and selected_part (the currently-selected component).
/** `suggested`: the name is somebody's guess, not the maker's — with the reason when there is one. */
function suggestedNet(b: BoardData, net: string) {
  const why = b.suggestedNets?.get(net);
  return why ? { suggested: reasonOf(why) || true } : {};
}

function partInfo(part: BoardData['parts'][number]) {
  return {
    refdes: part.name,
    side: part.side,
    type: part.type,
    // Descriptive metadata the boardview carried. value/serial frequently
    // hold the real part name/number — invaluable when no schematic exists.
    value: part.meta?.value ?? null,
    serial: part.meta?.serial ?? null,
    package: part.meta?.package ?? null,
    part_type: part.meta?.partType ?? null,
    description: part.meta?.description ?? null,
    sheet: part.meta?.sheet ?? null,
    height_mils: part.meta?.heightMils ?? null,
    angle_deg: part.meta?.angleDeg ?? null,
    mechanical: !!part.mechanical,
    pin_count: part.pins.length,
    note: part.meta?.note ?? null,
    ...(part.meta?.suggested ? { suggested: reasonOf(part.meta.suggested) || true } : {}),
    origin: { x: Math.round(part.origin.x * 10) / 10, y: Math.round(part.origin.y * 10) / 10 },
    pins: part.pins.map((pn) => ({ name: pn.name, number: pn.number, net: pn.net })),
  };
}

// Dev builds only: lets an E2E spec call a bridge op without an MCP server.
if (import.meta.env.DEV) (window as unknown as { __mcpDispatch?: unknown }).__mcpDispatch = (op: string, p: unknown) => dispatch(op, p);

async function dispatch(op: string, p: any): Promise<any> {
  switch (op) {
    case 'board_active': {
      requireBoard();
      return boardDescriptor();
    }
    case 'board_snapshot': {
      requireBoard();
      const app = getActiveApp();
      if (!app) throw new Error('board renderer not ready');
      const out = app.renderer.extract.canvas({ target: app.stage }) as HTMLCanvasElement;
      const canvas = capCanvasSize(out, 2000);
      const base64 = canvas.toDataURL('image/png').split(',')[1];
      return { base64, mime: 'image/png', w: canvas.width, h: canvas.height };
    }
    case 'board_overview': {
      const b = boardStore.board;
      const selPart = boardStore.selectedPart;
      return {
        ...boardDescriptor(),
        board: b ? {
          parts: b.parts.length,
          nets: b.nets.size,
          side: boardStore.showTop ? 'top' : 'bottom',
          // What the user currently has selected on the board (null if nothing).
          selected: selPart ? { refdes: selPart.name, pin: boardStore.selectedPin?.name ?? null } : null,
          tab_count: boardStore.tabs.length,
        } : null,
        worklist: buildOverview(worklistStore.aiSnapshot() as any, worklistStore.peekUnreadUserMessages()),
      };
    }
    case 'list_nets': {
      const b = boardForTab(p.tab);
      const f = (p.filter ?? '').toLowerCase();
      const names = Array.from(b.nets.keys());
      const out = f ? names.filter((n) => n.toLowerCase().includes(f)) : names;
      const { total, offset, has_more, page } = paginate(out, p.limit, p.offset);
      return { nets: page.map((n) => ({ name: n, reliability: classifyNetName(n), ...suggestedNet(b, n) })), total, offset, has_more };
    }
    case 'list_parts': {
      const b = boardForTab(p.tab);
      const f = (p.filter ?? '').toLowerCase();
      const side = (p.side ?? '').toLowerCase();
      const out = b.parts
        .filter((pt) => (side ? pt.side === side : true))
        .filter((pt) => (f ? pt.name.toLowerCase().includes(f) : true))
        .map(partSummary);
      const { total, offset, has_more, page } = paginate(out, p.limit, p.offset);
      return { parts: page, total, offset, has_more };
    }
    case 'net_info': {
      const b = boardForTab(p.tab);
      const pins = netPins(b, p.net);
      if (!pins) throw new Error(`net not found: ${p.net}`);
      const parts = Array.from(new Set(pins.map((x) => x.part).filter(Boolean)));
      return { net: p.net, pin_count: pins.length, pins, parts, reliability: classifyNetName(p.net), ...suggestedNet(b, p.net) };
    }
    case 'net_neighbors': {
      const b = boardForTab(p.tab);
      const depth = p.depth && p.depth > 0 ? p.depth : 1;
      const set = computeAdjacentNets(b, p.net, depth);
      return {
        net: p.net,
        depth,
        neighbors: Array.from(set).map((name) => ({ name, reliability: classifyNetName(name) })),
      };
    }
    case 'pin_connectivity': {
      const b = boardForTab(p.tab);
      const part = findPart(b, p.part);
      if (!part) throw new Error(`part not found: ${p.part}`);
      const pin = part.pins.find((pn) => String(pn.name) === String(p.pin) || String(pn.number) === String(p.pin));
      if (!pin) throw new Error(`pin not found: ${p.pin} on ${p.part}`);
      const connected = pin.net ? netPins(b, pin.net) ?? [] : [];
      return {
        part: part.name,
        pin: p.pin,
        net: pin.net || null,
        connected,
        net_reliability: pin.net ? classifyNetName(pin.net) : null,
      };
    }
    case 'part_info': {
      const b = boardForTab(p.tab);
      const part = findPart(b, p.refdes);
      if (!part) throw new Error(`part not found: ${p.refdes}`);
      return partInfo(part);
    }
    case 'selected_part': {
      requireBoard();
      const part = boardStore.selectedPart;
      if (!part) return { selected: false };
      const pin = boardStore.selectedPin;
      return {
        selected: true,
        ...partInfo(part),
        selected_pin: pin ? { name: pin.name, number: pin.number, net: pin.net } : null,
      };
    }
    case 'board_tabs': {
      const tabs = boardStore.tabs.map((t) => ({
        id: t.id,
        name: boardStore.tabTitle(t),
        ...(t.draft ? { edited_copy_of: t.fileName, not_saved: t.draft.unsaved } : {}),
        active: t.id === boardStore.activeTabId,
        fileId: t.fileId ?? null,
        parts: t.board ? t.board.parts.length : 0,
        nets: t.board ? t.board.nets.size : 0,
        // The worklist loaded on this tab, so an agent knows which list it writes to.
        worklist: (() => { const w = worklistStore.worklistForTab(t.id); return w ? { id: w.id, name: w.name, board: w.board } : null; })(),
      }));
      return { tabs, active_id: boardStore.activeTabId };
    }
    case 'find_parts': {
      const b = boardForTab(p.tab);
      const q = String(p.query ?? '').toLowerCase().trim();
      if (!q) throw new Error('find_parts: query required');
      const hits = b.parts.filter((pt) => {
        const hay = [pt.name, pt.meta?.value, pt.meta?.serial, pt.meta?.package, pt.meta?.partType, pt.meta?.description]
          .filter(Boolean).join(' ').toLowerCase();
        return hay.includes(q);
      }).map(partSummary);
      const { total, offset, has_more, page } = paginate(hits, p.limit, p.offset);
      return { query: p.query, parts: page, total, offset, has_more };
    }
    // ── worklist read ops (AI-mode feedback loop) ──
    case 'worklist_get': {
      const s = worklistStore.aiSnapshot();
      if (!s) throw new Error('no active worklist (open a board)');
      return s;
    }
    case 'get_measurements': {
      const s = worklistStore.aiSnapshot();
      const netEntries = (s?.netEntries ?? []) as Array<{
        netName: string;
        measurements?: Array<{
          kind: string;
          value?: string;
          unit?: string;
          status: string;
          prompt?: string;
          expected?: string;
          source: string;
        }>;
      }>;
      // One row per (net, kind) — a net can carry up to three readings.
      let ms = netEntries.flatMap((n) =>
        (n.measurements ?? []).map((m) => ({
          netName: n.netName,
          kind: m.kind,
          status: m.status,
          value: m.value ?? null,
          unit: m.unit ?? null,
          expected: m.expected ?? null,
          source: m.source,
        })),
      );
      const statusFilter = String(p.status ?? '');
      const sourceFilter = String(p.source ?? '');
      if (statusFilter) ms = ms.filter((m) => m.status === statusFilter);
      if (sourceFilter) ms = ms.filter((m) => m.source === sourceFilter);
      return { measurements: ms };
    }
    case 'get_user_messages': {
      const msgs = worklistStore.consumeUserMessages(p.only_unread !== false);
      return { messages: msgs.map((m) => ({ text: m.text, at: m.at })) };
    }
    // ── open-PDF text ops (read the OPEN doc's cached text layer; distinct
    // from the library-wide pdf_search tool) ──
    case 'pdf_page_text': {
      const d = activePdf();
      const page = typeof p.page === 'number' && p.page > 0 ? p.page : d.currentPage;
      return { page, text: pageText(d.textPages, page) };
    }
    case 'pdf_search_open': {
      const d = activePdf();
      const matches = searchTextPages(d.textPages, String(p.query ?? ''), p.limit);
      return { matches, total: matches.length };
    }
    case 'pdf_page_image': {
      const d = pickPdf(p.file);
      // Use the clean-aware proxy (returns strippedDoc when cleanMode is on and
      // available) so a watermark-stripped page is what MCP callers see too.
      const doc = pdfStore.getDocProxy(d.fileName) ?? d.doc;
      const find = typeof p.find === 'string' ? p.find.trim() : '';
      let page = typeof p.page === 'number' && p.page > 0 ? Math.floor(p.page) : 0;
      if (page > d.pageCount) throw new Error(`page ${page} out of range (1-${d.pageCount})`);
      let region: PageRegion | undefined = Array.isArray(p.region) && p.region.length === 4 ? clampRegion(p.region.map(Number)) : undefined;
      if (find) {
        // No page given: the first page whose text holds it.
        const pages = page ? [page] : findPagesWithText(d, find);
        let found: PageRegion | null = null;
        for (const pg of pages) {
          found = await regionAroundText(doc, pg, find, { rotation: d.rotation, mirror: d.mirror, size: typeof p.zoom === 'number' ? 1 / Math.max(1, p.zoom) : undefined });
          if (found) { page = pg; break; }
        }
        if (!found) throw new Error(`"${find}" not found ${page ? `on page ${page}` : 'in'} ${d.fileName}. Try pdf_search_open, or pass page and region instead.`);
        region ??= found;
      }
      if (!page) page = d.currentPage;
      const img = await renderPdfPageImage(doc, page, {
        rotation: d.rotation, mirror: d.mirror, region,
        maxPx: typeof p.max_px === 'number' ? p.max_px : undefined,
        format: p.format === 'jpeg' ? 'jpeg' : 'png',
      });
      return {
        base64: img.base64, mime: img.mime, file: d.fileName, page, page_count: d.pageCount,
        w: img.w, h: img.h, scale: Math.round(img.scale * 100) / 100,
        region: img.region.map(v => Math.round(v * 1000) / 1000),
        ...(find ? { found: find } : {}),
      };
    }
    case 'pdf_download': {
      const d = activePdf();
      const bytes = new Uint8Array(d.originalBuffer);
      const MAX = 50 * 1024 * 1024;
      if (bytes.byteLength > MAX) throw new Error(`PDF too large (${bytes.byteLength} bytes) to download over MCP`);
      // btoa needs a binary string; build in chunks to avoid call-stack limits.
      let bin = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
      return { base64: btoa(bin), mime: 'application/pdf', name: d.fileName, size: bytes.byteLength };
    }
    default: {
      const r = await editReadOp(op, p);
      if (r !== undefined) return r;
      return dispatchDrive(op, p);
    }
  }
}

function toast(msg: string) {
  boardStore.addToast(msg, 'info');
  log.mcp.log(msg);
}

async function dispatchDrive(op: string, p: any): Promise<any> {
  switch (op) {
    case 'open_file': {
      const fileId = Number(p.file_id ?? p.id);
      if (!fileId) throw new Error('open_file: file_id required');
      const res = await openLibraryFileById(fileId, typeof p.page === 'number' ? p.page : undefined);
      toast(t('toast.agent.opened', 'Agent opened {file}', { file: res.name }));
      return { ok: true, ...res };
    }
    case 'switch_tab': {
      const tabs = boardStore.tabs;
      let target = typeof p.id === 'number' ? tabs.find((t) => t.id === p.id) : undefined;
      if (!target && p.name) target = tabNamed(String(p.name));
      if (!target) throw new Error(`tab not found: ${p.id ?? p.name}`);
      boardStore.switchTab(target.id);
      toast(t('toast.agent.switchedTab', 'Agent switched to board tab {file}', { file: boardStore.tabTitle(target) }));
      return { ok: true, id: target.id, name: boardStore.tabTitle(target) };
    }
    case 'highlight_net': {
      const board = requireBoard();
      const pins = netPins(board, p.net);
      if (!pins) throw new Error(`net not found: ${p.net}`);
      if (pins.length === 0) throw new Error(`net has no connected pins: ${p.net}`);
      boardStore.highlightNet(p.net, { via: 'mcp' });
      if (boardStore.selection.highlightedNet !== p.net) {
        throw new Error(`net highlight was not applied: ${p.net}`);
      }
      const parts = Array.from(new Set(pins.map((x) => x.part).filter(Boolean)));
      toast(t('toast.agent.highlightedNet', 'Agent highlighted net {net}', { net: p.net }));
      return { ok: true, net: p.net, pins_highlighted: pins.length, parts };
    }
    case 'clear_highlight': {
      boardStore.highlightNet(null);
      toast(t('toast.agent.clearedHighlight', 'Agent cleared highlight'));
      return { ok: true };
    }
    case 'select_part': {
      const board = requireBoard();
      const part = findPart(board, p.refdes);
      if (!part) throw new Error(`part not found: ${p.refdes}`);
      boardStore.focusPart(part.name, { cause: 'click', via: 'mcp' });
      const selected = boardStore.selectedPart;
      if (selected?.name !== part.name) {
        throw new Error(`part selection was not applied: ${part.name}`);
      }
      toast(t('toast.agent.selected', 'Agent selected {part}', { part: selected.name }));
      return { ok: true, refdes: selected.name, found: true, side: selected.side, centered: true };
    }
    case 'set_side': {
      requireBoard();
      const side = String(p.side).toLowerCase() === 'bottom' ? 'bottom' : 'top';
      if (side === 'bottom') boardStore.selectBottom(); else boardStore.selectTop();
      toast(t('toast.agent.setSide', 'Agent set side: {side, select, top {top} bottom {bottom} other {{side}}}', { side }));
      return { ok: true, side };
    }
    case 'pdf_goto': {
      if (p.term) pdfStore.searchText(String(p.term), 'lookup');
      if (typeof p.page === 'number' && p.page > 0) pdfStore.goToPage(p.page);
      toast(t('toast.agent.pdfGoto', 'Agent navigated PDF{page, select, none {} other { to page {page}}}', { page: p.page || 'none' }));
      return { ok: true, page: p.page ?? null };
    }
    // ── worklist write ops (AI-mode feedback loop; gated on mcp_drive_ui backend-side) ──
    case 'worklist_add':
    case 'worklist_update': {
      requireBoard();
      const ok = p.kind === 'net'
        ? worklistStore.aiAddNet(String(p.id), p.mark, p.note)
        : worklistStore.aiAddPart(String(p.id), p.mark, p.note);
      if (!ok) throw new Error('could not write worklist (no board?)');
      toast(t('toast.agent.worklistRow', 'Agent {op, select, add {added} other {updated}} {id} in the worklist', { op: op === 'worklist_add' ? 'add' : 'update', id: p.id }));
      return { ok: true };
    }
    case 'worklist_set_list_note': {
      requireBoard();
      worklistStore.aiSetListNote(String(p.note ?? ''));
      toast(t('toast.agent.worklistNote', 'Agent updated the worklist note'));
      return { ok: true };
    }
    case 'request_measurement': {
      requireBoard();
      const target = String(p.target ?? '');
      const kind = String(p.kind ?? '');
      const prompt = String(p.prompt ?? '');
      const expected = p.expected != null ? String(p.expected) : undefined;
      const NET_KINDS = new Set(['voltage', 'diode', 'resistance']);
      // Resolve target against the board's nets case-insensitively (mirror
      // board-store focusNet): try exact, else scan keys for a toUpperCase match
      // and rebind to the canonical key. A case-mismatched net must create the
      // inline field, not fall through to the relay transcript.
      const board = boardStore.board;
      let netTarget: string | null = null;
      if (board) {
        if (board.nets.has(target)) netTarget = target;
        else {
          const upper = target.toUpperCase();
          for (const k of board.nets.keys()) {
            if (k.toUpperCase() === upper) { netTarget = k; break; }
          }
        }
      }
      if (netTarget && NET_KINDS.has(kind)) {
        const ok = worklistStore.requestNetMeasurement(netTarget, {
          kind: kind as 'voltage' | 'diode' | 'resistance',
          prompt,
          expected,
        });
        if (!ok) throw new Error('could not add measurement request (no board?)');
        toast(t('toast.agent.measurementNet', 'Agent requested {kind} measurement on net {net}', { kind, net: netTarget }));
        return { ok: true, routed: 'net' };
      } else {
        // Genuine part/pin targets, truly-unknown nets, or non-net kinds → relay
        const relayText = `Measure ${kind} on ${target}${prompt ? ': ' + prompt : ''}`;
        worklistStore.addMessage('agent', relayText);
        toast(t('toast.agent.measurementRelay', 'Agent posted measurement request for {target} to relay', { target }));
        return { ok: true, routed: 'relay' };
      }
    }
    case 'post_message': {
      requireBoard();
      worklistStore.addMessage('agent', String(p.text ?? ''));
      toast(t('toast.agent.worklistMessage', 'Agent posted a message to the worklist'));
      return { ok: true };
    }
    default: {
      const r = await editWriteOp(op, p, toast);
      if (r !== undefined) return r;
      throw new Error(`unknown op: ${op}`);
    }
  }
}

// Exposed so Playwright can drive `dispatch` directly against real stores
// (bypassing the WebSocket bridge) to prove the frontend answers each op
// correctly from a loaded board. Dev-only on window — never present in a
// production build.
export { dispatch as __dispatchForTest };
if (import.meta.env.DEV) {
  (window as unknown as { __brBridgeDispatch?: unknown }).__brBridgeDispatch =
    (op: string, params: unknown) => dispatch(op, (params ?? {}) as any);
}
