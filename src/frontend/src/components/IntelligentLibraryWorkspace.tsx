import { useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useDatabank } from '../hooks/useDatabank';
import type { DatabankFile, FolderNode } from '../store/databank-store';
import { findExactPartWorkspaceMatches, groupFilesByPartNumber, type PartMatchReason } from '../store/part-workspace';
import { openLibraryFileById } from '../store/file-actions';
import { databankStore } from '../store/databank-store';

function FolderTree({ node, selected, onSelect, depth = 0 }: {
  node: FolderNode; selected: string; onSelect: (path: string) => void; depth?: number;
}) {
  const [expanded, setExpanded] = useState(depth < 1);
  const children = node.children ?? [];
  return <div>
    <div style={{ display: 'flex', gap: 5, padding: '3px 4px', paddingLeft: 6 + depth * 12 }}>
      {children.length > 0 && <button type="button" aria-label={expanded ? `Collapse ${node.name}` : `Expand ${node.name}`} onClick={() => setExpanded(v => !v)}>{expanded ? '−' : '+'}</button>}
      <button type="button" aria-pressed={selected === node.path} onClick={() => onSelect(node.path)}>{node.name || 'Library root'}</button>
    </div>
    {expanded && children.map(child => <FolderTree key={child.path} node={child} selected={selected} onSelect={onSelect} depth={depth + 1} />)}
  </div>;
}

function visibleFiles(files: DatabankFile[], folderPath: string): DatabankFile[] {
  return files.filter(file => !folderPath || file.path === folderPath || file.path.startsWith(folderPath + '/'));
}

function reasonLabel(reason: PartMatchReason): string {
  return reason === 'exact_board_number' ? 'Board number' : reason === 'exact_model' ? 'Model' : 'Filename token';
}

