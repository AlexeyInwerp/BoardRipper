/**
 * Settings ▸ Integrations: connect an AI assistant to BoardRipper's MCP server.
 *
 * One choice and one action: pick the assistant, and the sheet shows the one
 * thing that installs it (a deep link, a command or a config snippet) with
 * this browser's pairing token already in it. Picking one turns the server on.
 * The sheet then waits for the assistant's first call and lists every
 * connected assistant with its own "can control the board" switch.
 *
 * Recipes live in store/mcp-clients.ts. The shared install token, OAuth and
 * the connection test are under Advanced. Design:
 * docs/specs/2026-11-11-ai-toolkit.html.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useT } from '../../i18n/react';
import { msg, type MessageRef } from '../../i18n';
import { StandaloneCollapsibleSection } from './StandaloneCollapsibleSection';
import { copyText } from '../../clipboard';
import { isElectron, hasBackend } from '../../store/databank-store';
import { startMcpBridge, stopMcpBridge, getMcpClientIdentity, setMcpClientLabel } from '../../store/mcp-bridge';
import { boardStore } from '../../store/board-store';
import { editDrafts, unsavedSince } from '../../store/edit-drafts';
import { CLIENT_RECIPES, renderRecipe, recipeLabel, type ClientRecipe } from '../../store/mcp-clients';

interface McpActivity { last_tool: string; last_tool_at_ms: number; total_calls: number; }
interface McpStatus { enabled: boolean; drive_ui: boolean; clients: number; activity?: McpActivity; auth_mode?: string; }

interface AgentRow {
  key: string;
  name: string;
  client_name: string;
  credential: 'browser' | 'shared' | 'oauth' | 'assistant';
  browser_id?: string;
  browser_label?: string;
  last_seen_ms: number;
  first_seen: string;
  last_tool?: string;
  calls: number;
  drive?: boolean | null;
  blocked?: boolean;
}

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

const GROUP_LABELS: Record<ClientRecipe['group'], MessageRef> = {
  editor: msg('settings.integrations.group.editor', 'Coding agents and editors'),
  desktop: msg('settings.integrations.group.desktop', 'Desktop apps'),
  cloud: msg('settings.integrations.group.cloud', 'Cloud chat (needs remote access)'),
};

/** A sentence with markup in it: the translated text keeps `{name}` markers
 *  (passed through as their own literal), swapped for elements here. */
function fillSlots(text: string, slots: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{[A-Za-z]+\})/).map((piece, i) => {
    const m = /^\{([A-Za-z]+)\}$/.exec(piece);
    return m && m[1] in slots ? <span key={i} style={{ display: 'contents' }}>{slots[m[1]]}</span> : piece;
  });
}

function ago(t: TFn, ms: number): string {
  // i18n: when an assistant last called: never
  if (!ms) return t('settings.integrations.ago.never', 'never');
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return t('settings.integrations.ago.seconds', '{n} s ago', { n: s });
  if (s < 3600) return t('settings.integrations.ago.minutes', '{n} min ago', { n: Math.round(s / 60) });
  if (s < 86400) return t('settings.integrations.ago.hours', '{n} h ago', { n: Math.round(s / 3600) });
  return t('settings.integrations.ago.days', '{n} d ago', { n: Math.round(s / 86400) });
}

async function putConfig(key: string, value: string) {
  await fetch('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value }),
  });
}

function CopyButton({ text, label, testId }: { text: string; label?: string; testId?: string }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button type="button" className="ai-btn" data-testid={testId}
      onClick={async () => {
        try { await copyText(text); setState('copied'); }
        catch { setState('failed'); }
        setTimeout(() => setState('idle'), 1600);
      }}>
      {state === 'copied' ? t('settings.integrations.copied', 'Copied') : state === 'failed' ? t('settings.integrations.copyFailed', 'Select the text and copy it') : (label ?? t('settings.integrations.copy', 'Copy'))}
    </button>
  );
}

const onDrafts = (cb: () => void) => editDrafts.subscribe(cb);
const unsavedCopies = () => editDrafts.list.filter(d => unsavedSince(d.ops, d.saved ?? d.downloaded).n > 0).length;

