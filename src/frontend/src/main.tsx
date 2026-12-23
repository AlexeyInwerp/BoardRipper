import './polyfills';
// Must precede any renderer creation: swaps PixiJS's `new Function` uniform
// parsers for eval-free ones. Lets the hosted lite build's CSP drop
// 'unsafe-eval' (deploy/boardripper-web.htaccess) — the only reason it was there.
import 'pixi.js/unsafe-eval';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { CentralAuthGate } from './components/CentralAuthGate';
import { CentralConnectionDialog } from './components/CentralConnectionDialog';
import { RootErrorBoundary } from './components/RootErrorBoundary';
import { installTranslateGuard } from './dom-translate-guard';
import { installBrowserZoomBlock } from './store/browser-zoom-block';
import { startMcpBridgeIfEnabled } from './store/mcp-bridge';
import { initSessionStore } from './store/session-store';
import { installStaleBuildGuard } from './store/stale-build';
import { applyDocumentLanguage } from './i18n';

// The boot gate in index.html has already written its message into #root when
// this is set; mounting would paint the app over it and then fail somewhere
// deeper. Nothing below this line runs on an unsupported browser.
if (!window.__brUnsupported) {
  // Before React mounts: the page translator must not be able to crash it (#36).
  installTranslateGuard();
  installBrowserZoomBlock();
  startMcpBridgeIfEnabled();
  initSessionStore();
  installStaleBuildGuard();
  applyDocumentLanguage();

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <RootErrorBoundary>
        <><CentralAuthGate><App /></CentralAuthGate><CentralConnectionDialog /></>
      </RootErrorBoundary>
    </StrictMode>
  );
}
