import { Emitter } from './emitter';

export interface ContextMenuState {
  visible: boolean;
  screenX: number;
  screenY: number;
  /** Discriminator — board component right-click or PDF text right-click */
  source: 'board' | 'pdf';
  // Board-mode fields
  componentName: string;
  /** Every component under the click, smallest-first (includes componentName as
   *  [0]). One header action-row is rendered per entry so any stacked/overlapping
   *  part can be pinned or looked up directly (#23). */
  overlap: string[];
  /** Set when right-clicking a specific pin — enables chip+pin PDF search */
  pinId: string | null;
  /** Net name of the right-clicked pin */
  netName: string | null;
  /** Where on the board the click landed (board coordinates, the top root's
   *  frame) and which side the user is looking at — what "Mark this spot"
   *  stores. Set for every board right-click, on a part or on bare board. */
  boardSpot: { x: number; y: number; side: 'top' | 'bottom' | 'both'; net: string | null } | null;
  // PDF-mode fields
  /** Text-item string under the cursor when the menu opened */
  query: string;
  /** PDF filename the click originated in — used to exclude it from "Other PDFs" */
  originPdfFileName: string;
}

const emptyState: ContextMenuState = {
  visible: false,
  screenX: 0,
  screenY: 0,
  source: 'board',
  componentName: '',
  overlap: [],
  pinId: null,
  netName: null,
  boardSpot: null,
  query: '',
  originPdfFileName: '',
};

class ContextMenuStore extends Emitter {
  private _state: ContextMenuState = { ...emptyState };

  get state(): ContextMenuState {
    return this._state;
  }

  showBoard(
    screenX: number,
    screenY: number,
    componentName: string,
    pinId: string | null = null,
    netName: string | null = null,
    overlap: string[] = [],
    boardSpot: ContextMenuState['boardSpot'] = null,
  ) {
    this._state = {
      ...emptyState,
      visible: true,
      screenX,
      screenY,
      source: 'board',
      componentName,
      overlap: overlap.length > 0 ? overlap : componentName ? [componentName] : [],
      pinId,
      netName,
      boardSpot,
    };
    this.notify();
  }

  showPdf(
    screenX: number,
    screenY: number,
    query: string,
    originPdfFileName: string,
  ) {
    this._state = {
      ...emptyState,
      visible: true,
      screenX,
      screenY,
      source: 'pdf',
      query,
      originPdfFileName,
    };
    this.notify();
  }

  hide() {
    if (!this._state.visible) return;
    this._state = { ...this._state, visible: false };
    this.notify();
  }
}

export const contextMenuStore = new ContextMenuStore();

// Expose for integration tests (Playwright) — DEV builds only
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as { __contextMenuStore?: typeof contextMenuStore }).__contextMenuStore = contextMenuStore;
}