function ElectronMcpToggle() {
  const t = useT();
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    window.electronAPI!.getMcpEnabled().then(v => { setEnabled(v); setLoaded(true); });
  }, []);
  // The app's page has another address with the server on, and what a page
  // keeps in the browser part of the app stays with its address.
  const waiting = useSyncExternalStore(onDrafts, unsavedCopies);
  return (<>
    <div className="settings-row settings-toggle-row">
      <label className="settings-label">{t('settings.integrations.serverOn', 'AI server on')}</label>
      <input type="checkbox" checked={enabled} disabled={!loaded || pending}
        onChange={async e => {
          const on = e.target.checked;
          setPending(true); setEnabled(on);
          // Reachable only if the page did NOT navigate (i.e. a failed enable).
          setEnabled(await window.electronAPI!.setMcpEnabled(on));
          setPending(false);
        }} />
    </div>
    {waiting > 0 && <div className="settings-hint" data-testid="mcp-unsaved-copies">{t('settings.integrations.unsavedCopies', '{n, plural, one {# edited board has} other {# edited boards have}} unsaved changes. Save them before switching: until you switch back they are not shown.', { n: waiting })}</div>}
  </>);
}

export function IntegrationsSection() {
  const t = useT();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [clientId, setClientId] = useState<string>(() => {
    try { return localStorage.getItem('boardripper-ai-client') || 'claude-code'; } catch { return 'claude-code'; }
  });
  const [pickedAt, setPickedAt] = useState(0);
  const [pairToken, setPairToken] = useState('');
  const [pairError, setPairError] = useState('');
  const [pairLabel, setPairLabel] = useState(() => getMcpClientIdentity().label);
  const [advanced, setAdvanced] = useState(false);
  const [useShared, setUseShared] = useState(false);
  const [sharedToken, setSharedToken] = useState('');
  const [test, setTest] = useState<{ ok: boolean; tools?: string[]; error?: string } | null>(null);
  const me = getMcpClientIdentity().id;

  const refresh = useCallback(() => {
    fetch('/api/mcp/status').then(r => r.ok ? r.json() : null)
      .then((s: McpStatus | null) => setStatus(s)).catch(() => setStatus(null));
    fetch('/api/agents').then(r => r.ok ? r.json() : null)
      .then((d: { agents?: AgentRow[] } | null) => setAgents(d?.agents ?? [])).catch(() => { /* keep */ });
  }, []);

  const pair = useCallback((label?: string) => {
    const ident = getMcpClientIdentity();
    fetch('/api/mcp/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: ident.id, label: label ?? ident.label }),
    })
      .then(async r => {
        if (!r.ok) { setPairError(r.status === 403 ? await r.text() : t('settings.integrations.pairFailed', "Could not create this browser's token (HTTP {status}).", { status: r.status })); return null; }
        setPairError('');
        return r.json();
      })
      .then((d: { token?: string; label?: string } | null) => {
        if (d?.token) setPairToken(d.token);
        if (d?.label) { setPairLabel(d.label); setMcpClientLabel(d.label); }
      })
      .catch(() => setPairError(t('settings.integrations.pairUnreachable', 'Could not reach BoardRipper to create this browser’s token.')));
  }, [t]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!status?.enabled) { setPairToken(''); return; }
    pair();
  }, [status?.enabled, pair]);
  useEffect(() => {
    if (!status?.enabled) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [status?.enabled, refresh]);

  const setEnabled = async (on: boolean) => {
    setStatus(s => s ? { ...s, enabled: on } : { enabled: on, drive_ui: false, clients: 0 });
    try { await putConfig('mcp_enabled', on ? 'true' : ''); } catch { /* refresh shows the truth */ }
    if (on) startMcpBridge(); else stopMcpBridge();
    refresh();
  };

  const pick = (r: ClientRecipe) => {
    setClientId(r.id);
    try { localStorage.setItem('boardripper-ai-client', r.id); } catch { /* ignore */ }
    setPickedAt(Date.now());
    if (status && !status.enabled && !isElectron() && r.method !== 'remote') void setEnabled(true);
  };

  const revealShared = () => {
    fetch('/api/mcp/token').then(async r => r.ok ? r.json() : Promise.reject(await r.text()))
      .then((d: { token?: string }) => { setSharedToken(d.token ?? ''); setUseShared(true); })
      .catch((reason) => boardStore.addToast(typeof reason === 'string' && reason ? reason : t('settings.integrations.sharedTokenFailed', 'Could not read the shared token.'), 'error'));
  };

  const updateAgent = async (key: string, change: Record<string, unknown>) => {
    const r = await fetch('/api/agents/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, ...change }),
    }).catch(() => null);
    if (!r || !r.ok) boardStore.addToast(t('settings.integrations.agentUpdateFailed', 'Could not change that assistant’s settings.'), 'error');
    refresh();
  };

  const enabled = !!status?.enabled;
  const oauthMode = status?.auth_mode === 'oauth';
  const recipe = CLIENT_RECIPES.find(r => r.id === clientId) ?? CLIENT_RECIPES[0];
  const baseUrl = `${location.protocol}//${location.host}/api/mcp`;
  const token = useShared ? sharedToken : pairToken;
  const out = useMemo(() => renderRecipe(recipe, { baseUrl, token, oauthMode }), [recipe, baseUrl, token, oauthMode, t]); // t: the action label follows a language switch

  // The first call after the user picked a tile, from this browser's token
  // (or any token, when the shared one is in use).
  const fresh = pickedAt
    ? agents.find(a => a.last_seen_ms >= pickedAt && (useShared || a.browser_id === me))
    : undefined;
  const connectedIds = new Set(agents.filter(a => a.browser_id === me && !a.blocked).map(a => a.client_name.toLowerCase()));
  const tileConnected = (r: ClientRecipe) =>
    [...connectedIds].some(n => n.includes(r.id.replace('-', ' ')) || n.includes(r.id) || n.includes((typeof r.label === 'string' ? r.label : r.label.en).toLowerCase()));

  const credentialText = (a: AgentRow) => {
    // i18n: how an assistant authenticated, shown in a row "… · last request 3 s ago"
    if (a.credential === 'browser') return a.browser_id === me ? t('settings.integrations.cred.thisBrowser', 'this browser') : (a.browser_label || t('settings.integrations.cred.otherBrowser', 'another browser'));
    if (a.credential === 'oauth') return t('settings.integrations.cred.oauth', 'signed in with OAuth');
    if (a.credential === 'assistant') return t('settings.integrations.cred.assistant', 'BoardRipper assistant');
    return t('settings.integrations.cred.shared', 'shared token');
  };

  return (
    <div className="settings-tab-body">
      <StandaloneCollapsibleSection title={t('settings.integrations.title', 'AI assistants')} defaultOpen storageKey="mcp">
        <p className="settings-hint">
          {t('settings.integrations.intro', 'Let an AI assistant you already use read the open board, its schematic and your library, and point things out on the board. It runs under that assistant’s own account; BoardRipper never sees your sign-in. Pick yours:')}
        </p>

        {isElectron()
          ? <ElectronMcpToggle />
          : (
            <div className="settings-row settings-toggle-row">
              <label className="settings-label">{t('settings.integrations.serverOn', 'AI server on')}</label>
              <input type="checkbox" data-testid="mcp-enabled" checked={enabled}
                onChange={e => setEnabled(e.target.checked)} />
            </div>
          )}

        <div className="ai-pick" data-testid="ai-client-grid">
          {(['editor', 'desktop', 'cloud'] as const).map(g => (
            <div key={g} className="ai-group">
              <div className="ai-group-label">{t(GROUP_LABELS[g])}</div>
              <div className="ai-tiles">
                {CLIENT_RECIPES.filter(r => r.group === g).map(r => (
                  <button key={r.id} type="button" className="ai-tile" aria-pressed={r.id === recipe.id}
                    data-ai-client={r.id} onClick={() => pick(r)}>
                    <span className="ai-tile-name" translate="no">
                      {tileConnected(r) && <span className="ai-dot" aria-label={t('settings.integrations.connectedDot', 'connected')} />}
                      {recipeLabel(r)}
                    </span>
                    <span className="ai-tile-sub">{t(r.sub)}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="ai-detail" data-testid="ai-client-detail">
          <div className="ai-detail-name" translate="no">{recipeLabel(recipe)}</div>
          <p className="settings-hint">{t(recipe.how)}</p>
          {recipe.method !== 'remote' && !enabled && !isElectron() && (
            <p className="settings-hint">{t('settings.integrations.serverOff', 'The AI server is off. Picking an assistant turns it on.')}</p>
          )}
          {recipe.method !== 'remote' && enabled && (
            <>
              {pairError && <p className="ai-error">{pairError}</p>}
              {out.link && (
                <a className="ai-btn ai-btn-primary" href={out.link} data-testid="ai-open-link"
                  onClick={() => setPickedAt(Date.now())}>{out.action}</a>
              )}
              {out.snippet && (
                <>
                  {out.link && <p className="settings-hint">{t('settings.integrations.orPaste', 'Or paste this:')}</p>}
                  <pre className="mcp-connect-cmd ai-snippet" translate="no">{out.snippet}</pre>
                  <CopyButton text={out.snippet} label={out.link ? undefined : out.action} testId="ai-copy" />
                </>
              )}
              {fresh
                ? <div className="ai-status ai-status-ok" data-testid="ai-connected">{t('settings.integrations.connected', '✓ {name} is connected.', { name: fresh.name })}</div>
                : pickedAt > 0 && <div className="ai-status" data-testid="ai-waiting"><span className="ai-pulse" />{t('settings.integrations.waiting', 'Waiting for the first call from {name}…', { name: recipeLabel(recipe) })}</div>}
              <p className="settings-hint">
                {useShared
                  ? t('settings.integrations.scope.shared', 'Uses the shared token: the assistant can see and control every browser’s boards on this server.')
                  : out.usesOAuth
                    ? t('settings.integrations.scope.oauth', 'You approve access in the browser the first time it connects. It sees only the boards open in the browser you approve from.')
                    : t('settings.integrations.scope.browser', 'Sees only the boards open in this browser.')}
                {recipe.tools && <> {t('settings.integrations.fewerTools', 'Offers the board, board-control, PDF and worklist tools only (some editors cap how many tools they pass on).')}</>}
              </p>
            </>
          )}
        </div>

        <div className="ai-agents" data-testid="ai-agents">
          <div className="ai-group-label">{t('settings.integrations.agentsTitle', 'Connected assistants')}</div>
          {agents.length === 0 && <p className="settings-hint">{t('settings.integrations.agentsNone', 'None yet. An assistant appears here after its first request.')}</p>}
          {agents.map(a => (
            <div key={a.key} className="ai-agent-row" data-agent-key={a.key}>
              <div className="ai-agent-main">
                <span className="ai-agent-name" translate="no">{a.name}</span>
                <span className="ai-agent-sub">
                  {credentialText(a)} · {a.blocked ? t('settings.integrations.disconnected', 'disconnected') : t('settings.integrations.lastRequest', 'last request {when}', { when: ago(t, a.last_seen_ms) })}
                  {a.last_tool ? <span translate="no"> · {a.last_tool}</span> : ''} · {t('settings.integrations.calls', '{n, plural, one {# call} other {# calls}}', { n: a.calls })}
                </span>
              </div>
              <select className="ai-select" value={a.drive == null ? 'default' : a.drive ? 'on' : 'off'}
                aria-label={t('settings.integrations.driveFor', 'Board control for {name}', { name: a.name })} disabled={a.blocked}
                onChange={e => updateAgent(a.key, { drive: e.target.value })}>
                <option value="default">{status?.drive_ui ? t('settings.integrations.drive.defaultOn', 'Board control: on (default)') : t('settings.integrations.drive.defaultOff', 'Board control: off (default)')}</option>
                <option value="on">{t('settings.integrations.drive.on', 'Board control: on')}</option>
                <option value="off">{t('settings.integrations.drive.off', 'Board control: off')}</option>
              </select>
              {a.blocked
                ? <button type="button" className="ai-btn" onClick={() => updateAgent(a.key, { blocked: false })}>{t('settings.integrations.allowAgain', 'Allow again')}</button>
                : <button type="button" className="ai-btn" onClick={() => updateAgent(a.key, { blocked: true })}>{t('settings.integrations.disconnect', 'Disconnect')}</button>}
              <button type="button" className="ai-btn ai-btn-quiet" title={t('settings.integrations.forgetHint', 'Remove from this list')}
                aria-label={t('settings.integrations.forget', 'Remove {name} from this list', { name: a.name })} onClick={() => updateAgent(a.key, { forget: true })}>×</button>
            </div>
          ))}
        </div>

        <div className="settings-row settings-toggle-row">
          <label className="settings-label" title={t('settings.integrations.driveDefaultHint', 'Highlight nets, select parts, change side, turn PDF pages, write to the worklist. Each assistant above can override this.')}>
            {t('settings.integrations.driveDefault', 'Let assistants control the board by default')}
          </label>
          <input type="checkbox" data-testid="mcp-drive-ui" checked={!!status?.drive_ui} disabled={!enabled}
            onChange={async e => { const on = e.target.checked; setStatus(s => s ? { ...s, drive_ui: on } : s); await putConfig('mcp_drive_ui', on ? 'true' : ''); refresh(); }} />
        </div>

        <button type="button" className="ai-advanced-toggle" aria-expanded={advanced}
          data-testid="ai-advanced" onClick={() => setAdvanced(v => !v)}>
          {advanced ? '▾' : '▸'} {t('settings.integrations.advanced', 'Advanced')}
        </button>
        {advanced && (
          <div className="ai-advanced">
            <div className="settings-row" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <label className="settings-label" title={t('settings.integrations.browserNameHint', 'Shown to assistants in board_sessions so your browser is recognizable')}>{t('settings.integrations.browserName', 'This browser’s name')}</label>
              <input type="text" data-testid="mcp-pair-label" value={pairLabel} disabled={!enabled}
                style={{ flex: 1, minWidth: 0 }}
                onChange={e => setPairLabel(e.target.value)}
                onBlur={e => { const v = e.target.value.trim(); if (v) { setMcpClientLabel(v); pair(v); } }} />
              <button type="button" className="ai-btn" disabled={!enabled}
                title={t('settings.integrations.rotateHint', 'Make a new token for this browser; assistants using the old one stop working')}
                onClick={() => {
                  fetch('/api/mcp/pair/rotate', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ client_id: getMcpClientIdentity().id }),
                  }).then(r => r.ok ? r.json() : null)
                    .then((d: { token?: string } | null) => { if (d?.token) setPairToken(d.token); })
                    .catch(() => { /* keep the old token visible */ });
                }}>{/* i18n: button: issue a new access token */ t('settings.integrations.rotate', 'Rotate')}</button>
            </div>
            <div className="settings-row settings-toggle-row">
              <label className="settings-label" title={t('settings.integrations.sharedHint', 'Reaches every browser’s boards on this server. Use only for an assistant that has to work across all sessions.')}>
                {t('settings.integrations.shared', 'Use the shared token (all browsers)')}
              </label>
              <input type="checkbox" data-testid="mcp-use-shared" checked={useShared} disabled={!enabled}
                onChange={e => e.target.checked ? revealShared() : setUseShared(false)} />
            </div>
            <div className="settings-row settings-toggle-row">
              <label className="settings-label" title={t('settings.integrations.oauthHint', 'Clients that support it connect with the URL alone and you approve them in the browser. Works on HTTPS or localhost addresses.')}>
                {t('settings.integrations.oauth', 'Offer OAuth sign-in')}
              </label>
              <input type="checkbox" data-testid="mcp-oauth" checked={oauthMode} disabled={!enabled}
                onChange={async e => { await putConfig('mcp_auth_mode', e.target.checked ? 'oauth' : 'token'); refresh(); }} />
            </div>
            <div className="ai-advanced-actions">
              <button type="button" className="ai-btn" data-testid="mcp-oauth-reset" disabled={!enabled}
                onClick={() => {
                  fetch('/api/mcp/oauth/reset', { method: 'POST' }).then(r => r.ok ? r.json() : null)
                    .then((d: { revoked?: number } | null) => {
                      const n = d?.revoked ?? 0;
                      boardStore.addToast(n > 0 ? t('settings.integrations.oauthSignedOut', 'Signed out {n, plural, one {# OAuth assistant} other {# OAuth assistants}}.', { n }) : t('settings.integrations.oauthNone', 'No OAuth assistants were signed in.'), 'info');
                    })
                    .catch(() => boardStore.addToast(t('settings.integrations.unreachable', 'Could not reach BoardRipper.'), 'error'));
                }}>{t('settings.integrations.oauthSignOutAll', 'Sign out all OAuth assistants')}</button>
              <button type="button" className="ai-btn" disabled={!enabled} data-testid="mcp-selftest"
                onClick={async () => {
                  try { const r = await fetch('/api/mcp/selftest', { method: 'POST' }); setTest(await r.json()); }
                  catch (e) { setTest({ ok: false, error: String((e as Error)?.message ?? e) }); }
                }}>{t('settings.integrations.selfTest', 'Test the server')}</button>
              {test && (
                <span className="settings-hint" style={{ margin: 0 }}>
                  {test.ok ? t('settings.integrations.testOk', 'Working: {n, plural, one {# tool} other {# tools}}.', { n: test.tools?.length ?? 0 }) : t('settings.integrations.testFailed', 'Failed: {error}', { error: test.error ?? t('settings.integrations.noAnswer', 'no answer') })}
                </span>
              )}
            </div>
            <p className="settings-hint">
              {t('settings.integrations.address', 'Server address:')} <code translate="no">{baseUrl}</code>.{' '}
              {/* i18n: {tools} and {readOnly} are URL query strings, inserted as code */}
              {fillSlots(
                t('settings.integrations.queryHint', 'Add {tools} to offer fewer tools, or {readOnly} to offer none that change anything.', { tools: '{tools}', readOnly: '{readOnly}' }),
                { tools: <code translate="no">?tools=board,drive,pdf,worklist,library</code>, readOnly: <code translate="no">?read_only=1</code> },
              )}
              {status ? <> {t('settings.integrations.browsersConnected', 'Browsers connected to the server: {n}.', { n: status.clients })}</> : ''}
            </p>
            {isElectron() && !hasBackend() && (
              <p className="settings-hint">{t('settings.integrations.turnOnToSee', 'Turn the AI server on to see the address and tokens.')}</p>
            )}
          </div>
        )}
      </StandaloneCollapsibleSection>
      <IntegrationApiSection />
    </div>
  );
}

/** Where another program finds out how to talk to this server. The server
 *  hands out its own description (`GET /api/docs`, backend package apidocs),
 *  so the address is all someone wiring a ticket system needs. */
function IntegrationApiSection() {
  const t = useT();
  const origin = window.location.origin;
  const docsUrl = `${origin}/api/docs`;
  return (
    <StandaloneCollapsibleSection title={t('settings.integrations.api.title', 'Other programs')} storageKey="integration-api">
      <p className="settings-hint">
        {t('settings.integrations.api.intro', 'A ticket system, a wiki or a script can open a board here with a link, and ask which board a device has. The server describes how at the address below; nothing else is needed to connect one.')}
      </p>
      {hasBackend() ? (
        <>
          <div className="ai-advanced-actions" data-testid="integration-api">
            <code translate="no" data-testid="integration-api-url">{docsUrl}</code>
            <CopyButton text={docsUrl} testId="integration-api-copy" />
            <a className="ai-btn" href={docsUrl} target="_blank" rel="noopener noreferrer">
              {/* i18n: button that opens the API description in a new browser tab */ t('settings.integrations.api.open', 'Open')}
            </a>
          </div>
          <p className="settings-hint">{t('settings.integrations.api.examples', 'Links that open a board:')}</p>
          <pre className="mcp-connect-cmd ai-snippet" translate="no">{`${origin}/?board=820-02016\n${origin}/?q=MacBook%20Pro%20A2338&brand=Apple`}</pre>
        </>
      ) : (
        <p className="settings-hint">{t('settings.integrations.api.noServer', 'This needs the BoardRipper server. The hosted page and the desktop app without its AI server have no library to link into.')}</p>
      )}
    </StandaloneCollapsibleSection>
  );
}
