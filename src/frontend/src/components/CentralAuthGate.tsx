import { useCallback, useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { CentralAdminPanel } from './CentralAdminPanel';

type CentralUser = { id: number; username: string; role: 'super_admin' | 'user' };
type Mode = 'checking' | 'local' | 'login' | 'setup' | 'ready' | 'error';

const TOKEN_KEY = 'dtit-central-session';

declare global {
  interface Window {
    __dtitCentralUser?: CentralUser | null;
    __dtitCentralMode?: boolean;
  }
}

let fetchPatched = false;
function installCentralFetch(token: string, onExpired: () => void) {
  if (fetchPatched) return;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const requestURL = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (requestURL.origin !== window.location.origin || !requestURL.pathname.startsWith('/api/')) {
      return original(input, init);
    }
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    headers.set('Authorization', `Bearer ${sessionStorage.getItem(TOKEN_KEY) || token}`);
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const retrySafe = method === 'GET' || method === 'HEAD';
    let response: Response | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < (retrySafe ? 3 : 1); attempt++) {
      try {
        response = await original(input, { ...init, headers });
        if (!(retrySafe && [502, 503, 504].includes(response.status) && attempt < 2)) break;
      } catch (error) {
        lastError = error;
        if (!retrySafe || init?.signal?.aborted || attempt >= 2) throw error;
      }
      await new Promise(resolve => window.setTimeout(resolve, 250 * (2 ** attempt)));
    }
    if (!response) throw lastError instanceof Error ? lastError : new Error('Central server connection failed.');
    if (response.status === 401 && !requestURL.pathname.startsWith('/api/central/')) onExpired();
    return response;
  };
  fetchPatched = true;
}

const inputStyle: CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '11px 12px', borderRadius: 8,
  border: '1px solid var(--border, #3b4655)', background: 'var(--bg, #111827)',
  color: 'var(--text, #f8fafc)', fontSize: 14,
};
const labelStyle: CSSProperties = { display: 'grid', gap: 6, fontSize: 12, color: 'var(--text-secondary, #9ca3af)' };

function Field({ label, value, onChange, password = false, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; password?: boolean; placeholder?: string;
}) {
  return <label style={labelStyle}>{label}<input style={inputStyle} type={password ? 'password' : 'text'} autoComplete={password ? 'new-password' : 'off'} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} /></label>;
}

function Panel({ title, description, children, error, busy }: {
  title: string; description: string; children?: ReactNode; error: string; busy: boolean;
}) {
  return <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, boxSizing: 'border-box', background: 'var(--bg, #0b1220)', color: 'var(--text, #f8fafc)' }}>
    <section style={{ width: 'min(100%, 540px)', maxHeight: '90vh', overflow: 'auto', padding: 28, borderRadius: 16, border: '1px solid var(--border, #334155)', background: 'var(--panel, #111827)', boxShadow: '0 24px 80px #0006', display: 'grid', gap: 18 }}>
      <div style={{ display: 'grid', gap: 7 }}>
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 2, color: '#60a5fa' }}>DTIT AI REPAIR · CENTRAL LAN</div>
        <h1 style={{ margin: 0, fontSize: 24 }}>{title}</h1>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: 'var(--text-secondary, #9ca3af)' }}>{description}</p>
      </div>
      {children}
      {error && <div role="alert" style={{ color: '#fca5a5', background: '#7f1d1d33', padding: 10, borderRadius: 8, fontSize: 13 }}>{error}</div>}
      {busy && <div style={{ fontSize: 12, color: '#93c5fd' }}>Please wait…</div>}
    </section>
  </main>;
}

