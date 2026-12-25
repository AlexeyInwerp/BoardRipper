import { useEffect, useState } from 'react';

type TrialStatus = {
  status: string;
  trialDays: number;
  startedAt: number | null;
  expiresAt: number | null;
  remainingDays: number;
  reason?: string | null;
  plan?: string;
  offlineGraceUntil?: number;
  licenseStatus?: string;
  features?: string[];
  activationMode?: string;
};

type InstallationIdentity = {
  status: string;
  fingerprint?: string;
  provider?: string;
  assurance?: string;
  code?: string;
  message?: string;
};


function licenseStatusMessage(status?: string): string | null {
  const messages: Record<string, string> = {
    verification_not_configured: 'License verification is not configured in this build. Contact the DTIT administrator.',
    invalid_signature: 'The license signature is invalid. Do not use this license token; contact the DTIT administrator.',
    invalid_token: 'The stored license token is invalid or corrupted. Activate again with a valid key.',
    invalid_claims: 'The license token contains invalid claims. Contact the DTIT administrator.',
    wrong_product: 'This license was issued for a different product.',
    wrong_device: 'This license is bound to a different device.',
    license_expired: 'This license has expired. Enter a renewed activation key.',
    offline_grace_expired: 'The offline grace period has ended. Connect to the licensing server and reactivate.',
    clock_rollback_detected: 'The system clock moved backwards. Correct the Windows date and time, then refresh.',
    not_yet_valid: 'This license is not valid yet. Check the activation date with the administrator.',
  };
  return status ? messages[status] || null : null;
}

function formatDate(value: number | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString();
}

