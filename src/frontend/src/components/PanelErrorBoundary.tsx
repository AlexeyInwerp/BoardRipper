import { Component, type ErrorInfo, type ReactNode } from 'react';
import type { MessageRef } from '../i18n';
import { log } from '../store/log-store';
import { useT } from '../i18n/react';

interface PanelErrorBoundaryProps {
  /** Human label used in the fallback + the log line (e.g. the panel name). */
  label?: string | MessageRef;
  children: ReactNode;
}

interface PanelErrorBoundaryState {
  error: Error | null;
}

/**
 * Per-panel error boundary. A single bad board file (or any render-time throw
 * inside one panel) must NOT white-screen the whole app — without this, an
 * uncaught exception in one Dockview panel unmounts the entire React tree.
 *
 * Wrap each panel component in App.tsx with this. On a throw it logs through
 * the scoped UI logger and renders a small "this panel crashed — reload"
 * fallback with a reset button that clears the error and re-mounts children.
 */
export class PanelErrorBoundary extends Component<
  PanelErrorBoundaryProps,
  PanelErrorBoundaryState
> {
  state: PanelErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): PanelErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const l = this.props.label; const where = l ? ` in panel '${typeof l === 'string' ? l : l.en}'` : '';
    log.ui.error(
      `Panel crashed${where}: ${error.message}`,
      error,
      info.componentStack ?? '',
    );
  }

  private reset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    if (this.state.error) {
      return <PanelErrorFallback label={this.props.label} error={this.state.error} onReset={this.reset} />;
    }
    return this.props.children;
  }
}

/** The fallback is a function component so it can take `useT()`; a class
 *  boundary cannot call hooks. */
// eslint-disable-next-line react-refresh/only-export-components -- the boundary class is this file's export; the fallback is private
function PanelErrorFallback({ label: labelProp, error, onReset }: { label?: string | MessageRef; error: Error; onReset: () => void }) {
  const t = useT();
  const label = typeof labelProp === 'string' || !labelProp ? labelProp : t(labelProp);
  const message = error.message || t('error.panel.generic', 'An unexpected error occurred while rendering this panel.');
  return (
    <div className="panel-error-boundary" data-testid="panel-error-boundary">
      <div className="panel-error-title">{t('error.panel.title', 'This panel crashed')}</div>
      <div className="panel-error-message">
        {label ? t('error.panel.message', '{panel}: {message}', { panel: label, message }) : message}
      </div>
      <button className="panel-error-reset" onClick={onReset}>
        {t('error.panel.reload', 'Reload panel')}
      </button>
    </div>
  );
}
