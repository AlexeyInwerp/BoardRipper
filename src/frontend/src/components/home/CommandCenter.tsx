import { useSyncExternalStore } from 'react';
import {
  IconBooks, IconCircuitBoard, IconFileTypePdf, IconCpu, IconPhoto,
  IconSearch, IconBrain, IconTool, IconFolderOpen, IconSettings,
  IconServer, IconActivity, IconChevronRight,
} from '@tabler/icons-react';
import { useT } from '../../i18n/react';
import { useDatabank } from '../../hooks/useDatabank';
import { boardStore } from '../../store/board-store';
import { pdfStore } from '../../store/pdf-store';
import { showSidebarTab } from '../Sidebar.utils';
import { firstRunStore } from '../../store/first-run-store';

const boardSnapshot = () => boardStore.tabs.length;
const pdfSnapshot = () => pdfStore.loadedFileNames.length;

function useOpenViewerCounts() {
  const boards = useSyncExternalStore(cb => boardStore.subscribe(cb), boardSnapshot);
  const pdfs = useSyncExternalStore(cb => pdfStore.subscribe(cb), pdfSnapshot);
  return { boards, pdfs };
}

function ModuleCard({ icon: Icon, title, detail, tone, onClick }: {
  icon: typeof IconBooks; title: string; detail: string; tone: string; onClick: () => void;
}) {
  return (
    <button type="button" className={`cc-module cc-${tone}`} onClick={onClick}>
      <span className="cc-module-icon"><Icon size={27} stroke={1.8} /></span>
      <span className="cc-module-copy"><strong>{title}</strong><small>{detail}</small></span>
      <IconChevronRight className="cc-module-arrow" size={17} />
    </button>
  );
}

export function CommandCenter() {
  const t = useT();
  const { stats, backendAvailable, scanStatus } = useDatabank();
  const open = useOpenViewerCounts();
  const libraryReady = backendAvailable || stats !== null;

  return (
    <section className="command-center" aria-label={t('home.commandCenter.title', 'DTIT Repair AI Command Center')}>
      <div className="cc-hero">
        <div className="cc-hero-copy">
          <div className="cc-eyebrow"><span className="cc-live-dot" /> {t('home.commandCenter.eyebrow', 'REPAIR WORKSPACE')}</div>
          <h1>DTIT Repair <em>AI</em></h1>
          <p>{t('home.commandCenter.subtitle', 'Motherboard diagnostics, BoardView, schematics and repair intelligence in one workspace.')}</p>
          <div className="cc-hero-actions">
            <button type="button" className="cc-primary" onClick={() => showSidebarTab('library')}>
              <IconBooks size={17} /> {t('home.commandCenter.openLibrary', 'Open Library')}
            </button>
            <button type="button" className="cc-secondary" onClick={() => firstRunStore.show()}>
              <IconFolderOpen size={17} /> {t('home.commandCenter.setupLibrary', 'Library Setup')}
            </button>
          </div>
        </div>
        <div className="cc-hero-chip" aria-hidden="true"><IconCircuitBoard size={104} stroke={1} /></div>
      </div>

      <div className="cc-stat-row">
        <div className="cc-stat"><IconCircuitBoard/><span><strong>{stats?.boards?.toLocaleString() ?? '—'}</strong><small>{t('home.commandCenter.boards', 'BoardView files')}</small></span></div>
        <div className="cc-stat"><IconFileTypePdf/><span><strong>{stats?.pdfs?.toLocaleString() ?? '—'}</strong><small>{t('home.commandCenter.schematics', 'PDF / Schematics')}</small></span></div>
        <div className="cc-stat"><IconActivity/><span><strong>{open.boards + open.pdfs}</strong><small>{t('home.commandCenter.openPanels', 'Open viewer tabs')}</small></span></div>
        <div className="cc-stat"><IconServer/><span><strong>{backendAvailable ? t('home.commandCenter.connected', 'Connected') : t('home.commandCenter.local', 'Local / Offline')}</strong><small>{t('home.commandCenter.vault', 'Library service')}</small></span></div>
      </div>

      <div className="cc-section-heading">
        <div><span>{t('home.commandCenter.modules', 'WORKSPACE MODULES')}</span><small>{t('home.commandCenter.modulesHint', 'Choose where to continue')}</small></div>
      </div>
      <div className="cc-module-grid">
        <ModuleCard icon={IconCircuitBoard} title={t('home.commandCenter.board', 'BoardView Viewer')} detail={t('home.commandCenter.boardDetail', 'Board layout and component lookup')} tone="blue" onClick={() => showSidebarTab('library')} />
        <ModuleCard icon={IconFileTypePdf} title={t('home.commandCenter.schematic', 'Schematic Viewer')} detail={t('home.commandCenter.schematicDetail', 'PDF schematics and page search')} tone="red" onClick={() => showSidebarTab('library')} />
        <ModuleCard icon={IconCpu} title={t('home.commandCenter.bios', 'BIOS / Firmware')} detail={t('home.commandCenter.biosDetail', 'Browse protected firmware files')} tone="violet" onClick={() => showSidebarTab('library')} />
        <ModuleCard icon={IconPhoto} title={t('home.commandCenter.images', 'Images / Reference')} detail={t('home.commandCenter.imagesDetail', 'Board photos and repair references')} tone="green" onClick={() => showSidebarTab('library')} />
        <ModuleCard icon={IconSearch} title={t('home.commandCenter.search', 'Data Search & Lookup')} detail={t('home.commandCenter.searchDetail', 'Find by model, board or file name')} tone="cyan" onClick={() => showSidebarTab('library')} />
        <ModuleCard icon={IconBrain} title={t('home.commandCenter.ai', 'AI Schematic Assistant')} detail={t('home.commandCenter.aiDetail', 'Open schematic intelligence tools')} tone="amber" onClick={() => showSidebarTab('assistant')} />
        <ModuleCard icon={IconTool} title={t('home.commandCenter.tools', 'Repair Tools')} detail={t('home.commandCenter.toolsDetail', 'Calculators and diagnostic utilities')} tone="pink" onClick={() => showSidebarTab('tools')} />
        <ModuleCard icon={IconSettings} title={t('home.commandCenter.settings', 'Workspace Settings')} detail={t('home.commandCenter.settingsDetail', 'Display, behaviour and preferences')} tone="slate" onClick={() => showSidebarTab('settings')} />
      </div>

      <div className="cc-bottom-row">
        <div className="cc-info-card">
          <div className="cc-info-title"><IconServer size={18}/>{t('home.commandCenter.serviceTitle', 'Central Library')}</div>
          <p>{libraryReady ? t('home.commandCenter.serviceReady', 'Library status is available. File totals above are populated from the connected library index.') : t('home.commandCenter.serviceWait', 'Waiting for library service. Local viewer functions remain available where supported.')}</p>
          {scanStatus?.running && <span className="cc-scan-state"><i />{t('home.commandCenter.scanning', 'Library scan in progress')}</span>}
        </div>
        <div className="cc-info-card">
          <div className="cc-info-title"><IconActivity size={18}/>{t('home.commandCenter.workflowTitle', 'Recommended workflow')}</div>
          <p>{t('home.commandCenter.workflow', 'Search a board model → open BoardView and schematic → synchronize component / net lookup → record findings in your project notes.')}</p>
        </div>
      </div>
    </section>
  );
}
