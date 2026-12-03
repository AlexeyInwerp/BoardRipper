import { useEffect, useRef, useState } from 'react';
import { fmtVersion } from '../store/update-store';
import { ReleaseNotes } from './ReleaseNotes';
import { useT, useLanguage } from '../i18n/react';
import { fmtBytes } from '../i18n';

/** The desktop app's version badge. Same look as the Docker build's
 *  UpdateBadge, but the state comes from the Electron main process
 *  (desktop/updater.js over window.electronAPI.updates): check a signed feed,
 *  download and verify this build's zip, swap it in when the app quits. */

function useDesktopUpdateState(): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => {
    const api = window.electronAPI?.updates;
    if (!api) return;
    let live = true;
    void api.getState().then(s => { if (live) setState(s); });
    const off = api.onState(s => setState(s));
    return () => { live = false; off(); };
  }, []);
  return state;
}

export function DesktopUpdateBadge() {
  const t = useT();
  const lang = useLanguage();
  const state = useDesktopUpdateState();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const api = window.electronAPI?.updates;
  if (!api || !state || !state.enabled) return null;

  const { phase, latest, progress } = state;
  const offered = phase === 'available' || phase === 'downloading' || phase === 'staging' || phase === 'ready' || phase === 'manual';
  const busy = phase === 'downloading' || phase === 'staging';
  // A skipped version stays in the dropdown but no longer draws attention.
  const highlight = offered && !(phase === 'available' && state.skipped === latest?.version);
  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : 0;
  const latestV = fmtVersion(latest?.version);

  const badgeText = busy
    ? (phase === 'staging' ? /* i18n: narrow toolbar badge while the update is unpacked; one short word */ t('update.badge.preparing', 'Preparing…') : `${pct}%`)
    : phase === 'ready' ? /* i18n: narrow toolbar badge: the update installs on restart; one short word */ t('update.badge.restart', 'Restart') : null;

  const title = phase === 'ready'
    ? t('update.badge.ready', '{version} is ready — restart to install', { version: latestV })
    : busy ? t('update.badge.downloading', 'Downloading {version}', { version: latestV })
    : highlight ? t('update.badge.available', 'Update available: {version}', { version: latestV })
    : t('update.badge.current', '{version} — click to check', { version: fmtVersion(state.current) });

  return (
    <div className="update-badge-wrap" ref={ref}>
      <button
        data-testid="update-badge"
        data-update-phase={phase}
        className={`toolbar-btn toolbar-update-badge${highlight ? ' has-update' : ''}${busy ? ' is-updating' : ''}`}
        onClick={() => {
          if (!open && (phase === 'idle' || phase === 'error')) void api.check();
          setOpen(v => !v);
        }}
        title={title}
      >
        {badgeText !== null
          ? <span>{badgeText}</span>
          : highlight
            ? (
              <span className="update-badge-swap" aria-hidden="true">
                <span className="swap-version" translate="no">{latestV}</span>
                <span className="swap-word">{t('update.badge.word', 'Update')}</span>
              </span>
            )
            : <span translate="no">{fmtVersion(state.current)}</span>}
      </button>

      {open && (
        <div className="update-dropdown" data-testid="update-dropdown">
          <div className="update-dropdown-header">
            <div className="update-dropdown-header-main">
              <span>{offered ? (phase === 'ready' ? t('update.header.ready', 'Update ready') : t('update.header.available', 'Update available')) : fmtVersion(state.current)}</span>
              {offered && <span className="update-dropdown-version-tag" translate="no">{latestV}</span>}
            </div>
            <button className="update-dropdown-close" onClick={() => setOpen(false)}>x</button>
          </div>

          {offered && latest?.notes && (
            <details className="update-dropdown-notes" data-testid="update-whats-new">
              <summary>{t('update.whatsNew', 'What\'s new in {version}', { version: latestV })}</summary>
              <div className="update-dropdown-body">
                <ReleaseNotes notes={latest.notes} />
              </div>
            </details>
          )}

          {phase === 'checking' && (
            <div className="update-dropdown-body"><p>{t('update.checking', 'Checking for updates…')}</p></div>
          )}
          {phase === 'idle' && (
            <div className="update-dropdown-body"><p>{t('update.latest', 'You are on the latest version.')}</p></div>
          )}
          {phase === 'error' && (
            <div className="update-dropdown-body" data-testid="update-error">
              <p>{t('update.lastFailed', 'The last update attempt failed.')}</p>
              <p className="update-progress-error" translate="no">{state.error}</p>
            </div>
          )}
          {busy && (
            <div className="update-dropdown-body" data-testid="update-progress">
              <p>{phase === 'staging' ? t('update.verifying', 'Verifying and unpacking…') : t('update.downloadingVersion', 'Downloading {version}…', { version: latestV })}</p>
              <div className="update-dropdown-meter"><div style={{ width: `${phase === 'staging' ? 100 : pct}%` }} /></div>
              {progress && phase === 'downloading' && (
                <p className="update-dropdown-version">{/* i18n: download progress, e.g. "12.3 MB of 48.0 MB" */ t('update.bytesOf', '{received} of {total}', { received: fmtBytes(progress.received, lang), total: fmtBytes(progress.total, lang) })}</p>
              )}
            </div>
          )}
          {phase === 'ready' && (
            <div className="update-dropdown-body">
              <p>{t('update.readyBody', 'Downloaded and verified. It installs when BoardRipper quits; restart now to use it.')}</p>
            </div>
          )}
          {phase === 'manual' && (
            <div className="update-dropdown-body" data-testid="update-manual">
              <p>{/* i18n: {reason} is an English phrase from the updater, e.g. "this is a development run" */ t('update.manualBody', 'Downloaded and verified, but it cannot be installed automatically because {reason}.', { reason: state.manualReason })}</p>
              <p>{t('update.manualHint', 'Replace the app with the one in the downloaded zip.')}</p>
            </div>
          )}

          <div className="update-dropdown-actions">
            {phase === 'available' && (
              <button className="update-dropdown-btn" data-testid="update-install" onClick={() => void api.install()}>
                {t('update.downloadInstall', 'Download & Install')}
              </button>
            )}
            {phase === 'ready' && (
              <button className="update-dropdown-btn" data-testid="update-restart" onClick={() => void api.restart()}>
                {t('update.restartNow', 'Restart Now')}
              </button>
            )}
            {phase === 'manual' && (
              <button className="update-dropdown-btn" onClick={() => void api.reveal()}>
                {/* i18n: button: reveal the downloaded zip in the file manager */ t('update.showDownload', 'Show Download')}
              </button>
            )}
            {phase === 'error' && (
              <button className="update-dropdown-btn" onClick={() => void api.check()}>
                {t('update.checkAgain', 'Check Again')}
              </button>
            )}
            <div className="update-dropdown-actions-right">
              {offered && latest?.notes_url && (
                <a
                  className="update-dropdown-notes-link"
                  href={latest.notes_url}
                  onClick={(e) => { e.preventDefault(); void api.openNotes(); }}
                >
                  {t('update.releaseNotes', 'Release notes ↗')}
                </a>
              )}
              {phase === 'available' && state.skipped !== latest?.version && (
                <a
                  className="update-dropdown-notes-link"
                  href="#"
                  data-testid="update-skip"
                  onClick={(e) => { e.preventDefault(); void api.skip(); }}
                >
                  {t('update.skipVersion', 'Skip this version')}
                </a>
              )}
              <span className="update-dropdown-version" translate="no">
                {offered ? `${fmtVersion(state.current)} \u2192 ${latestV}` : fmtVersion(state.current)}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