/** Opt-in Explorer view. It deliberately supports the currently authorized board/PDF model only. */
export function IntelligentLibraryWorkspace() {
  const { files, filesVersion, folderTree, selectedFileId, selectedFileDetail } = useDatabank();
  const [folderPath, setFolderPath] = useState('');
  const [query, setQuery] = useState('');
  const [type, setType] = useState<'all' | 'board' | 'pdf' | 'bios' | 'image'>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pdfPreviewFailed, setPdfPreviewFailed] = useState(false);

  // A preview belongs to the currently selected file only. Clear its failure
  // state immediately when selection changes so a previous broken thumbnail
  // cannot suppress the next file's preview.
  useEffect(() => {
    setPdfPreviewFailed(false);
    setError('');
  }, [selectedFileId]);
  const matches = useMemo(() => findExactPartWorkspaceMatches(query, files), [query, filesVersion, files]);
  const matched = useMemo(() => new Map(matches.map(x => [x.file.id, x.reason])), [matches]);
  const partGroups = useMemo(() => groupFilesByPartNumber(visibleFiles(files, folderPath)), [files, folderPath]);
  const groupedFileIds = useMemo(() => new Map(partGroups.flatMap(group => group.files.map(file => [file.id, group.partNumber] as const))), [partGroups]);
  const visible = useMemo(() => files.filter(file =>
    (!folderPath || file.path === folderPath || file.path.startsWith(folderPath + '/')) &&
    (type === 'all' || file.file_type === type) &&
    (!query.trim() || matched.has(file.id))
  ).sort((a, b) => a.path.localeCompare(b.path) || a.id - b.id), [files, folderPath, type, query, matched]);
  const selected: DatabankFile | null = (selectedFileDetail?.id === selectedFileId ? selectedFileDetail : null)
    ?? files.find(file => file.id === selectedFileId) ?? null;

  const open = async (file: DatabankFile) => {
    setBusy(true); setError('');
    try { await openLibraryFileById(file.id); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };

  const handleFileListKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.classList.contains('intelligent-library-file')) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.intelligent-library-file:not(:disabled)'));
    const index = rows.indexOf(target as HTMLButtonElement);
    if (index < 0 || rows.length === 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows[next]?.focus();
  };

  return <section data-testid="intelligent-library-workspace" aria-label="Intelligent Library Workspace"
    className="intelligent-library-workspace">
    <aside aria-label="Folder Tree" style={{ overflow: 'auto', border: '1px solid var(--border-color, #777)', padding: 8 }}>
      <strong>Folder Tree</strong>
      <button type="button" onClick={() => setFolderPath('')} aria-pressed={!folderPath}>All folders</button>
      {folderTree ? <FolderTree node={folderTree} selected={folderPath} onSelect={setFolderPath} /> : <p>Folder tree unavailable in this storage mode.</p>}
    </aside>
    <section aria-label="File List" onKeyDown={handleFileListKeyDown} style={{ overflow: 'auto', border: '1px solid var(--border-color, #777)', padding: 8 }}>
      <strong>File List ({visible.length})</strong>
      <label>Part Number <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Exact Part Number" /></label>
      <label>Type <select value={type} onChange={e => setType(e.target.value as 'all' | 'board' | 'pdf')}><option value="all">All</option><option value="board">BoardView</option><option value="pdf">Schematic / PDF</option><option value="bios">BIOS (read-only)</option><option value="image">Reference Image</option></select></label>
      {query.trim() && <p role="status">{matches.length} exact matches; fuzzy matches are excluded.</p>}
      {visible.map(file => <button type="button" key={file.id} onClick={() => databankStore.selectFile(file.id)} onDoubleClick={() => void open(file)} aria-pressed={selectedFileId === file.id} disabled={busy}
        className={`intelligent-library-file${selectedFileId === file.id ? ' selected' : ''}`}>
        <strong>{file.filename}</strong><small style={{ display: 'block' }}>{file.file_type === 'board' ? 'BoardView' : file.file_type === 'pdf' ? 'Schematic / PDF' : file.file_type === 'bios' ? 'BIOS · read-only' : 'Reference Image · read-only'} · {file.path}</small>
        {matched.has(file.id) && <small>Matched by {reasonLabel(matched.get(file.id)!)}</small>}
        {groupedFileIds.has(file.id) && <small>Part group: {groupedFileIds.get(file.id)}</small>}
      </button>)}
      {visible.length === 0 && <p>No files match this selection.</p>}
    </section>
    <aside aria-label="Preview and Details" style={{ overflow: 'auto', border: '1px solid var(--border-color, #777)', padding: 8 }}>
      <strong>Preview / Details</strong>
      {selected ? <><h3>{selected.filename}</h3>
        {selected.file_type === 'pdf' && selected.has_preview && !pdfPreviewFailed && databankStore.previewUrl(selected) && (
          <div aria-label="Schematic PDF preview" style={{ margin: '8px 0', maxHeight: 280, overflow: 'auto', border: '1px solid var(--border-color, #777)' }}>
            <img src={databankStore.previewUrl(selected) ?? undefined} alt={`Preview of ${selected.filename}`}
              loading="lazy" style={{ display: 'block', maxWidth: '100%', height: 'auto', margin: '0 auto' }}
              onError={() => setPdfPreviewFailed(true)} />
          </div>
        )}
        <dl>
        <dt>Type</dt><dd>{selected.file_type === 'board' ? 'BoardView' : selected.file_type === 'pdf' ? 'Schematic / PDF' : selected.file_type === 'bios' ? 'BIOS · read-only' : 'Reference Image · read-only'}</dd>
        <dt>Board number</dt><dd>{selected.board_number || '—'}</dd>
        <dt>Model</dt><dd>{selected.model || '—'}</dd>
        <dt>Path</dt><dd>{selected.path}</dd>
        {selectedFileDetail?.id === selected.id && selectedFileDetail.bindings.length > 0 && <><dt>Linked files</dt><dd>{selectedFileDetail.bindings.length}</dd></>}
      </dl>{(selected.file_type === 'board' || selected.file_type === 'pdf') ? <button type="button" onClick={() => void open(selected)} disabled={busy}>Open in Viewer</button> : <p role="status">Read-only asset indexed. Secure preview will be enabled after Central ACL-backed preview routing is validated.</p>}</> : <p>Select a file to inspect details.</p>}
      {error && <p role="alert">{error}</p>}
    </aside>
  </section>;
}
