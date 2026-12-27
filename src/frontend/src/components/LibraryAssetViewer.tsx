import { useCallback, useEffect, useMemo, useState } from 'react';

type Props = {
  file: File;
  kind: 'bios' | 'image';
  onClose: () => void;
};

const PAGE_BYTES = 64 * 1024;
const HASH_LIMIT_BYTES = 256 * 1024 * 1024;

function hexDump(bytes: Uint8Array, baseOffset: number): string {
  const lines: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const chunk = bytes.subarray(offset, Math.min(offset + 16, bytes.length));
    const hex = Array.from(chunk, b => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
    const ascii = Array.from(chunk, b => b >= 32 && b <= 126 ? String.fromCharCode(b) : '.').join('');
    lines.push(`${(baseOffset + offset).toString(16).padStart(8, '0')}  ${hex}  ${ascii}`);
  }
  return lines.join('\\n');
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(2)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Read-only viewer for Library image and BIOS assets. Firmware is never executed or modified. */
export function LibraryAssetViewer({ file, kind, onClose }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  const [hex, setHex] = useState('');
  const [page, setPage] = useState(0);
  const [loadingPage, setLoadingPage] = useState(false);
  const [error, setError] = useState('');
  const [hash, setHash] = useState('');
  const [hashing, setHashing] = useState(false);
  const [hashError, setHashError] = useState('');
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);

  const pageCount = Math.max(1, Math.ceil(file.size / PAGE_BYTES));
  const pageStart = page * PAGE_BYTES;
  const pageEnd = Math.min(file.size, pageStart + PAGE_BYTES);

  useEffect(() => {
    // Clear data from the previous selection before the new file is read.
    // This prevents a brief stale BIOS dump or image URL during fast switching.
    setUrl(null);
    setHex('');
    setError('');
    setHash('');
    setHashError('');
    setPage(0);
    setZoom(100);
    setRotation(0);
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file, kind]);

  useEffect(() => {
    if (kind !== 'bios') return;
    let cancelled = false;
    setLoadingPage(true);
    file.slice(pageStart, pageEnd).arrayBuffer().then(buffer => {
      if (!cancelled) setHex(hexDump(new Uint8Array(buffer), pageStart));
    }).catch(() => {
      if (!cancelled) setError('Could not read this BIOS page.');
    }).finally(() => {
      if (!cancelled) setLoadingPage(false);
    });
    return () => { cancelled = true; };
  }, [file, kind, pageStart, pageEnd]);

  const calculateHash = useCallback(async () => {
    if (!globalThis.crypto?.subtle) {
      setHashError('SHA-256 is unavailable in this browser context. Use HTTPS or localhost.');
      return;
    }
    if (file.size > HASH_LIMIT_BYTES) {
      setHashError('For safety, in-browser SHA-256 is limited to files up to 256 MiB. Download the file and verify it with a trusted local SHA-256 tool.');
      return;
    }
    setHashing(true);
    setHashError('');
    setHash('');
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const value = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      setHash(value);
    } catch {
      setHashError('SHA-256 calculation failed.');
    } finally {
      setHashing(false);
    }
  }, [file]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (kind === 'bios' && event.key === 'ArrowLeft') setPage(p => Math.max(0, p - 1));
      if (kind === 'bios' && event.key === 'ArrowRight') setPage(p => Math.min(pageCount - 1, p + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, kind, pageCount]);

  const controlStyle = useMemo(() => ({
    color: 'inherit', border: '1px solid var(--border, #555)', borderRadius: 5,
    padding: '5px 9px', background: 'transparent', cursor: 'pointer', fontSize: 12,
  } as const), []);

  return (
    <div role="dialog" aria-modal="true" aria-label={kind === 'bios' ? 'BIOS read-only viewer' : 'Image viewer'}
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.82)', display: 'grid', placeItems: 'center', padding: 20 }}>
      <section onClick={event => event.stopPropagation()}
        style={{ width: 'min(1160px, 96vw)', height: 'min(860px, 94vh)', background: 'var(--panel-bg, #17191d)', color: 'var(--text, #eee)', border: '1px solid var(--border, #444)', borderRadius: 10, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border, #444)', flexWrap: 'wrap' }}>
          <strong style={{ flex: 1, minWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</strong>
          <span style={{ opacity: .7, fontSize: 11 }}>{kind === 'bios' ? 'READ ONLY · HEX VIEW' : 'IMAGE VIEW'}</span>
          {kind === 'bios' && url && <a href={url} download={file.name} style={{ ...controlStyle, textDecoration: 'none' }}>Download BIOS</a>}
          <button type="button" style={controlStyle} onClick={onClose} aria-label="Close viewer">Close</button>
        </header>

        {error ? <p role="alert" style={{ padding: 20 }}>{error}</p> : kind === 'image' ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 9, borderBottom: '1px solid var(--border, #444)', flexWrap: 'wrap' }}>
              <button type="button" style={controlStyle} onClick={() => setZoom(z => Math.max(25, z - 25))}>−</button>
              <span style={{ fontSize: 12, minWidth: 48, textAlign: 'center' }}>{zoom}%</span>
              <button type="button" style={controlStyle} onClick={() => setZoom(z => Math.min(300, z + 25))}>＋</button>
              <button type="button" style={controlStyle} onClick={() => setZoom(100)}>Fit / 100%</button>
              <button type="button" style={controlStyle} onClick={() => setRotation(r => (r + 270) % 360)}>Rotate left</button>
              <button type="button" style={controlStyle} onClick={() => setRotation(r => (r + 90) % 360)}>Rotate right</button>
              <span style={{ marginLeft: 'auto', fontSize: 11, opacity: .7 }}>{formatBytes(file.size)} · {file.type || 'Unknown image type'}</span>
            </div>
            <div style={{ flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', overflow: 'auto', padding: 16 }}>
              {url && <img src={url} alt={file.name} style={{ maxWidth: zoom === 100 ? '100%' : 'none', maxHeight: zoom === 100 ? '100%' : 'none', width: zoom === 100 ? 'auto' : `${zoom}%`, height: 'auto', objectFit: 'contain', transform: `rotate(${rotation}deg)`, transformOrigin: 'center center' }} />}
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 9, borderBottom: '1px solid var(--border, #444)', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, opacity: .8 }}>{formatBytes(file.size)} · Page {page + 1}/{pageCount} · Bytes {pageStart.toLocaleString()}–{pageEnd.toLocaleString()}</span>
              <span style={{ flex: 1 }} />
              <button type="button" style={controlStyle} disabled={page === 0 || loadingPage} onClick={() => setPage(p => Math.max(0, p - 1))}>Previous</button>
              <button type="button" style={controlStyle} disabled={page >= pageCount - 1 || loadingPage} onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))}>Next</button>
            </div>
            <div style={{ padding: '8px 14px', fontSize: 12, opacity: .75 }}>
              Showing {formatBytes(Math.max(0, pageEnd - pageStart))} of {formatBytes(file.size)}. Page preview is limited to 64 KiB; use Previous/Next or ←/→ keys to navigate.
              {' '}Firmware is displayed as data only; no flashing or execution is available here.
            </div>
            <pre aria-label="BIOS hexadecimal data" style={{ flex: 1, overflow: 'auto', margin: 0, padding: 14, font: '12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace', whiteSpace: 'pre', userSelect: 'text' }}>{loadingPage ? 'Reading BIOS data…' : hex || 'No data on this page.'}</pre>
            <div style={{ padding: 10, borderTop: '1px solid var(--border, #444)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" style={controlStyle} onClick={() => void calculateHash()} disabled={hashing}>{hashing ? 'Calculating SHA-256…' : 'Calculate SHA-256'}</button>
              {hash && <span style={{ fontSize: 11, overflowWrap: 'anywhere' }}>SHA-256: <code>{hash}</code></span>}
              {hashError && <span role="alert" style={{ color: '#e99', fontSize: 11 }}>{hashError}</span>}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
