/**
 * Desktop app smoke test.
 *
 * The desktop build ships the same frontend bundle as the web app, loaded
 * from file:// by Electron with no backend (MCP off by default). Things that
 * pass on the web can still break here: an asset referenced by an absolute
 * path, a control hidden behind a backend gate, a boot crash in main.js.
 * This launches the real app and drives the board the way a user would.
 *
 * Build the bundle first (`npm run build:desktop-webapp`, or any
 * desktop/build-all.mjs run); the test skips when desktop/webapp is absent.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '../../../desktop');
const WEBAPP = path.join(DESKTOP, 'webapp');
const FIXTURE = path.resolve(HERE, '../public/samples/test-board.bvr');

const require_ = createRequire(path.join(DESKTOP, 'package.json'));
const built = fs.existsSync(path.join(WEBAPP, 'index.html'));

test.describe('desktop app', () => {
  test.skip(!built, 'desktop/webapp not built — run desktop/build-all.mjs first');

  let app: ElectronApplication;
  let page: Page;
  let userDataDir = '';
  const errors: string[] = [];

  test.beforeAll(async () => {
    // ELECTRON_RUN_AS_NODE must not leak in: VS Code's extension host sets it
    // in its integrated terminal, and with it Electron runs main.js as plain
    // Node, where `app` is undefined and the launch dies before any window.
    const env: Record<string, string> = { NODE_ENV: 'production' };
    for (const [k, v] of Object.entries(process.env)) {
      if (k === 'ELECTRON_RUN_AS_NODE' || v === undefined) continue;
      env[k] = v;
    }
    // A throwaway user-data dir: the real one carries the developer's own
    // sidebar state and open session, which would decide what a click does.
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-electron-'));
    app = await electron.launch({
      executablePath: require_('electron') as string,
      args: [DESKTOP, `--user-data-dir=${userDataDir}`],
      env,
    });
    page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message.split('\n')[0]));
    page.on('console', m => { if (/render crash|_gpuData/.test(m.text())) errors.push(m.text().slice(0, 200)); });
    // Any asset that 404s under file:// is a packaging bug — an absolute URL
    // that only resolves on the root-mounted NAS build, say. Backend polls are
    // the one expected failure: the desktop app runs without one unless MCP is
    // switched on, and the app is built to carry on.
    page.on('requestfailed', r => {
      const url = r.url();
      if (url.includes('/api/')) return;
      errors.push(`asset failed: ${r.failure()?.errorText} ${url}`);
    });
    await page.waitForLoadState('domcontentloaded');
  });

  test.afterAll(async () => {
    await app?.close();
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  test('boots, shows the app chrome, and loads a board into the new ribbon', async () => {
    // The window came up with the app in it, not a blank/error page.
    await expect(page.getByTestId('toolbar')).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('activity-rail')).toBeVisible();
    await expect(page.getByTestId('open-btn')).toBeVisible();

    // A board opens and the board ribbon carries the controls that moved
    // there in v0.39 — the change most likely to break a packaged build.
    await page.getByTestId('file-input').waitFor({ state: 'attached' });
    const discard = page.getByTestId('session-discard');
    if (await discard.count()) await discard.click();
    await page.setInputFiles('[data-testid="file-input"]', FIXTURE);
    const bar = page.getByTestId('board-overlay-bar');
    await expect(bar).toBeVisible({ timeout: 30000 });
    for (const id of ['side-top', 'side-bottom', 'butterfly-btn', 'rotate-cw', 'transform-menu', 'overlay-collapse']) {
      await expect(bar.getByTestId(id)).toBeVisible();
    }

    // The controls actually act, and the renderer survives it.
    await bar.getByTestId('side-bottom').click();
    await expect(bar.getByTestId('side-bottom')).toHaveClass(/active/);
    await bar.getByTestId('butterfly-btn').click();
    await expect(bar.getByTestId('butterfly-btn')).toHaveClass(/active/);
    await bar.getByTestId('rotate-cw').click();
    await page.waitForTimeout(600);
    await bar.getByTestId('butterfly-btn').click();

    // The sidebar rail navigates: Settings is reachable with no backend.
    // Clicking the destination that is already open hides the panel, so bring
    // it back if this click landed on the active one.
    const rail = page.locator('[data-testid="activity-rail"]');
    await rail.locator('[data-sidebar-tab="settings"]').click();
    if (await page.locator('.sidebar').isHidden()) await rail.locator('[data-sidebar-tab="settings"]').click();
    await expect(page.locator('.sidebar [data-settings-tab]').first()).toBeVisible();
    await expect(page.locator('.sidebar [data-settings-tab]')).not.toHaveCount(0);

    // Fold the ribbon away and bring it back (persisted state, file:// origin).
    await page.getByTestId('overlay-collapse').click();
    await expect(bar).toHaveAttribute('data-collapsed', 'true');
    await page.getByTestId('overlay-collapse').click();
    await expect(bar).toHaveAttribute('data-collapsed', 'false');

    expect(errors).toEqual([]);
  });

  test('worklists go to the app\'s own worklists folder over IPC (no backend)', async () => {
    // The board from the first test is open. Make a worklist from the
    // Worklist tab; with no backend the store writes through Electron main.
    const board = page.locator('.board-sidebar-toggle').first();
    if (!(await page.getByTestId('worklist-panel').count())) {
      await board.click();
      await page.locator('[data-board-tab="worklist"]').click();
    }
    await page.getByTestId('worklist-suggest-new').click();
    const dir = path.join(userDataDir, 'worklists');
    await expect.poll(() => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).length : 0), { timeout: 10000 }).toBe(1);
    const file = fs.readdirSync(dir).find(f => f.endsWith('.json'))!;
    const doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    expect(doc).toMatchObject({ board: 'test-board', rev: 1 });
    expect(errors).toEqual([]);
  });

  test('an edited board is saved to a file the user picks, then into that same file', async () => {
    // the dialog itself is the system's: answer it from the main process
    const target = path.join(userDataDir, 'my board (edited) v1.kicad_pcb'), next = path.join(userDataDir, 'my board (edited) v2.kicad_pcb');
    await app.evaluate(({ dialog }, file) => {
      const asked: string[] = (globalThis as any).__asked = [];
      dialog.showSaveDialog = (async (...a: any[]) => { asked.push((a[a.length - 1] ?? a[0]).defaultPath); return { canceled: false, filePath: file }; }) as any;
    }, target);
    const asked = () => app.evaluate(() => (globalThis as any).__asked as string[]);
    await page.locator('[data-sidebar-tab="edit"]').click();
    const card = page.getByTestId('edit-card');
    await expect(card).toHaveAttribute('data-state', 'file');
    await expect(page.getByTestId('edit-save-disk')).toBeDisabled();

    // rename a net through the panel: no store global in a production bundle
    const rename = async (line: string, n: string) => {
      await page.getByTestId('edit-bulk').fill(line);
      await page.getByTestId('edit-bulk-apply').click();
      await expect(page.getByTestId('edit-count')).toHaveText(n);
      await expect(card).toHaveAttribute('data-state', 'unsaved');
    };
    await rename('U1 IC900', '1');
    await expect(page.getByTestId('edit-title')).toHaveText('test-board (edited)');
    await page.getByTestId('edit-save-disk').click();
    await expect(card).toHaveAttribute('data-state', 'saved');
    expect((await asked()).map(p => path.basename(p))).toEqual(['test-board (edited) v1.kicad_pcb']);
    expect(fs.readFileSync(target, 'utf8')).toContain('"IC900"');

    await rename('IC900 IC901', '2');
    await page.getByTestId('edit-save-disk').click();
    await expect(card).toHaveAttribute('data-state', 'saved');
    expect(await asked(), 'the second save does not ask').toHaveLength(1);
    // the file has the name of its new version now
    expect(fs.existsSync(target)).toBe(false);
    const text = fs.readFileSync(next, 'utf8');
    expect(text).toContain('"IC901"');
    expect(text).toMatch(/BoardRipper\.copy" "\S+ 2 \S+ v2"/);
    expect(errors).toEqual([]);
  });

  test('an outside link opens in the system browser; only the app\'s own pages get an app window', async () => {
    // The app's windows carry a bridge to the main process that can read
    // files. A page from somewhere else must never be loaded into one: a
    // datasheet mirror or a forum would get that bridge. Outside links go to
    // the system browser instead (desktop/main.js ▸ web-contents-created).
    //
    // Nothing here may reach the network, with or without that guard.
    await app.context().route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    // Record what would be handed to the system browser instead of opening it.
    await app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { __opened: string[] };
      g.__opened = [];
      shell.openExternal = async (url: string) => { g.__opened.push(url); };
    });
    const opened = () => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);
    const windows = () => app.windows().length;
    const before = windows();
    // Every window the main process has, by address — read there, so it does
    // not depend on what Playwright knows about a page.
    const urls = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.webContents.getURL()));
    const urlsBefore = await urls();

    // The real path: a part's reference link in the VRAM decoder.
    const rail = page.locator('[data-testid="activity-rail"]');
    await rail.locator('[data-sidebar-tab="tools"]').click();
    if (await page.locator('.sidebar').isHidden()) await rail.locator('[data-sidebar-tab="tools"]').click();
    if (await page.getByTestId('tools-back').count()) await page.getByTestId('tools-back').click();
    await page.getByTestId('tools-entry-vram').click();
    await page.getByTestId('vram-search').fill('D8BGX');
    await page.getByTestId('vram-detail').getByRole('link', { name: 'Part reference' }).click();
    await expect.poll(opened).toEqual(['https://datasheet.octopart.com/MT61K256M32JE-21%3AT-Micron-datasheet-180658313.pdf']);
    await page.waitForTimeout(500);
    expect(windows()).toBe(before);

    // The same for a window a script opens.
    await page.evaluate(() => { window.open('https://example.org/a', '_blank'); });
    await expect.poll(opened).toContain('https://example.org/a');
    await page.waitForTimeout(500);
    expect(windows()).toBe(before);

    // Anything that is not a web or mail address is dropped, not handed on.
    await page.evaluate(() => { window.open('javascript:void 0', '_blank'); window.open('file:///etc/hosts', '_blank'); });
    await page.waitForTimeout(500);
    expect(windows()).toBe(before);
    expect((await opened()).filter(u => !u.startsWith('https://'))).toEqual([]);
    await expect(page.getByTestId('vram-tool')).toBeVisible(); // the app's window is still the app

    // The app's own popout page still gets a window, with the bridge.
    const [popout] = await Promise.all([
      app.waitForEvent('window'),
      page.evaluate(() => { window.open('popout.html', '_blank'); }),
    ]);
    await popout.waitForLoadState('domcontentloaded');
    expect(await popout.evaluate(() => typeof (window as unknown as { electronAPI?: unknown }).electronAPI)).toBe('object');
    expect(new URL(popout.url()).pathname.endsWith('/popout.html')).toBe(true);

    // A link followed in place (no target) must not replace an app page with
    // an outside one either. Done in the popout and read from the main
    // process: a navigation the shell cancels leaves Playwright waiting on
    // that page, so nothing after this may use it.
    await popout.evaluate(() => {
      const a = document.createElement('a');
      a.href = 'https://example.org/b';
      document.body.appendChild(a);
      a.click();
    });
    await expect.poll(opened).toContain('https://example.org/b');
    await page.waitForTimeout(500);
    // One window more than at the start — the popout, still on its own page —
    // and no window anywhere holding an outside address.
    const now = await urls();
    expect(now).toHaveLength(urlsBefore.length + 1);
    expect(now.filter(u => u.endsWith('/popout.html'))).toHaveLength(1);
    expect(now.filter(u => /^https?:/.test(u))).toEqual([]);
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().endsWith('popout.html')) w.close();
    });
    await expect.poll(windows).toBe(before);
    expect(errors.filter(e => !e.includes('ERR_FAILED') && !e.includes('ERR_ABORTED'))).toEqual([]);
  });

  test('no update badge without a trusted key, and 2-window mode toggles', async () => {
    // The Docker self-update UI never appears on desktop, and the desktop
    // updater's badge only with a signing key (build-info.json, absent in a
    // dev run). electron-update.spec.ts covers the badge with one.
    await expect(page.getByTestId('update-badge')).toHaveCount(0);

    // 2-window mode is offered on desktop (it is hidden only in the single-file
    // offline build and on touch screens). The button arms the mode — a second
    // window appears when a panel is then dragged out — so what is checked here
    // is that it toggles and stays toggled.
    const toggle = page.getByTestId('two-window-toggle');
    await expect(toggle).toBeVisible();
    const wasActive = await toggle.evaluate(el => el.classList.contains('active'));
    await toggle.click();
    await expect(toggle).toHaveClass(wasActive ? /^(?!.*\bactive\b).*$/ : /active/);
    await toggle.click();
    await expect(toggle).toHaveClass(wasActive ? /active/ : /^(?!.*\bactive\b).*$/);
  });
});