export function CentralAuthGate({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode>('checking');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [bootstrapToken, setBootstrapToken] = useState('');
  const [adminName, setAdminName] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [currentUser, setCurrentUser] = useState<CentralUser | null>(null);

  const expire = useCallback(() => {
    sessionStorage.removeItem(TOKEN_KEY);
    setCurrentUser(null);
    window.__dtitCentralUser = null;
    setPassword('');
    setError('Your server session has expired. Sign in again.');
    setMode('login');
  }, []);

  const acceptToken = useCallback((token: string, user: CentralUser) => {
    sessionStorage.setItem(TOKEN_KEY, token);
    setCurrentUser(user);
    window.__dtitCentralUser = user;
    window.__dtitCentralMode = true;
    installCentralFetch(token, expire);
    setError('');
    setMode('ready');
  }, [expire]);

  useEffect(() => {
    let cancelled = false;
    async function probe() {
      if (window.location.protocol === 'file:') { setMode('local'); return; }
      try {
        const response = await fetch('/api/central/setup/status', { cache: 'no-store' });
        if (response.status === 404) { setMode('local'); return; }
        if (!response.ok) throw new Error(`Central server returned HTTP ${response.status}`);
        const contentType = response.headers.get('content-type') || '';
        // A frontend-only dev server may serve index.html for unknown /api routes.
        // Treat that fallback as local mode instead of blocking the UI on JSON parsing.
        if (!contentType.toLowerCase().includes('application/json')) { setMode('local'); return; }
        const status = await response.json() as { configured: boolean };
        if (cancelled) return;
        window.__dtitCentralMode = true;
        if (!status.configured) { setMode('setup'); return; }
        const token = sessionStorage.getItem(TOKEN_KEY);
        if (token) {
          const me = await fetch('/api/central/me', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
          if (me.ok) {
            const body = await me.json() as { user: CentralUser };
            if (!cancelled) acceptToken(token, body.user);
            return;
          }
          sessionStorage.removeItem(TOKEN_KEY);
        }
        if (!cancelled) setMode('login');
      } catch (e) {
        if (!cancelled) { setError(e instanceof Error ? e.message : 'Cannot reach the central server.'); setMode('error'); }
      }
    }
    void probe();
    return () => { cancelled = true; };
  }, [acceptToken]);

  async function submitLogin(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const response = await fetch('/api/central/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) throw new Error(response.status === 429 ? 'Too many attempts. Wait 15 minutes before trying again.' : 'Username or password is incorrect.');
      const body = await response.json() as { token: string; user: CentralUser };
      acceptToken(body.token, body.user);
    } catch (e) { setError(e instanceof Error ? e.message : 'Sign-in failed.'); }
    finally { setBusy(false); }
  }

  async function submitSetup(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    if (adminName.trim().length < 3 || adminPassword.length < 12) {
      setError('Enter a Super Admin username (at least 3 characters) and password (at least 12 characters).'); setBusy(false); return;
    }
    // Bootstrap only the protected Super Admin. Regular users are created
    // later from Central Administration, so initial setup has no fixed
    // five-account requirement.
    const accounts = [
      { username: adminName.trim(), password: adminPassword, role: 'super_admin' },
    ];
    try {
      const provision = window.electronAPI?.central?.provision;
      if (!provision) throw new Error('Initial Central Server provisioning must be performed from the DTIT Windows Client.');
      const result = await provision({ bootstrap_token: bootstrapToken, accounts });
      if (result.status < 200 || result.status >= 300) {
        throw new Error(result.status === 401 ? 'Bootstrap token is incorrect.' : result.body || 'Initial setup failed.');
      }
      setUsername(adminName.trim()); setPassword(''); setMode('login');
      setError(''); setNotice('Super Admin account created. Sign in, then add regular users from Administration.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Initial setup failed.'); }
    finally { setBusy(false); }
  }

  async function logout() {
    try { await fetch('/api/central/logout', { method: 'POST' }); } catch { /* token is cleared locally regardless */ }
    expire();
  }

  if (mode === 'checking') return <Panel title="Connecting…" description="Checking whether this installation is connected to a Central LAN server." error="" busy />;
  if (mode === 'local') return <>{children}</>;
  if (mode === 'error') return <Panel title="Server connection unavailable" description="The Central LAN server could not be reached. Check the server address, network connection and TLS certificate, then retry." error={error} busy={false}>
    <button style={{ ...inputStyle, cursor: 'pointer' }} onClick={() => { setError(''); setMode('checking'); window.location.reload(); }}>Retry connection</button>
  </Panel>;
  if (mode === 'setup') return <Panel title="First-time server setup" description="Create your Super Admin account to initialize the server. After signing in, use Administration to add as many regular users as needed and configure their roles, permissions and Vault access. Activate the DTIT product license on this Windows Client first. Read the one-time bootstrap token from the server's local central-bootstrap.token file. The password must contain at least 12 characters." error={error} busy={busy}>
    <form onSubmit={submitSetup} style={{ display: 'grid', gap: 13 }}>
      <Field label="One-time server bootstrap token" value={bootstrapToken} onChange={setBootstrapToken} password />
      <div style={{ padding: 12, borderRadius: 10, background: '#2563eb18', display: 'grid', gap: 10 }}>
        <strong style={{ fontSize: 13 }}>Super Admin account</strong>
        <Field label="Username" value={adminName} onChange={setAdminName} />
        <Field label="Password (12+ characters)" value={adminPassword} onChange={setAdminPassword} password />
      </div>
      <div style={{ padding: 12, borderRadius: 10, border: '1px solid var(--border, #334155)', fontSize: 12, lineHeight: 1.6, color: 'var(--text-secondary, #9ca3af)' }}>
        No fixed user limit. Create and manage regular accounts after setup from the Super Admin Administration panel.
      </div>
      <button disabled={busy || adminName.trim().length < 3 || adminPassword.length < 12 || !bootstrapToken.trim()} style={{ ...inputStyle, cursor: 'pointer', background: '#2563eb', border: 0, fontWeight: 700 }} type="submit">Create Super Admin account</button>
    </form>
  </Panel>;
  if (mode === 'login') return <Panel title="Sign in" description="Authenticate with your Central LAN account. Sessions expire automatically after 12 hours." error={error} busy={busy}>
    {notice && <div role="status" style={{ color: '#86efac', background: '#14532d33', padding: 10, borderRadius: 8, fontSize: 13 }}>{notice}</div>}
    <form onSubmit={submitLogin} style={{ display: 'grid', gap: 13 }}>
      <Field label="Username" value={username} onChange={setUsername} placeholder="Your server username" />
      <Field label="Password" value={password} onChange={setPassword} password placeholder="Your password" />
      <button disabled={busy || !username || !password} type="submit" style={{ ...inputStyle, cursor: 'pointer', background: '#2563eb', border: 0, fontWeight: 700 }}>Sign in securely</button>
    </form>
  </Panel>;

  return <><div style={{ position: 'fixed', zIndex: 10000, top: 8, right: 12, display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderRadius: 8, background: '#111827ee', color: '#f8fafc', border: '1px solid #475569', fontSize: 11 }}>
    <span>{currentUser?.role === 'super_admin' ? 'SUPER ADMIN' : 'USER'} · {currentUser?.username}</span>
    {currentUser?.role === 'super_admin' && <CentralAdminPanel role={currentUser.role} />}
    <button onClick={() => void logout()} style={{ border: 0, borderRadius: 5, padding: '5px 8px', cursor: 'pointer' }}>Sign out</button>
  </div>{children}</>;
}
