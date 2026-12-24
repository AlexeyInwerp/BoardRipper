import { useEffect, useState, type FormEvent } from 'react';

export function CentralConnectionDialog() {
  const api = window.electronAPI?.central;
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!api) return;
    return api.onOpenConnection(() => {
      setError('');
      setTestResult(null);
      void api.getUrl().then(setUrl).catch(() => setUrl(''));
      setOpen(true);
    });
  }, [api]);

  if (!api || !open) return null;

  async function testConnection() {
    if (!url.trim()) { setTestResult({ ok: false, message: 'Enter the server hostname or HTTPS address first.' }); return; }
    setBusy(true); setError(''); setTestResult(null);
    try {
      const result = await api!.testUrl(url.trim());
      setTestResult(result);
    } catch (e) {
      setTestResult({ ok: false, message: e instanceof Error ? e.message : 'Connection test failed.' });
    } finally { setBusy(false); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (!url.trim()) await api!.disconnect();
      else {
        const check = await api!.testUrl(url.trim());
        setTestResult(check);
        if (!check.ok) throw new Error(check.message);
        await api!.setUrl(url.trim());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save the server connection.');
      setBusy(false);
    }
  }

  return <div role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}
    style={{ position: 'fixed', inset: 0, zIndex: 20000, display: 'grid', placeItems: 'center', padding: 20, background: '#020617bb' }}>
    <section role="dialog" aria-modal="true" aria-labelledby="central-connect-title"
      style={{ width: 'min(100%, 480px)', padding: 24, borderRadius: 14, background: 'var(--panel, #111827)', color: 'var(--text, #f8fafc)', border: '1px solid var(--border, #475569)', boxShadow: '0 20px 80px #0009', display: 'grid', gap: 14 }}>
      <div>
        <div style={{ fontSize: 11, letterSpacing: 1.5, color: '#60a5fa', fontWeight: 800 }}>DTIT CENTRAL LAN</div>
        <h2 id="central-connect-title" style={{ margin: '7px 0', fontSize: 21 }}>Edit Server Address</h2>
        <p style={{ margin: 0, color: 'var(--text-secondary, #9ca3af)', fontSize: 13, lineHeight: 1.5 }}>
          Change the saved Central Server address for this client. DTIT Repair AI will save the new address and restart automatically.
        </p>
      </div>
      <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        <label style={{ display: 'grid', gap: 6, fontSize: 12 }}>
          Server Address (HTTPS)
          <input autoFocus value={url} onChange={e => { setUrl(e.target.value); setTestResult(null); }} placeholder="https://DTIT-SERVER:8787"
            style={{ width: '100%', boxSizing: 'border-box', padding: 11, borderRadius: 8, border: '1px solid var(--border, #475569)', background: 'var(--bg, #0f172a)', color: 'inherit' }} />
        </label>
        <p style={{ margin: 0, fontSize: 11, color: 'var(--text-secondary, #9ca3af)' }}>
          Prefer the Server PC Windows computer name, for example https://DTIT-SERVER:8787. A hostname is more reliable than a DHCP address that may change. If certificate validation fails, open Start Menu → DTIT AI REPAIR → Trust DTIT Central Server Certificate, select the public central-server.crt from the Server PC, and approve only after its SHA-256 fingerprint matches. Leave the field empty only if you want to disconnect from Central Server.
        </p>
        {url.trim() && <button type="button" onClick={() => void testConnection()} disabled={busy} style={{justifySelf:'start',padding:'7px 12px',borderRadius:7,border:'1px solid var(--border, #475569)',background:'transparent',color:'inherit'}}>{busy ? 'Testing…' : 'Test Server Connection'}</button>}
        {testResult && <div role="status" style={{color:testResult.ok?'#86efac':'#fca5a5',fontSize:12}}>{testResult.message}</div>}
        {error && <div role="alert" style={{ color: '#fca5a5', fontSize: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
          <button type="submit" disabled={busy} style={{ padding: '8px 14px', borderRadius: 7, border: 0, background: '#2563eb', color: 'white', fontWeight: 700 }}>
            {url.trim() ? 'Save Address & Restart' : 'Disconnect & Restart'}
          </button>
        </div>
      </form>
    </section>
  </div>;
}
