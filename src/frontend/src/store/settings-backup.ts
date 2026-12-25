import { localSettingsKeys } from './reset-local-settings';

export const SETTINGS_BACKUP_FORMAT = 'DTIT-SETTINGS-BACKUP';
export const SETTINGS_BACKUP_VERSION = 1;
export const AUTO_BACKUP_KEY = 'dtit-settings-auto-backup-v1';
const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
const SECRET_KEY_PATTERN = /(api.?key|token|secret|password|credential|auth)/i;

export interface SettingsBackup {
  format: typeof SETTINGS_BACKUP_FORMAT;
  version: typeof SETTINGS_BACKUP_VERSION;
  app: 'DTIT Repair AI';
  exportedAt: string;
  settings: Record<string, string>;
}

export interface SettingsBackupPreview {
  exportedAt: string;
  settingCount: number;
  keys: string[];
}

function eligibleKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key) keys.push(key);
  }
  return localSettingsKeys(keys).filter(key => !SECRET_KEY_PATTERN.test(key));
}

export function createSettingsBackup(storage: Storage = localStorage, now = new Date()): SettingsBackup {
  const settings: Record<string, string> = {};
  for (const key of eligibleKeys(storage).sort()) {
    const value = storage.getItem(key);
    if (value !== null) settings[key] = value;
  }
  return {
    format: SETTINGS_BACKUP_FORMAT,
    version: SETTINGS_BACKUP_VERSION,
    app: 'DTIT Repair AI',
    exportedAt: now.toISOString(),
    settings,
  };
}

export function serializeSettingsBackup(storage: Storage = localStorage): string {
  return JSON.stringify(createSettingsBackup(storage), null, 2);
}

export function parseSettingsBackup(raw: string): { backup: SettingsBackup; preview: SettingsBackupPreview } {
  if (new TextEncoder().encode(raw).byteLength > MAX_BACKUP_BYTES) {
    throw new Error('Backup file is larger than 10 MB.');
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('Backup is not valid JSON.'); }
  if (!value || typeof value !== 'object') throw new Error('Backup must be a JSON object.');
  const candidate = value as Record<string, unknown>;
  if (candidate.format !== SETTINGS_BACKUP_FORMAT) throw new Error('This is not a DTIT settings backup.');
  if (candidate.version !== SETTINGS_BACKUP_VERSION) throw new Error('Unsupported settings backup version.');
  if (!candidate.settings || typeof candidate.settings !== 'object' || Array.isArray(candidate.settings)) {
    throw new Error('Backup settings section is missing or invalid.');
  }
  const settings: Record<string, string> = {};
  for (const [key, item] of Object.entries(candidate.settings as Record<string, unknown>)) {
    if (!key.startsWith('boardripper-') || SECRET_KEY_PATTERN.test(key) || typeof item !== 'string') {
      throw new Error(`Backup contains an unsupported setting: ${key}`);
    }
    settings[key] = item;
  }
  const exportedAt = typeof candidate.exportedAt === 'string' && !Number.isNaN(Date.parse(candidate.exportedAt))
    ? candidate.exportedAt : 'Unknown';
  const backup: SettingsBackup = {
    format: SETTINGS_BACKUP_FORMAT,
    version: SETTINGS_BACKUP_VERSION,
    app: 'DTIT Repair AI',
    exportedAt,
    settings,
  };
  return { backup, preview: { exportedAt, settingCount: Object.keys(settings).length, keys: Object.keys(settings).sort() } };
}

export function restoreSettingsBackup(backup: SettingsBackup, storage: Storage = localStorage, now = new Date()): void {
  const before = createSettingsBackup(storage, now);
  storage.setItem(AUTO_BACKUP_KEY, JSON.stringify(before));
  for (const key of eligibleKeys(storage)) storage.removeItem(key);
  for (const [key, value] of Object.entries(backup.settings)) storage.setItem(key, value);
}