export function LicenseDialog() {
  const [open, setOpen] = useState(false);
  const [trial, setTrial] = useState<TrialStatus | null>(null);
  const [device, setDevice] = useState<InstallationIdentity | null>(null);
  const [modes, setModes] = useState({ offlineAvailable: false, onlineAvailable: false });
  const [key, setKey] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [serverBusy, setServerBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = async () => {
    const api = window.electronAPI?.licensing;
    if (!api) return;
    try {
      const [status, identity, configuration] = await Promise.all([api.getTrialStatus(), api.getHardwareIdentity(), api.getConfiguration()]);
      setTrial(status);
      setDevice(identity);
      setModes(configuration);
      setServerUrl(configuration.serverUrl || '');
      if (status.status !== 'trial_active') setOpen(true);
    } catch {
      setError('Licensing service is unavailable in this application build.');
    }
  };

  useEffect(() => { void refresh(); }, []);

  const saveServer = async () => {
    if (serverBusy) return;
    setServerBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.electronAPI?.licensing?.setServerUrl(serverUrl.trim());
      setServerUrl(result?.serverUrl || serverUrl.trim());
      setNotice('License Server address saved on this PC.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the License Server address.');
    } finally { setServerBusy(false); }
  };

  const useLicenseServerPort = () => {
    try {
      const url = new URL(serverUrl.trim().includes('://') ? serverUrl.trim() : `https://${serverUrl.trim()}`);
      url.protocol = 'https:';
      url.port = '8788';
      url.pathname = '';
      url.search = '';
      url.hash = '';
      setServerUrl(url.origin);
      setError(null);
      setNotice('Address corrected to the DTIT License Server HTTPS endpoint. Save it, then test the connection.');
    } catch {
      setError('Enter the License Server computer name first, for example https://MAX:8788.');
    }
  };

  const isLicensePortMismatch = (() => {
    try {
      const url = new URL(serverUrl.trim());
      return url.protocol === 'http:' || (url.port !== '8788' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1');
    } catch { return false; }
  })();

  const testServer = async () => {
    if (serverBusy) return;
    setServerBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.electronAPI?.licensing?.testServer(serverUrl.trim());
      if (result?.ok) setNotice(result.message || 'License Server is reachable.');
      else setError(result?.message || 'License Server connection test failed.');
    } catch {
      setError('Could not test the License Server connection.');
    } finally { setServerBusy(false); }
  };

  const activate = async () => {
    if (!key.trim() || busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.electronAPI?.licensing?.activateLicense(key.trim());
      if (!result || result.status !== 'activated') {
        setError(result?.message || 'Activation could not be completed.');
      } else {
        setNotice('License activated successfully.');
        setKey('');
        window.dispatchEvent(new Event('dtit:license-changed'));
        await refresh();
      }
    } catch {
      setError('Could not contact the licensing service. Check the server address, LAN connection and trusted certificate, then try again.');
    } finally {
      setBusy(false);
    }
  };


  const importOffline = async () => {
    if (busy) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await window.electronAPI?.licensing?.importOfflineLicense();
      if (!result || result.status !== 'activated') {
        if (result?.status !== 'cancelled') setError(result?.message || ('Offline license import failed: ' + (result?.status || 'unknown') + '.'));
      } else {
        setNotice('Offline license imported and verified successfully.');
        window.dispatchEvent(new Event('dtit:license-changed'));
        await refresh();
      }
    } catch {
      setError('Could not import the offline license file.');
    } finally {
      setBusy(false);
    }
  };

  const expired = trial && trial.status !== 'trial_active';
  return (
    <>
      <button
        type="button"
        className="license-status-trigger"
        onClick={() => setOpen(true)}
        title="View trial and activation status"
      >
        {trial?.status === 'license_active' ? `License: ${trial.plan || 'Active'}` : trial?.status === 'trial_active' ? `Trial: ${trial.remainingDays}d left` : 'Activate DTIT Repair AI'}
      </button>
      {open && (
        <div className="library-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="dtit-license-title">
          <div className="library-modal library-modal-wide dtit-license-modal">
            <div className="library-modal-title" id="dtit-license-title">DTIT Repair AI — License & Activation</div>
            <div className="library-modal-filename">
              {trial?.status === 'license_active'
                ? `Your ${trial.plan || 'paid'} license is active and bound to this device.`
                : trial?.status === 'trial_active'
                  ? 'Your free trial is active. You can continue using the application during this period.'
                  : expired
                    ? 'Your trial or license is no longer active. Enter a valid activation key to continue.'
                    : 'Checking your license status…'}
            </div>

            <div className="dtit-license-summary">
              <div><span>License status</span><strong>{trial?.status || 'Checking'}</strong></div>
              <div><span>Plan / trial</span><strong>{trial?.status === 'license_active' ? (trial.plan || 'Licensed') : trial ? `${trial.trialDays} days` : '—'}</strong></div>
              <div><span>{trial?.status === 'license_active' ? 'License expires' : 'Trial expires'}</span><strong>{formatDate(trial?.expiresAt ?? null)}</strong></div>
              <div><span>Days remaining</span><strong>{trial?.remainingDays ?? '—'}</strong></div>
              {trial?.offlineGraceUntil && <div><span>Offline grace until</span><strong>{formatDate(trial.offlineGraceUntil)}</strong></div>}
              {trial?.status === 'license_active' && <div><span>Activation mode</span><strong>{trial.activationMode === 'offline' ? 'Offline signed license' : 'Online activation'}</strong></div>}
            </div>

            {trial?.status === 'license_active' && trial.features?.length ? <div className="library-modal-field"><span>Licensed features</span><div className="dtit-license-device"><code>{trial.features.join(' · ')}</code></div></div> : null}

            {modes.onlineAvailable ? <div className="library-modal-field">
              <span>License Server Address</span>
              <input type="url" autoComplete="url" spellCheck={false} placeholder="https://DTIT-SERVER:8788" value={serverUrl} onChange={(event) => setServerUrl(event.target.value)} disabled={serverBusy || busy} />
              <small>DTIT License Server uses HTTPS port 8788. Correct address for this server: https://MAX:8788. Health check: https://MAX:8788/health (not /api/health). The Central Library web server uses a different port (8787). On this PC, open Start Menu → DTIT AI REPAIR → Trust DTIT License Server Certificate and approve only after the SHA-256 fingerprint matches the Server PC. Never import a private key.</small>
              {isLicensePortMismatch && <div className="library-modal-message-err" role="alert">This address does not look like the standard DTIT License Server HTTPS endpoint. Use HTTPS port 8788; do not use the Central Server port 8787.</div>}
              <div className="library-modal-actions">
                {isLicensePortMismatch && <button type="button" onClick={useLicenseServerPort} disabled={serverBusy || busy}>Correct to HTTPS :8788</button>}
                <button type="button" onClick={() => void testServer()} disabled={serverBusy || busy || !serverUrl.trim()}>{serverBusy ? 'Please wait…' : 'Test connection'}</button>
                <button type="button" onClick={() => void saveServer()} disabled={serverBusy || busy || !serverUrl.trim()}>Save Server Address</button>
              </div>
            </div> : null}

            {modes.onlineAvailable ? <div className="library-modal-field">
              <span>Activation key</span>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="DTIT-XXXX-XXXX-XXXX-XXXX"
                value={key}
                onChange={(event) => setKey(event.target.value.toUpperCase())}
                disabled={busy}
              />
              <small>Enter the activation key issued by your DTIT administrator. This option requires the online licensing server.</small>
            </div> : null}

            <div className="library-modal-field">
              <span>Device binding</span>
              <div className="dtit-license-device">
                <strong>{device?.status === 'ok' ? 'Installation identity ready' : 'Installation identity unavailable'}</strong>
                <code>{device?.fingerprint || (device?.code === 'installation_identity_unavailable' ? 'Windows secure storage is unavailable.' : device?.code === 'installation_identity_corrupt' ? 'Identity data is damaged. Contact DTIT support; do not delete it.' : device?.message || device?.code || 'Not detected')}</code>
                {device?.fingerprint && <button type="button" onClick={() => void navigator.clipboard?.writeText(device.fingerprint!)}>Copy Device ID</button>}
              </div>
            </div>

            {trial?.licenseStatus && licenseStatusMessage(trial.licenseStatus) && (
              <div className="library-modal-message-err" role="alert">{licenseStatusMessage(trial.licenseStatus)}</div>
            )}
            {error && <div className="library-modal-message-err" role="alert">{error}</div>}
            {notice && <div className="library-modal-message-ok" role="status">{notice}</div>}

            <div className="library-modal-actions">
              <button type="button" onClick={() => void refresh()} disabled={busy}>Refresh status</button>
              <button type="button" onClick={() => void importOffline()} disabled={busy || device?.status !== 'ok'}>{busy ? 'Please wait…' : 'Import offline .dtitlic'}</button>
              <button type="button" onClick={() => setOpen(false)} disabled={busy}>Close</button>
              {modes.onlineAvailable ? <button type="button" className="library-modal-save" onClick={() => void activate()} disabled={busy || key.trim().length < 8 || device?.status !== 'ok'}>{busy ? 'Activating…' : 'Activate online'}</button> : null}
            </div>
            <div className="dtit-license-footnote">
              A software-backed P-256 installation identity binds this license to this installation. TPM is optional. {modes.offlineAvailable ? 'Offline signed license import is available and does not require a server or internet connection.' : 'Offline license verification is not configured in this build.'} {modes.onlineAvailable ? 'Online activation is also available.' : 'Online activation is disabled in this build.'}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
