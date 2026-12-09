// Layout review across languages — opt-in: `npm run i18n:layout`.
// Walks the start page, board, rail destinations, library, every settings tab
// (folds opened), board sidebar tabs, legend, menus, tools, 3D and the PDF in
// each language and records text that is cut by its container, overlaps other
// text, or a placeholder wider than its field, plus every visible string.
// scripts/i18n/layout-report.mjs then lists what a language has that English
// does not, and English catalog text still showing in another language.
import { test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
test.skip(!process.env.I18N_LAYOUT, 'opt-in: npm run i18n:layout');
const OUT = path.resolve(process.cwd(), 'test-results', 'i18n-layout');
test.use({ launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } });
test.setTimeout(300000);
type Hit = { where: string; id: string; text: string; kind: string; over: number };
type Seen = { where: string; text: string };
async function measure(page: Page, where: string): Promise<{ hits: Hit[]; seen: Seen[] }> {
  return page.evaluate((where) => {
    const pathOf = (el: Element): string => {
      const parts: string[] = []; let e: Element | null = el;
      for (let i = 0; e && i < 6; i++, e = e.parentElement) {
        const tid = e.getAttribute('data-testid') || e.getAttribute('data-board-tab') || e.getAttribute('data-settings-tab') || e.getAttribute('data-sidebar-tab') || e.getAttribute('data-library-tab');
        const cls = (e.getAttribute('class') || '').split(/\s+/).filter(c => c && !/^(on|active|open|selected|hidden|collapsed)$/.test(c)).slice(0, 2).join('.');
        parts.unshift(tid ? `${e.tagName.toLowerCase()}[${tid}]` : `${e.tagName.toLowerCase()}${cls ? '.' + cls : ''}`);
        if (tid) break;
      }
      const sib = el.parentElement ? [...el.parentElement.children].filter(c => c.tagName === el.tagName).indexOf(el) : 0;
      return parts.join('>') + `#${sib}`;
    };
    const visible = (el: Element) => {
      for (let e: Element | null = el; e; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.05) return false;
      }
      return true;
    };
    // the box that actually clips an element: intersection of overflow-clipping ancestors and the viewport
    const clipRect = (el: Element) => {
      let l = 0, t = 0, r = innerWidth, b = innerHeight;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        const ar = a.getBoundingClientRect();
        if (s.overflowX !== 'visible') { l = Math.max(l, ar.left); r = Math.min(r, ar.right); }
        if (s.overflowY !== 'visible') { t = Math.max(t, ar.top); b = Math.min(b, ar.bottom); }
        if (s.position === 'fixed') break;
      }
      return { l, t, r, b };
    };
    const hits: Hit[] = [];
    const seen: Seen[] = [];
    const boxes: { el: Element; r: DOMRect; text: string }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const done = new Set<Element>();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const txt = n.textContent!.trim();
      if (txt.length < 2) continue;
      const el = n.parentElement!;
      if (done.has(el) || el.closest('script, style, canvas, svg, .xterm')) continue;
      if (!visible(el)) continue;
      const range = document.createRange(); range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      done.add(el);
      const text = txt.slice(0, 80);
      seen.push({ where, text: txt.slice(0, 200) });
      if (el.closest('[translate="no"]') && !el.closest('[data-testid="home-language-card"]')) continue;
      const cs = getComputedStyle(el);
      const c = clipRect(el);
      // completely outside its clip box = deliberately hidden (scrolled list etc.)
      if (r.right <= c.l || r.left >= c.r || r.bottom <= c.t || r.top >= c.b) continue;
      const overX = Math.max(r.right - c.r, c.l - r.left);
      if (overX > 2) hits.push({ where, id: pathOf(el), text, kind: 'cut-x', over: Math.round(overX) });
      // own box clips (ellipsis or hidden)
      if ((cs.overflowX !== 'visible' || cs.textOverflow === 'ellipsis') && el.scrollWidth > el.clientWidth + 2) hits.push({ where, id: pathOf(el), text, kind: 'clip-x', over: el.scrollWidth - el.clientWidth });
      if (cs.overflowY === 'hidden' && el.scrollHeight > el.clientHeight + 2) hits.push({ where, id: pathOf(el), text, kind: 'clip-y', over: el.scrollHeight - el.clientHeight });
      // a line clamp / ellipsis on an ancestor
      const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
      if (r.height > lineH * 1.6 && cs.whiteSpace === 'nowrap') hits.push({ where, id: pathOf(el), text, kind: 'nowrap-multiline', over: 0 });
      boxes.push({ el, r: new DOMRect(Math.max(r.left, c.l), Math.max(r.top, c.t), Math.min(r.right, c.r) - Math.max(r.left, c.l), Math.min(r.bottom, c.b) - Math.max(r.top, c.t)), text });
    }
    // text drawn over other text
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      const w = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left);
      const h = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top);
      if (w > 3 && h > 3) {
        // skip stacking where one is a popup over the page (different fixed/absolute layers far apart in the tree)
        const za = A.el.closest('.quick-menu, .context-menu, .tooltip, [role="tooltip"], [role="menu"], [role="dialog"], .toast, .toasts');
        const zb = B.el.closest('.quick-menu, .context-menu, .tooltip, [role="tooltip"], [role="menu"], [role="dialog"], .toast, .toasts');
        if (za !== zb) continue;
        hits.push({ where, id: pathOf(A.el) + ' ⟷ ' + pathOf(B.el), text: A.text + ' ⟷ ' + B.text, kind: 'overlap', over: Math.round(w) });
      }
    }
    // placeholders wider than their field
    const cv = document.createElement('canvas').getContext('2d')!;
    for (const inp of document.querySelectorAll<HTMLInputElement>('input[placeholder], textarea[placeholder]')) {
      if (!inp.placeholder || !visible(inp)) continue;
      const r = inp.getBoundingClientRect(); if (r.width < 2) continue;
      const cs = getComputedStyle(inp);
      cv.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = inp.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const need = cv.measureText(inp.placeholder).width;
      seen.push({ where, text: inp.placeholder });
      if (inp.tagName === 'INPUT' && need > room + 2) hits.push({ where, id: pathOf(inp), text: inp.placeholder, kind: 'placeholder', over: Math.round(need - room) });
    }
    for (const el of document.querySelectorAll('[title], [aria-label], [data-title]')) {
      for (const a of ['title', 'data-title']) { const v = el.getAttribute(a); if (v) seen.push({ where, text: v }); }
    }
    return { hits, seen };
  }, where);
}
const ACT = { timeout: 3000 };
for (const lang of ['en', 'de', 'ru', 'es', 'zh-CN']) {
  test(`layout ${lang}`, async ({ page }) => {
    const hits: Hit[] = []; const seen: Seen[] = [];
    const grab = async (w: string) => { await page.waitForTimeout(300); const m = await measure(page, w); hits.push(...m.hits); seen.push(...m.seen); };
    const click = (sel: string) => page.locator(sel).first().click(ACT).catch(() => {});
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?lang=${lang}`); await page.waitForTimeout(1200);
    await grab('start');
    await page.getByTestId('file-input').setInputFiles(path.resolve(process.cwd(), 'public/samples/tomu-fpga.kicad_pcb'));
    await page.waitForTimeout(2500); await grab('board');
    for (const id of ['library', 'history', 'tools', 'assistant', 'debug']) { await click(`[data-testid="activity-rail"] [data-sidebar-tab="${id}"]`); await grab('rail:' + id); }
    for (const lt of ['history', 'boards', 'folders', 'pdf']) { await click('[data-testid="activity-rail"] [data-sidebar-tab="library"]'); await click(`[data-library-tab="${lt}"]`); await grab('library:' + lt); }
    await click('[data-testid="activity-rail"] [data-sidebar-tab="settings"]');
    for (const st of ['theme', 'board', 'rendering', 'input', 'library', 'system', 'integrations']) { await click(`[data-settings-tab="${st}"]`); await page.evaluate(() => document.querySelectorAll('details:not([open])').forEach(d => (d as HTMLDetailsElement).open = true)); await page.evaluate(() => document.querySelectorAll<HTMLElement>('.settings-section-header, .settings-fold-header, [aria-expanded="false"]').forEach(h => { if (h.closest('.settings-panel, .settings')) h.click(); })); await grab('settings:' + st); }
    await click('.board-sidebar-toggle');
    await page.evaluate(() => (window as any).__boardStore?.selectPart?.(3));
    for (const bt of ['info', 'layers', 'search', 'revisions', 'notes', 'worklist']) { await click(`[data-board-tab="${bt}"]`); await grab('boardtab:' + bt); }
    for (const m of ['pins', 'parts', 'readings', 'lines', 'keys']) { await click(`[data-testid="legend-mode-${m}"]`); await grab('legend:' + m); }
    const bar = page.locator('.overlay-bar').first(); if (await bar.count()) { await bar.click({ button: 'right', position: { x: 5, y: 5 }, ...ACT }).catch(() => {}); await grab('ribbon-menu'); await page.keyboard.press('Escape'); }
    await page.locator('.board-panel-canvas canvas').first().click({ button: 'right', position: { x: 400, y: 380 }, ...ACT }).catch(() => {}); await grab('board-menu'); await page.keyboard.press('Escape');
    await click('[data-testid="activity-rail"] [data-sidebar-tab="tools"]'); await grab('tools');
    const entries = await page.locator('[data-testid^="tools-entry-"]').evaluateAll(els => els.map(e => e.getAttribute('data-testid')!));
    for (const id of entries) { await click(`[data-testid="${id}"]`); await grab(id); await click('[data-testid="tools-back"]'); }
    await click('[data-testid="activity-rail"] [data-sidebar-tab="history"]'); await grab('history');
    await click('[data-testid="view3d-btn"]'); await page.waitForTimeout(2500); await grab('3d');
    await click('[data-testid="board-3d-settings"]'); await grab('3d-settings'); await page.keyboard.press('Escape');
    await click('[data-testid="view3d-btn"]'); await page.waitForTimeout(800);
    await page.getByTestId('file-input').setInputFiles(path.resolve(process.cwd(), 'tests/fixtures/two-page-text.pdf'));
    await page.waitForTimeout(2000); await grab('pdf');
    for (const tid of ['pdf-filter-btn', 'pdf-night-btn']) { await click(`[data-testid="${tid}"]`); await grab(tid); await page.keyboard.press('Escape'); }
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, `${lang}.json`), JSON.stringify({ hits, seen }));
  });
}
