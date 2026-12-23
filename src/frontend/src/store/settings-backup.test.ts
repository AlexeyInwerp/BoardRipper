import { describe, expect, it } from 'vitest';
import { AUTO_BACKUP_KEY, createSettingsBackup, parseSettingsBackup, restoreSettingsBackup, serializeSettingsBackup } from './settings-backup';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(k: string) { return this.data.get(k) ?? null; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  removeItem(k: string) { this.data.delete(k); }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
}

describe('settings backup', () => {
  it('exports settings but excludes user data and credentials', () => {
    const storage = new MemoryStorage();
    storage.setItem('boardripper-theme', 'dark');
    storage.setItem('boardripper-api-key', 'secret');
    storage.setItem('boardripper-history', 'history');
    const backup = createSettingsBackup(storage);
    expect(backup.settings).toEqual({ 'boardripper-theme': 'dark' });
  });

  it('round-trips and restores settings with a pre-restore snapshot', () => {
    const storage = new MemoryStorage();
    storage.setItem('boardripper-theme', 'light');
    const parsed = parseSettingsBackup(serializeSettingsBackup(storage));
    storage.setItem('boardripper-theme', 'dark');
    storage.setItem('boardripper-layout', 'split');
    restoreSettingsBackup(parsed.backup, storage);
    expect(storage.getItem('boardripper-theme')).toBe('light');
    expect(storage.getItem('boardripper-layout')).toBeNull();
    expect(storage.getItem(AUTO_BACKUP_KEY)).toContain('boardripper-theme');
  });

  it('rejects malformed, unsupported and unsafe backups', () => {
    expect(() => parseSettingsBackup('{bad')).toThrow('valid JSON');
    expect(() => parseSettingsBackup(JSON.stringify({ format: 'OTHER', version: 1, settings: {} }))).toThrow('not a DTIT');
    expect(() => parseSettingsBackup(JSON.stringify({ format: 'DTIT-SETTINGS-BACKUP', version: 9, settings: {} }))).toThrow('version');
    expect(() => parseSettingsBackup(JSON.stringify({ format: 'DTIT-SETTINGS-BACKUP', version: 1, settings: { 'boardripper-api-key': 'secret' } }))).toThrow('unsupported setting');
  });
});
