// Times what each action costs while the board's biggest net is lit.
//
//   node scripts/perf/lit-net-actions.mjs <board file> [cpu throttle, default 1]
//
// Needs a DEV build (window.__boardStore): a vite dev server at BASE_URL
// (default http://localhost:8093). Each step is one store call; the row is the
// longest main-thread task and the total blocked time in the 3 s after it
// (6 s when throttled). NET=<name> lights that net instead of the biggest. STEP='<label>' writes a CPU profile of that step to
// step.cpuprofile. Uses the GPU (ANGLE Metal on a Mac), not SwiftShader.
import { chromium } from '../../src/frontend/node_modules/playwright/index.mjs';
const [board, thr='1'] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal','--enable-gpu','--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto(`${process.env.BASE_URL ?? 'http://localhost:8093'}/?lang=en`);
await page.getByTestId('toolbar').waitFor({ timeout: 30000 });
await page.getByTestId('file-input').setInputFiles(board);
await page.getByTestId('statusbar').filter({ hasText: 'Components' }).waitFor({ timeout: 240000 });
await page.waitForTimeout(4000);
await page.evaluate(() => { window.__lt=[]; new PerformanceObserver(l=>{for(const e of l.getEntries()) window.__lt.push([e.startTime,e.duration])}).observe({type:'longtask'}); });
const cdp = await page.context().newCDPSession(page);
if (+thr > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: +thr });
const S = 'window.__boardStore';
const gndPin = await page.evaluate((want) => { const bd=window.__boardStore.board; let best='',max=0; for (const [k,v] of bd.nets) if (v.pinIndices.length>max){max=v.pinIndices.length;best=k;} if (want) best = want; const r=bd.nets.get(best).pinIndices[0]; return {net:best, part:r.partIndex, pin:r.pinIndex}; }, process.env.NET ?? '');
// Lights the board's biggest net (GND on almost every board).
const steps = [
  ['light GND (focusNet)', `${S}.focusNet(${JSON.stringify(gndPin.net)})`],
  ['click a GND pin (selectPin)', `${S}.selectPin(${gndPin.part}, ${gndPin.pin})`],
  ['switch to Bottom', `${S}.selectBottom()`],
  ['switch to Top', `${S}.selectTop()`],
  ['rotate CW', `${S}.rotateCW()`],
  ['rotate CCW', `${S}.rotateCCW()`],
  ['toggle layer 0 off', `${S}.toggleLayer(0)`],
  ['toggle layer 0 on', `${S}.toggleLayer(0)`],
  ['butterfly on', `${S}.toggleButterfly()`],
  ['butterfly off', `${S}.toggleButterfly()`],
  ['deselect (selectPart null)', `${S}.selectPart(null)`],
  ['light GND again', `${S}.focusNet(${JSON.stringify(gndPin.net)})`],
  ['deselect again', `${S}.selectPart(null)`],
];
const rows = [];
for (const [label, code] of steps) {
  const prof = process.env.STEP===label;
  if (prof) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval',{interval:200}); await cdp.send('Profiler.start'); }
  const t0 = await page.evaluate(() => performance.now());
  await page.evaluate(code);
  await page.waitForTimeout(+thr > 1 ? 6000 : 3000);
  const lt = await page.evaluate((t0) => window.__lt.filter(([s]) => s >= t0 - 5).map(([s, d]) => Math.round(d)), t0);
  if (prof) { const {profile}=await cdp.send('Profiler.stop'); (await import('node:fs')).writeFileSync('step.cpuprofile', JSON.stringify(profile)); }
  rows.push({ step: label, longest: Math.max(0, ...lt), blockedTotal: lt.reduce((a, b) => a + b, 0), tasks: lt.length });
}
console.log(JSON.stringify({ net: gndPin.net, throttle: +thr }));
console.table(rows);
await browser.close();
