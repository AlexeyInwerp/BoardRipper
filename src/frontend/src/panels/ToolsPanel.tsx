import { useDatabank } from '../hooks/useDatabank';
import { useT } from '../i18n/react';
import { msg, type MessageRef } from '../i18n';
import { ensureDatabaseEditorPanel } from '../store/dockview-api';
import { ResistorColorTool } from './tools/ResistorColorTool';
import { SmdResistorTool } from './tools/SmdResistorTool';
import { CapacitorTool } from './tools/CapacitorTool';
import { WorklistsTool } from './tools/WorklistsTool';
import { PartCompareTool } from './tools/PartCompareTool';
// Which tool is open lives outside this component so the board right-click can
// navigate straight to Part comparison. See `tools/tools-nav.ts`.
import { setActiveTool, useActiveTool, type ToolId } from './tools/tools-nav';

import { LazyTool } from './tools/LazyTool';

// The VRAM decoder brings its catalog (~100 KB) with it; fetched when opened.
const loadVramDecoder = () => import('./tools/VramDecoderTool');
const loadChipCodeDecoder = () => import('./tools/ChipCodeDecoderTool');

/** Title of each tool: the Tools list entry and the back link above an open tool. */
const TOOL_TITLES: Record<ToolId, MessageRef> = {
  resistor: msg('tools.resistor.title', 'Resistor color-band'),
  smd: msg('tools.smd.title', 'SMD resistor code'),
  capacitor: msg('tools.capacitor.title', 'Capacitor converter'),
  // i18n: tool name; VRAM = the memory chips on a graphics card, "marking" = what is printed on a chip
  vram: msg('tools.vram.title', 'VRAM marking decoder'),
  // i18n: tool name; "code" = what is printed on a processor or chipset
  chipcode: msg('tools.chip.title', 'CPU and chipset code decoder'),
  worklists: msg('tools.worklists.title', 'Worklists'),
  partcompare: msg('tools.compare.title', 'Part comparison'),
};

const CALCULATORS: { id: ToolId; hint: MessageRef }[] = [
  // i18n: one-line hint under the calculator's name; "4 / 5 / 6-band" are resistor colour-band counts
  { id: 'resistor', hint: msg('tools.resistor.hint', '4 / 5 / 6-band to ohms') },
  // i18n: "103, 4R7, 01C" are example SMD resistor codes — keep them
  { id: 'smd', hint: msg('tools.smd.hint', '103, 4R7, 01C to ohms') },
  { id: 'capacitor', hint: msg('tools.capacitor.hint', 'convert pF / nF / µF') },
  // i18n: one-line hint under the tool's name; D8BGX and K4ZAF325BC are example chip markings — keep them
  { id: 'vram', hint: msg('tools.vram.hint', 'D8BGX, K4ZAF325BC to type, size, speed') },
  // i18n: one-line hint under the tool's name; SRKMA and 100-000000295 are example chip codes — keep them
  { id: 'chipcode', hint: msg('tools.chip.hint', 'SRKMA, 100-000000295 to model, socket') },
];

export function ToolsPanel() {
  const t = useT();
  const activeTool = useActiveTool();
  const { backendAvailable } = useDatabank();

  if (activeTool) {
    return (
      <div className="tools-panel" data-testid="tools-panel">
        <button
          className="tools-back"
          data-testid="tools-back"
          onClick={() => setActiveTool(null)}
        >
          {/* i18n: back link above an open tool; {tool} is the tool's name */ t('tools.back', '← Tools / {tool}', { tool: t(TOOL_TITLES[activeTool]) })}
        </button>
        <div className="tools-tool-body">
          {activeTool === 'resistor' && <ResistorColorTool />}
          {activeTool === 'smd' && <SmdResistorTool />}
          {activeTool === 'capacitor' && <CapacitorTool />}
          {activeTool === 'vram' && <LazyTool load={loadVramDecoder} base={import.meta.url} />}
          {activeTool === 'chipcode' && <LazyTool load={loadChipCodeDecoder} base={import.meta.url} />}
          {activeTool === 'worklists' && <WorklistsTool />}
          {activeTool === 'partcompare' && <PartCompareTool />}
        </div>
      </div>
    );
  }

  return (
    <div className="tools-panel" data-testid="tools-panel">
      <div className="tools-group-label">{t('tools.group.calculators', 'Calculators')}</div>
      {CALCULATORS.map(c => (
        <button
          key={c.id}
          className="tools-entry"
          data-testid={`tools-entry-${c.id}`}
          onClick={() => setActiveTool(c.id)}
        >
          <span className="tools-entry-text">
            {t(TOOL_TITLES[c.id])}
            <small>{t(c.hint)}</small>
          </span>
        </button>
      ))}

      <div className="tools-group-label">{/* i18n: group heading for the non-calculator tools */ t('tools.group.workbench', 'Workbench')}</div>
      <button
        className="tools-entry"
        data-testid="tools-entry-partcompare"
        onClick={() => setActiveTool('partcompare')}
      >
        <span className="tools-entry-text">
          {t(TOOL_TITLES.partcompare)}
          <small>{t('tools.compare.hint', 'one component\'s pinout across two open boards')}</small>
        </span>
      </button>
      <button
        className="tools-entry"
        data-testid="tools-entry-worklists"
        onClick={() => setActiveTool('worklists')}
      >
        <span className="tools-entry-text">
          {t(TOOL_TITLES.worklists)}
          <small>{t('tools.worklists.hint', 'every worklist stored on this device')}</small>
        </span>
      </button>
      {backendAvailable && (
        <button
          className="tools-entry"
          data-testid="tools-entry-dbeditor"
          onClick={ensureDatabaseEditorPanel}
        >
          <span className="tools-entry-text">{t('tools.dbEditor.title', 'Database Editor')}</span>
          <span className="tools-entry-status">{/* i18n: status tag beside a tool that opens as its own panel instead of inline */ t('tools.opensPanel', 'opens panel')}</span>
        </button>
      )}
      <div className="tools-entry tools-entry-soon" aria-disabled="true">
        <span className="tools-entry-text">{t('tools.wiki.title', 'Wiki')}</span>
        <span className="tools-entry-status">{/* i18n: status tag: this tool is not available yet */ t('tools.soon', 'soon')}</span>
      </div>
    </div>
  );
}
