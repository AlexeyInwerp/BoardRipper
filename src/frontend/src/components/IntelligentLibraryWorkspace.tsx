import { useEffect, useMemo, useRef, useState } from 'react';
import { useDatabank } from '../hooks/useDatabank';
import { databankStore, type DatabankFile, type FolderNode } from '../store/databank-store';
import { findExactPartWorkspaceMatches, type PartMatchReason } from '../store/part-workspace';
import { openLibraryFileById } from '../store/file-actions';
import { LibraryAssetViewer } from './LibraryAssetViewer';

type Props = { searchFilter?: string };

function FolderBranch({ node, selectedPath, onSelect, depth = 0, expandedPaths, onToggle }: {
  node: FolderNode; selectedPath: string; onSelect: (path: string) => void; depth?: number;
  expandedPaths: Set<string>; onToggle: (path: string) => void;
}) {
  const hasChildren = (node.children?.length ?? 0) > 0;
  const expanded = expandedPaths.has(node.path);
  return (
    <>
      <div className={`library-workspace-tree-row-wrap${selectedPath === node.path ? ' selected' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}>
        {hasChildren
          ? <button type="button" className="library-workspace-tree-toggle" aria-label={expanded ? `Collapse ${node.name}` : `Expand ${node.name}`} aria-expanded={expanded} onClick={() => onToggle(node.path)}>{expanded ? '▾' : '▸'}</button>
          : <span className="library-workspace-tree-toggle-placeholder">•</span>}
        <button type="button" className="library-workspace-tree-label" onClick={() => onSelect(node.path)} title={node.path}>{node.name || 'Library root'}</button>
      </div>
      {hasChildren && expanded && (node.children ?? []).map(child => (
        <FolderBranch key={child.path} node={child} selectedPath={selectedPath} onSelect={onSelect}
          depth={depth + 1} expandedPaths={expandedPaths} onToggle={onToggle} />
      ))}
    </>
  );
}
function matchReasonLabel(reason: PartMatchReason | undefined): string {
  if (reason === 'exact_board_number') return 'Board number';
  if (reason === 'exact_model') return 'Model';
  if (reason === 'exact_filename_token') return 'Filename token';
  return '';
}

function fileKindLabel(file: DatabankFile): string {
  if (file.file_type === 'board') return 'BoardView';
  if (file.file_type === 'pdf') return 'Schematic / PDF';
  if (file.file_type === 'bios') return 'BIOS';
  if (file.file_type === 'image') return 'Reference Image';
  return file.file_type;
}

/** Three-pane Explorer built on the existing authorized databank store. */
export function IntelligentLibraryWorkspace({ searchFilter = '' }: Props) {
  const { files, folderTree, filesVersion, selectedFileId, selectedFileDetail } = useDatabank();
  const [folderPath, setFolderPath] = useState('');
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set());
  const toggleFolder = (path: string) => setExpandedPaths(previous => {
    const next = new Set(previous);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });
  const [partQuery, setPartQuery] = useState('');
  const [selectedType, setSelectedType] = useState('all');
  const [asset, setAsset] = useState<{ file: File; kind: 'bios' | 'image'; fileId: number } | null>(null);
  const previewRequest = useRef(0);
  const detailRequest = useRef(0);
  const [pdfPreviewFailed, setPdfPreviewFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const matches = useMemo(() => findExactPartWorkspaceMatches(partQuery, files), [partQuery, filesVersion]);
  const matchedIds = useMemo(() => new Set(matches.map(match => match.file.id)), [matches]);
  const matchReasons = useMemo(() => new Map(matches.map(match => [match.file.id, match.reason])), [matches]);
  const typeCounts = useMemo(() => files.reduce((counts, file) => {
    counts[file.file_type] = (counts[file.file_type] ?? 0) + 1;
    return counts;
  }, {} as Record<string, number>), [files, filesVersion]);
  const visibleFiles = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return files.filter(file => {
      const inFolder = !folderPath || file.path === folderPath || file.path.startsWith(folderPath + '/');
      const inPart = !partQuery.trim() || matchedIds.has(file.id);
      const inType = selectedType === 'all' || file.file_type === selectedType;
      const inText = !q || file.filename.toLowerCase().includes(q) || file.path.toLowerCase().includes(q);
      return inFolder && inPart && inType && inText;
    }).sort((a, b) => a.filename.localeCompare(b.filename) || a.id - b.id);
  }, [files, filesVersion, folderPath, partQuery, matchedIds, selectedType, searchFilter]);

  // Store notifications can arrive before the next detail request resolves.
  // Never render the previous file's detail under the newly selected row.
  const selected = (selectedFileDetail?.id === selectedFileId ? selectedFileDetail : null)
    ?? files.find(file => file.id === selectedFileId) ?? null;

  // A preview belongs to one exact file selection. Invalidate pending reads and
  // revoke the previous viewer when selection changes so stale content cannot
  // appear under a different file's metadata.
  useEffect(() => {
    detailRequest.current += 1;
    previewRequest.current += 1;
    setAsset(null);
    setBusy(false);
    setError('');
    setPdfPreviewFailed(false);
  }, [selectedFileId]);

  const selectFile = async (file: DatabankFile) => {
    const request = ++detailRequest.current;
    previewRequest.current += 1;
    setAsset(null);
    setBusy(false);
    setError('');
    setPdfPreviewFailed(false);
    databankStore.selectFile(file.id);
    await databankStore.fetchFileDetail(file.id).catch(err => {
      if (detailRequest.current === request) setError(err instanceof Error ? err.message : String(err));
    });
  };

  const previewAsset = async () => {
    if (!selected || (selected.file_type !== 'bios' && selected.file_type !== 'image')) return;
    const fileId = selected.id;
    const request = ++previewRequest.current;
    setBusy(true); setError('');
    try {
      const file = await databankStore.fetchFileBuffer(selected);
      if (previewRequest.current === request) setAsset({ file, kind: selected.file_type, fileId });
    } catch (err) {
      if (previewRequest.current === request) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (previewRequest.current === request) setBusy(false);
    }
  };

  const openSelected = async () => {
    if (!selected) return;
    setBusy(true); setError('');
    try {
      await openLibraryFileById(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  };

  return (
    <div className="library-workspace" data-testid="intelligent-library-workspace">
      {asset && selectedFileId === asset.fileId && <LibraryAssetViewer file={asset.file} kind={asset.kind} onClose={() => setAsset(null)} />}
      <aside className="library-workspace-pane library-workspace-folders" aria-label="Folder Tree">
        <header className="library-workspace-pane-head"><strong>Folder Tree</strong><span>{folderTree ? 'Indexed folders' : 'Library'}</span></header>
        <button type="button" className={`library-workspace-tree-row${folderPath === '' ? ' selected' : ''}`} onClick={() => setFolderPath('')}>▣ All folders</button>
        {folderTree && <FolderBranch node={folderTree} selectedPath={folderPath} onSelect={setFolderPath} expandedPaths={expandedPaths} onToggle={toggleFolder} />}
        {!folderTree && <p className="library-workspace-muted">Folder tree is not available in this storage mode.</p>}
      </aside>

      <section className="library-workspace-pane library-workspace-files" aria-label="File List">
        <header className="library-workspace-pane-head"><strong>File List</strong><span>{visibleFiles.length} shown · {files.length} indexed</span></header>
        <div className="library-workspace-controls">
          <input aria-label="Match Part Number" placeholder="Enter Part Number (e.g. 48.4WQ02.001)"
            value={partQuery} onChange={e => setPartQuery(e.target.value)} />
          <select aria-label="File type filter" value={selectedType} onChange={e => setSelectedType(e.target.value)}>
            <option value="all">All types</option><option value="board">BoardView</option>
            <option value="pdf">Schematic / PDF</option><option value="bios">BIOS</option><option value="image">Reference Image</option>
          </select>
        </div>
        <div className="library-workspace-type-summary" aria-label="Indexed file totals">
          <span>BoardView {typeCounts.board ?? 0}</span><span>Schematic {typeCounts.pdf ?? 0}</span>
          <span>BIOS {typeCounts.bios ?? 0}</span><span>Images {typeCounts.image ?? 0}</span>
        </div>
        {partQuery.trim() && <div className="library-workspace-match-note" role="status">{matches.length} exact matches · fuzzy matches are not auto-selected</div>}
        <div className="library-workspace-file-list">
          {visibleFiles.map(file => (
            <button type="button" key={file.id} className={`library-workspace-file-row${selectedFileId === file.id ? ' selected' : ''}`}
              onClick={() => void selectFile(file)} onDoubleClick={() => void openLibraryFileById(file.id)}
              title={file.path}>
              <span className="library-workspace-file-type">{file.file_type === 'board' ? 'B' : file.file_type === 'pdf' ? 'PDF' : file.file_type === 'bios' ? 'BIOS' : 'IMG'}</span>
              <span className="library-workspace-file-name">{file.filename}<small>{fileKindLabel(file)} · {file.path}</small>{partQuery.trim() && matchReasons.has(file.id) && <small className="library-workspace-match-reason">Matched by {matchReasonLabel(matchReasons.get(file.id))}</small>}</span>
              <span className="library-workspace-file-size">{(file.size / 1024 / 1024).toFixed(2)} MB</span>
            </button>
          ))}
          {visibleFiles.length === 0 && <p className="library-workspace-muted">No files match this selection.</p>}
        </div>
      </section>

      <aside className="library-workspace-pane library-workspace-preview" aria-label="Preview and Details">
        <header className="library-workspace-pane-head"><strong>Preview / Details</strong><span>Read-only</span></header>
        {!selected ? <p className="library-workspace-muted">Select a file to inspect its details.</p> : (
          <div className="library-workspace-detail">
            <strong className="library-workspace-selected-name">{selected.filename}</strong>
            {selected.file_type === 'pdf' && selected.has_preview && !pdfPreviewFailed && (
              <div className="library-workspace-document-preview" aria-label="Schematic PDF preview">
                <img src={databankStore.previewUrl(selected) ?? undefined} alt={`Preview of ${selected.filename}`}
                  loading="lazy" onError={() => setPdfPreviewFailed(true)} />
              </div>
            )}
            <dl>
              <dt>Type</dt><dd>{fileKindLabel(selected)}</dd>
              <dt>Part / Board No.</dt><dd>{selected.board_number || '—'}</dd>
              <dt>Manufacturer</dt><dd>{selected.manufacturer || selected.board_manufacturer || '—'}</dd>
              <dt>Model</dt><dd>{selected.model || '—'}</dd>
              <dt>Format</dt><dd>{selected.format_id || selected.extension || '—'}</dd>
              <dt>Size</dt><dd>{(selected.size / 1024 / 1024).toFixed(2)} MB</dd>
              <dt>Path</dt><dd className="library-workspace-path">{selected.path}</dd>
              {selectedFileDetail?.bindings?.length ? <><dt>Linked files</dt><dd>{selectedFileDetail.bindings.length}</dd></> : null}
            </dl>
            <div className="library-workspace-actions">
              {(selected.file_type === 'board' || selected.file_type === 'pdf') &&
                <button type="button" onClick={() => void openSelected()} disabled={busy}>Open in Viewer</button>}
              {(selected.file_type === 'bios' || selected.file_type === 'image') &&
                <button type="button" onClick={() => void previewAsset()} disabled={busy}>{busy ? 'Loading…' : selected.file_type === 'bios' ? 'Preview BIOS (read-only)' : 'Preview Image'}</button>}
            </div>
            {error && <p role="alert" className="library-workspace-error">{error}</p>}
          </div>
        )}
      </aside>
    </div>
  );
}
