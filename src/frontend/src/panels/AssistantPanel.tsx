/**
 * The Assistant destination: a chat about the open board, answered by a model
 * the user chose (their own API key, or a model on their network) with the
 * same tools BoardRipper's MCP server offers.
 *
 * Two views: setup (pick a provider, key, model) and chat. Before a tool
 * changes what the board shows, or writes to the worklist, the chat asks.
 * Subscriptions (Claude Pro/Max, ChatGPT Plus, Google AI Pro) are not offered
 * here — those vendors allow them only in their own apps, which connect
 * through Settings ▸ Integrations instead. Design:
 * docs/specs/2026-11-11-ai-toolkit.html (Part B).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { IconPlayerStopFilled, IconSend2, IconSettings, IconPlus } from '@tabler/icons-react';
import { assistantStore, useAssistant, takePendingDraft, type AssistantProvider, type PendingApproval, type ChatMessage } from '../store/assistant-store';
import { NoteBody } from '../components/DiagnosisNotes';
import { linkBoardRefs, resolveRef, boardRefIndex, RefLink } from '../components/BoardRefLinks';
import { useBoardStore } from '../hooks/useBoardStore';
import { boardStore } from '../store/board-store';
import { hasBackend, isElectron } from '../store/databank-store';
import { showSidebarTab } from '../components/Sidebar.utils';
import { startMcpBridge } from '../store/mcp-bridge';
import type { BoardData } from '../parsers';
import { useT } from '../i18n/react';
import { msg } from '../i18n';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

// Example questions on the empty chat. They are sent as the user's own message,
// so they are interface text (the model reads any language); the system prompts
// live on the server and stay English.
const SUGGESTIONS = [
  msg('assistant.suggest.summary', 'Summarise this board: what device, which board, the main power rails.'),
  msg('assistant.suggest.selectedPart', 'What does the selected part do, and what should I measure on it?'),
  msg('assistant.suggest.powerRail', 'Where does the main power rail come from, and what is on it?'),
];

// ---- text rendering: short paragraphs, bullets, **bold**, `code`, chips ----

/** Plain text with the board's part and net names as links. */
const linked = (board: BoardData | null) => (text: string, key: string) => linkBoardRefs(text, board, key);

function Inline({ text, board }: { text: string; board: BoardData | null }) {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let cursor = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  const rt = linked(board);
  while ((m = re.exec(text)) !== null) {
    if (m.index > cursor) out.push(<NoteBody key={k++} body={text.slice(cursor, m.index)} board={board} renderText={rt} />);
    const tok = m[0];
    if (tok.startsWith('**')) out.push(<strong key={k++}><NoteBody body={tok.slice(2, -2)} board={board} renderText={rt} /></strong>);
    else {
      // `U2` / `PP3V3_S5` in code style: a link when it is exactly a name.
      const inner = tok.slice(1, -1);
      const ref = board ? resolveRef(inner.trim(), boardRefIndex(board)) : null;
      out.push(ref ? <RefLink key={k++} r={ref} code /> : <code key={k++}>{inner}</code>);
    }
    cursor = m.index + tok.length;
  }
  if (cursor < text.length) out.push(<NoteBody key={k++} body={text.slice(cursor)} board={board} renderText={rt} />);
  return <>{out}</>;
}

function RichText({ text, board }: { text: string; board: BoardData | null }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  let k = 0;
  const flush = () => {
    if (list.length) {
      blocks.push(<ul key={k++}>{list.map((l, i) => <li key={i}><Inline text={l} board={board} /></li>)}</ul>);
      list = [];
    }
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) { list.push(bullet[1]); continue; }
    flush();
    if (!line.trim()) continue;
    const head = /^#{1,4}\s+(.*)$/.exec(line);
    if (head) blocks.push(<p key={k++} className="asst-head"><Inline text={head[1]} board={board} /></p>);
    else blocks.push(<p key={k++}><Inline text={line} board={board} /></p>);
  }
  flush();
  return <>{blocks}</>;
}

