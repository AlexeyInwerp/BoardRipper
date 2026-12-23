import { useEffect, useState } from 'react';

type FeatureAccess = { status: string; plan: string | null; features: string[] };
type FeatureId = 'board_viewer' | 'pdf_viewer' | 'databank' | 'worklists' | 'schematic_ai' | 'mcp';

const LABELS: Record<FeatureId, string> = {
  board_viewer: 'Board Viewer',
  pdf_viewer: 'PDF Viewer',
  databank: 'Databank',
  worklists: 'Worklists',
  schematic_ai: 'AI Schematic Analyzer',
  mcp: 'MCP integrations',
};

/**
 * UI affordance only. The authoritative entitlement is the signed token and
 * backend middleware; this component prevents normal navigation into locked
 * panels and never treats a renderer-provided feature list as a grant source.
 */
export function FeatureGate({ feature, children }: { feature: FeatureId; children: React.ReactNode }) {
  const [access, setAccess] = useState<FeatureAccess | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let mounted = true;
    if (window.electronAPI?.centralClientMode) {
      fetch('/api/central/me', { cache: 'no-store' })
        .then(async response => { if (!response.ok) throw new Error('Central license status unavailable'); return response.json(); })
        .then(data => { if (mounted) setAccess({ status: data.license_status || 'license_unavailable', plan: data.plan || null, features: Array.isArray(data.features) ? data.features : [] }); })
        .catch(() => { if (mounted) setAccess({ status: 'license_unavailable', plan: null, features: [] }); })
        .finally(() => { if (mounted) setChecking(false); });
      return () => { mounted = false; };
    }
    const api = window.electronAPI?.licensing?.getFeatureAccess;
    if (!window.electronAPI) {
      setAccess({ status: 'web', plan: 'web', features: Object.keys(LABELS) });
      setChecking(false);
      return () => { mounted = false; };
    }
    const refresh = () => {
      if (!api) {
        setAccess({ status: 'unavailable', plan: null, features: [] });
        setChecking(false);
        return;
      }
      void api().then(value => {
        if (mounted) setAccess(value);
      }).catch(() => {
        if (mounted) setAccess({ status: 'unavailable', plan: null, features: [] });
      }).finally(() => {
        if (mounted) setChecking(false);
      });
    };
    refresh();
    window.addEventListener('dtit:license-changed', refresh);
    return () => {
      mounted = false;
      window.removeEventListener('dtit:license-changed', refresh);
    };
  }, [feature]);

  if (checking) return <div className="panel-empty-state" role="status">Checking feature permission…</div>;
  if (!access?.features.includes(feature)) {
    return (
      <div className="panel-empty-state" role="status" aria-live="polite">
        <strong>{LABELS[feature]} is not included in the current license.</strong>
        <p>Contact your DTIT administrator to upgrade or enable this feature.</p>
        <small>Permission status: {access?.status || 'unavailable'}</small>
      </div>
    );
  }
  return <>{children}</>;
}
