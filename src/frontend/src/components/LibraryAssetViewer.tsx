import { useEffect, useState } from 'react';

type Props = {
  file: File;
  kind: 'bios' | 'image';
  onClose: () => void;
};

const MAX_HEX_BYTES = 64 * 1024;

function hexDump(bytes: Uint8Array): string {
  const lines: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const chunk = bytes.subarray(offset, Math.min(offset + 16, bytes.length));
    const hex = Array.from(chunk, b => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
    const ascii = Array.from(chunk, b => b >= 32 && b <= 126 ? String.fromCharCode(b) : '.').join('');
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${hex}  ${ascii}`);
  }
  return lines.join('\\n');
}

/** Read-only viewer for Library image and BIOS assets. Firmware is never executed or modified. */
export function LibraryAssetViewer({ file, kind, onClose }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [hex, setHex] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (kind === 'image') {
      if (!file.type.startsWith('image/')) {
        setError('This file is not identified as a supported image.');
        return;
      }
      const next = URL.createObjectURL(file);
      setUrl(next);
      return () => URL.revokeObjectURL(next);
    }

    const downloadUrl = URL.createObjectURL(file);
    setUrl(downloadUrl);
    let cancelled = false;
    file.slice(0, MAX_HEX_BYTES).arrayBuffer().then(buffer => {
      if (cancelled) return;
      setHex(hexDump(new Uint8Array(buffer)));
      setTruncated(file.size > MAX_HEX_BYTES);
    }).catch(() => {
      if (!cancelled) setError('Could not read this BIOS file.');
    });
    return () => { cancelled = true; URL.revokeObjectURL(downloadUrl); };
  }, [file, kind]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={kind === 'bios' ? 'BIOS read-only viewer' : 'Image viewer'}
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.78)', display: 'grid', placeItems: 'center', padding: 20 }}
    >
      <section
        onClick={event => event.stopPropagation()}
        style={{ width: 'min(1100px, 96vw)', height: 'min(820px, 92vh)', background: 'var(--panel-bg, #17191d)', color: 'var(--text, #eee)', border: '1px solid var(--border, #444)', borderRadius: 10, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        <header style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderBottom: '1px solid var(--border, #444)' }}>
          <strong style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</strong>
          <span style={{ opacity: .7, fontSize: 12 }}>{kind === 'bios' ? 'READ ONLY · HEX VIEW' : 'IMAGE VIEW'}</span>
          {kind === 'bios' && url && <a href={url} download={file.name} style={{ color: 'inherit', border: '1px solid var(--border, #555)', borderRadius: 5, padding: '5px 10px', textDecoration: 'none', fontSize: 13 }}>Download BIOS</a>}
          <button type="button" onClick={onClose} aria-label="Close viewer">Close</button>
        </header>
        {error ? <p role="alert" style={{ padding: 20 }}>{error}</p> : kind === 'image' ? (
          <div style={{ flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', overflow: 'auto', padding: 12 }}>
            {url && <img src={url} alt={file.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />}
          </div>
        ) : (
          <>
            <div style={{ padding: '8px 14px', fontSize: 12, opacity: .75 }}>
              {file.size.toLocaleString()} bytes · First {Math.min(file.size, MAX_HEX_BYTES).toLocaleString()} bytes
              {truncated ? ' shown; file preview limited to 64 KiB.' : ' shown.'}
              {' '}Firmware is displayed as data only; no flashing or execution is available here.
            </div>
            <pre style={{ flex: 1, overflow: 'auto', margin: 0, padding: 14, font: '12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace', whiteSpace: 'pre', userSelect: 'text' }}>{hex || 'Reading file…'}</pre>
          </>
        )}
      </section>
    </div>
  );
}