// ---- approvals -----------------------------------------------------------

/** The question an approval card asks; tool arguments (net, refdes, page) are identifiers and stay as given. */
function describe(a: PendingApproval, t: TFn): string {
  const s = (k: string) => String(a.args[k] ?? '');
  switch (a.tool) {
    case 'highlight_net': return t('assistant.approve.highlightNet', 'Highlight net {net} on the board?', { net: s('net') });
    case 'clear_highlight': return t('assistant.approve.clearHighlight', 'Clear the highlighted net?');
    case 'select_part': return t('assistant.approve.selectPart', 'Select {part} on the board?', { part: s('part') || s('refdes') || t('assistant.approve.aPart', 'a part') });
    case 'set_side': return t('assistant.approve.setSide', 'Show the {side, select, top {top} bottom {bottom} other {other}} side of the board?', { side: s('side') || 'other' });
    case 'pdf_goto': return t('assistant.approve.pdfGoto', 'Turn the PDF to page {page}{query, select, none {} other { ({query})}}?', { page: s('page'), query: s('query') || 'none' });
    case 'switch_tab': return t('assistant.approve.switchTab', 'Switch to the board tab {name}?', { name: s('name') || s('id') });
    case 'open_file': return t('assistant.approve.openFile', 'Open library file #{id}?', { id: s('file_id') });
    case 'worklist_add':
    case 'worklist_update': return t('assistant.approve.worklistRow',
      '{op, select, add {Add} other {Update}} {id} on the worklist{mark, select, none {} other { as {mark}}}{note, select, none {} other {: “{note}”}}?',
      { op: a.tool === 'worklist_add' ? 'add' : 'update', id: s('id'), mark: s('mark') || 'none', note: s('note') || 'none' });
    case 'worklist_set_list_note': return t('assistant.approve.listNote', 'Set the worklist’s diagnosis note to “{note}”?', { note: s('note') });
    case 'request_measurement': return t('assistant.approve.measurement', 'Add a measurement request for {target} to the worklist?', { target: s('target') });
  }
  return t('assistant.approve.runTool', 'Run {tool}?', { tool: a.tool });
}

function ApprovalCard({ a }: { a: PendingApproval }) {
  const t = useT();
  return (
    <div className="asst-approval" data-testid="assistant-approval" role="group" aria-label={t('assistant.approve.label', 'The assistant asks for permission')}>
      <div className="asst-approval-q" translate="no">{describe(a, t)}</div>
      <div className="asst-approval-actions">
        <button type="button" className="ai-btn ai-btn-primary" data-testid="assistant-allow" onClick={() => assistantStore.approve('once')}>{/* i18n: button: let the assistant do this once */ t('assistant.approve.allow', 'Allow')}</button>
        {a.kind === 'drive' && (
          <button type="button" className="ai-btn" data-testid="assistant-allow-always" onClick={() => assistantStore.approve('always')}
            title={t('assistant.approve.alwaysTitle', 'Let the assistant highlight, select and turn pages without asking. Change it in Settings ▸ Integrations ▸ Connected assistants.')}>
            {t('assistant.approve.always', 'Always allow board control')}
          </button>
        )}
        <button type="button" className="ai-btn" data-testid="assistant-deny" onClick={() => assistantStore.approve('deny')}>{/* i18n: button: refuse the assistant's request */ t('assistant.approve.deny', 'Don’t')}</button>
      </div>
    </div>
  );
}

// ---- setup ------------------------------------------------------------------

