import { useRef, useState } from 'react';
import { AUTO_BACKUP_KEY, parseSettingsBackup, restoreSettingsBackup, serializeSettingsBackup } from '../../store/settings-backup';

export function SettingsBackupSection() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ReturnType<typeof parseSettingsBackup>['preview'] | null>(null);
  const [pending, setPending] = useState<ReturnType<typeof parseSettingsBackup>['backup'] | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  function exportBackup() {
    try {
      const blob = new Blob([serializeSettingsBackup()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `dtit-settings-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setMessage('Settings backup exported. API keys and credentials are intentionally excluded.');
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not export settings.'); }
  }

  async function chooseBackup(file?: File) {
    setError(''); setMessage(''); setPreview(null); setPending(null);
    if (!file) return;
    try {
      const parsed = parseSettingsBackup(await file.text());
      setPreview(parsed.preview);
      setPending(parsed.backup);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read backup.'); }
  }

  function restore() {
    if (!pending) return;
    if (!window.confirm(`Restore ${preview?.settingCount ?? 0} settings from this backup? Current settings will first be saved as an automatic recovery snapshot. The app will reload.`)) return;
    try {
      restoreSettingsBackup(pending);
      setMessage('Backup restored. Reloading settings…');
      window.location.reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not restore backup.'); }
  }

  function restorePreviousSnapshot() {
    try {
      const raw = localStorage.getItem(AUTO_BACKUP_KEY);
      if (!raw) { setError('No automatic recovery snapshot is available.'); return; }
      const parsed = parseSettingsBackup(raw);
      if (!window.confirm(`Restore the previous settings snapshot containing ${parsed.preview.settingCount} settings? The app will reload.`)) return;
      restoreSettingsBackup(parsed.backup);
      window.location.reload();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not restore recovery snapshot.'); }
  }

  return (
    <section className="settings-cache-bar" aria-label="Settings backup and restore">
      <div className="settings-cache-bar-title">Settings backup &amp; restore</div>
      <p className="settings-cache-hint">Export editable application preferences to JSON, or restore a validated backup. Board files, history, favourites, MCP pairing and API credentials are not included.</p>
      <div className="settings-cache-bar-buttons">
        <button className="settings-cache-btn" onClick={exportBackup}>Export settings backup</button>
        <button className="settings-cache-btn" onClick={() => fileRef.current?.click()}>Choose backup to restore</button>
        <button className="settings-cache-btn" onClick={restorePreviousSnapshot}>Restore previous snapshot</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={e => { void chooseBackup(e.target.files?.[0]); e.currentTarget.value = ''; }} />
      </div>
      {preview && pending && (
        <div className="settings-cache-hint" role="status">
          <strong>Backup preview</strong>: {preview.settingCount} settings · exported {preview.exportedAt}
          <button className="settings-cache-btn" onClick={restore}>Confirm restore and reload</button>
        </div>
      )}
      {message && <p className="settings-cache-hint" role="status">{message}</p>}
      {error && <p className="settings-cache-hint" role="alert">{error}</p>}
    </section>
  );
}