function Setup({ onDone }: { onDone: () => void }) {
  const t = useT();
  const a = useAssistant();
  const cfg = a.config!;
  const [pid, setPid] = useState(cfg.active || 'anthropic');
  const p = cfg.providers.find(x => x.id === pid) as AssistantProvider;
  const [key, setKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(p.base_url);
  const [model, setModel] = useState(p.model);
  const [models, setModels] = useState<string[]>([]);
  const [modelsError, setModelsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setBaseUrl(p.base_url); setModel(p.model); setKey(''); setModels([]); setModelsError(''); setError(''); }, [pid]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadModels = async () => {
    const r = await assistantStore.models(pid);
    setModels(r.models ?? []);
    setModelsError(r.error ?? '');
    if (!model && r.models?.length) setModel(r.models[0]);
  };
  useEffect(() => { if (!p.needs_key || p.has_key) void loadModels(); }, [pid, p.has_key]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setBusy(true); setError('');
    const err = await assistantStore.saveConfig({
      provider: pid, api_key: key || undefined, base_url: baseUrl !== p.base_url ? baseUrl : undefined,
      model: model || undefined, activate: true,
    });
    setBusy(false);
    if (err) { setError(err); return; }
    setKey('');
    if (assistantStore.ready) onDone(); else void loadModels();
  };

  return (
    <div className="asst-setup" data-testid="assistant-setup">
      <p className="settings-hint">
        {t('assistant.setup.intro', 'The assistant answers with a model you choose: your own API key, billed to you by that provider, or a model running on your network. What you ask about (board data, PDF text) goes to that provider.')}
      </p>
      <div className="ai-group-label">{t('assistant.setup.provider', 'Model provider')}</div>
      <div className="ai-tiles">
        {cfg.providers.map(x => (
          <button key={x.id} type="button" className="ai-tile" aria-pressed={x.id === pid} data-provider={x.id} onClick={() => setPid(x.id)}>
            <span className="ai-tile-name" translate="no">{x.has_key && <span className="ai-dot" aria-label={t('assistant.setup.keySaved', 'key saved')} />}{x.label}</span>
            <span className="ai-tile-sub">{x.local ? /* i18n: under a provider tile: a model served from the user's own network */ t('assistant.setup.local', 'on your network') : t('assistant.setup.ownKey', 'your API key')}</span>
          </button>
        ))}
      </div>

      {p.needs_key && (
        <label className="asst-field">
          <span>{t('assistant.setup.apiKey', 'API key')}</span>
          <input type="password" autoComplete="off" spellCheck={false} data-testid="assistant-key" value={key}
            placeholder={p.has_key ? t('assistant.setup.keySavedHint', 'Saved, ends in {hint}. Paste a new one to replace it.', { hint: p.key_hint ?? '…' }) : t('assistant.setup.pasteKey', 'Paste your API key')}
            onChange={e => setKey(e.target.value)} />
          <span className="asst-field-note">
            {t('assistant.setup.keyStored', 'Stored on the BoardRipper server for this browser only, never shown again.')}{' '}
            {p.key_url && <a href={p.key_url} target="_blank" rel="noreferrer">{t('assistant.setup.getKey', 'Get a key')}</a>}
            {p.has_key && <> · <button type="button" className="asst-link" onClick={() => assistantStore.saveConfig({ provider: pid, clear_key: true })}>{t('assistant.setup.removeKey', 'Remove the saved key')}</button></>}
          </span>
        </label>
      )}
      {p.local && (
        <label className="asst-field">
          <span>{/* i18n: field label: the network address (URL) of a local model server */ t('assistant.setup.address', 'Address')}</span>
          <input type="text" spellCheck={false} value={baseUrl} onChange={e => setBaseUrl(e.target.value)} translate="no" />
          <span className="asst-field-note">{t('assistant.setup.addressNote', 'As the BoardRipper server reaches it. On a NAS, use the computer’s network address, not localhost.')}</span>
        </label>
      )}
      <label className="asst-field">
        <span>{/* i18n: field label: which AI model to use */ t('assistant.setup.model', 'Model')}</span>
        {models.length > 0
          ? <select value={model} data-testid="assistant-model" onChange={e => setModel(e.target.value)}>
              {!models.includes(model) && model && <option value={model}>{model}</option>}
              {models.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          : <input type="text" spellCheck={false} data-testid="assistant-model" value={model} placeholder={/* i18n: placeholder: the model's identifier, e.g. claude-sonnet-4-5 */ t('assistant.setup.modelId', 'model id')} onChange={e => setModel(e.target.value)} translate="no" />}
        {modelsError && <span className="asst-field-note">{modelsError}</span>}
      </label>
      {p.kind === 'anthropic' && (
        <label className="settings-row settings-toggle-row">
          <span className="settings-label">{t('assistant.setup.webSearch', 'Search the web for datasheets')}</span>
          <input type="checkbox" checked={cfg.web_search} onChange={e => assistantStore.saveConfig({ web_search: e.target.checked })} />
        </label>
      )}
      {error && <p className="ai-error">{error}</p>}
      <div className="asst-setup-actions">
        <button type="button" className="ai-btn ai-btn-primary" disabled={busy} data-testid="assistant-save" onClick={save}>
          {busy ? t('assistant.setup.saving', 'Saving…') : t('assistant.setup.save', 'Save and use')}
        </button>
        {assistantStore.ready && <button type="button" className="ai-btn" onClick={onDone}>{t('assistant.setup.backToChat', 'Back to the chat')}</button>}
      </div>
      <p className="settings-hint asst-sub-note">
        {/* i18n: the product names are brands — keep them */ t('assistant.setup.subscriptions', 'Have Claude Pro or Max, ChatGPT Plus or Pro, or Google AI Pro? Those plans are for the vendors’ own apps. Connect Claude Code, Claude Desktop or Codex to BoardRipper instead:')}{' '}
        <button type="button" className="asst-link" onClick={() => showSidebarTab('settings')}>{t('assistant.setup.integrationsLink', 'Settings ▸ Integrations')}</button>.
      </p>
    </div>
  );
}

// ---- chat -------------------------------------------------------------------

function Message({ m, board }: { m: ChatMessage; board: BoardData | null }) {
  if (m.role === 'user') return <div className="asst-msg asst-user">{m.text}</div>;
  if (m.role === 'notice') return <div className="asst-msg asst-notice">{m.text}</div>;
  if (m.role === 'error') return <div className="asst-msg asst-error" data-testid="assistant-error">{m.text}</div>;
  return (
    <div className="asst-msg asst-bot" data-testid="assistant-answer">
      {m.tools.length > 0 && (
        <div className="asst-tools">
          {m.tools.map((step, i) => (
            <span key={i} className={`asst-tool asst-tool-${step.status}`} title={step.summary} translate="no">
              {step.status === 'running' ? '…' : step.status === 'done' ? '✓' : step.status === 'declined' ? '×' : '!'} {step.tool.replace(/_/g, ' ')}
            </span>
          ))}
        </div>
      )}
      {m.text && <RichText text={m.text} board={board} />}
    </div>
  );
}

export function AssistantPanel() {
  const t = useT();
  const a = useAssistant();
  useBoardStore();
  const board = boardStore.activeTab?.board ?? null;
  const [setupOpen, setSetupOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [serverOn, setServerOn] = useState<boolean | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backend = hasBackend();

  useEffect(() => {
    if (!backend) return;
    void assistantStore.loadConfig();
    fetch('/api/mcp/status').then(r => r.ok ? r.json() : null).then(s => setServerOn(!!s?.enabled)).catch(() => setServerOn(null));
  }, [backend]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [a.messages, a.approval]);

  useEffect(() => {
    if (a.pendingDraft) setDraft(takePendingDraft());
  }, [a.pendingDraft]);

  const showSetup = setupOpen || (a.config !== null && !a.ready);
  const active = useMemo(() => a.config?.providers.find(p => p.id === a.config?.active), [a.config]);

  if (!backend) {
    return (
      <div className="asst-panel">
        <p className="settings-hint" style={{ padding: 12 }}>
          {t('assistant.noBackend.intro', 'The assistant runs on the BoardRipper server.')}{' '}
          {isElectron() ? t('assistant.noBackend.electron', 'Turn the AI server on in Settings ▸ Integrations to use it.') : t('assistant.noBackend.lite', 'This version has no server.')}
        </p>
      </div>
    );
  }

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void assistantStore.send(text);
  };

  const newChatLabel = t('assistant.newChat', 'New chat');
  const settingsLabel = t('assistant.settings', 'Assistant settings');
  const stopLabel = t('assistant.stop', 'Stop');
  const sendLabel = t('assistant.send', 'Send');

  return (
    <div className="asst-panel" data-testid="assistant-panel">
      <div className="asst-header">
        <span className="asst-title">{t('assistant.title', 'Assistant')}</span>
        {active && !showSetup && (
          <span className="asst-model" translate="no" title={`${active.label} · ${active.model}`}>{active.label} · {active.model}</span>
        )}
        <span className="asst-header-actions">
          {!showSetup && a.messages.length > 0 && (
            <button type="button" className="asst-icon-btn" title={newChatLabel} aria-label={newChatLabel} data-testid="assistant-new" onClick={() => assistantStore.newChat()}><IconPlus size={16} /></button>
          )}
          <button type="button" className="asst-icon-btn" title={settingsLabel} aria-label={settingsLabel} aria-pressed={showSetup}
            data-testid="assistant-settings" onClick={() => setSetupOpen(v => !v)}><IconSettings size={16} /></button>
        </span>
      </div>

      {serverOn === false && (
        <div className="asst-banner">
          {t('assistant.serverOff', 'The assistant reaches the board through the AI server, which is off.')}{' '}
          {isElectron()
            ? t('assistant.serverOff.electron', 'Turn it on in Settings ▸ Integrations.')
            : <button type="button" className="asst-link" onClick={async () => {
                await fetch('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'mcp_enabled', value: 'true' }) }).catch(() => null);
                startMcpBridge(); setServerOn(true);
              }}>{t('assistant.serverOff.turnOn', 'Turn it on')}</button>}
        </div>
      )}
      {a.configError && <p className="ai-error" style={{ padding: '0 12px' }}>{a.configError}</p>}
      {a.config === null && !a.configError && <p className="settings-hint" style={{ padding: 12 }}>{t('assistant.loading', 'Loading…')}</p>}

      {a.config && showSetup && <Setup onDone={() => setSetupOpen(false)} />}

      {a.config && !showSetup && (
        <>
          <div className="asst-list" ref={listRef} data-testid="assistant-messages">
            {a.messages.length === 0 && (
              <div className="asst-empty">
                <p className="settings-hint">{t('assistant.emptyHint', 'Ask about the open board and its schematic. For example:')}</p>
                {SUGGESTIONS.map(s => (
                  <button key={s.key} type="button" className="asst-suggestion" onClick={() => assistantStore.send(t(s))}>{t(s)}</button>
                ))}
              </div>
            )}
            {a.messages.map(m => <Message key={m.id} m={m} board={board} />)}
            {a.running && a.messages[a.messages.length - 1]?.role === 'assistant' && !a.messages[a.messages.length - 1].text && !a.approval && (
              <div className="asst-thinking"><span className="ai-pulse" />{t('assistant.working', 'Working…')}</div>
            )}
            {a.approval && <ApprovalCard a={a.approval} />}
          </div>
          <div className="asst-composer">
            <textarea rows={2} value={draft} data-testid="assistant-input" placeholder={t('assistant.placeholder', 'Ask about this board…')}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!a.running) send(); }
                e.stopPropagation(); // keep board shortcuts out of the text field
              }} />
            {a.running
              ? <button type="button" className="asst-send" title={stopLabel} aria-label={stopLabel} data-testid="assistant-stop" onClick={() => assistantStore.stop()}><IconPlayerStopFilled size={16} /></button>
              : <button type="button" className="asst-send" title={t('assistant.sendEnter', 'Send (Enter)')} aria-label={sendLabel} data-testid="assistant-send" disabled={!draft.trim()} onClick={send}><IconSend2 size={16} /></button>}
          </div>
        </>
      )}
    </div>
  );
}
