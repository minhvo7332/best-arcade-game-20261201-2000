// Cyclo Rush playtest + screenshots. Plays the real game in headless
// Chromium: title -> start -> autoplay -> screenshots -> game over, then
// 10 full autoplay games, asserting the core loop. Exits non-zero on any
// page error, failed/external request, or failed assertion.
// Usage: node playtest.mjs [--port 8903] [--games 10]
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/makefun/shots-tool/node_modules/playwright-core');

const repo = '/home/hatch/workspace/makefun/best-arcade-game-20261201-2000';
const args = process.argv.slice(2);
const portIndex = args.indexOf('--port');
const port = portIndex === -1 ? 8903 : Number(args[portIndex + 1]);
const gamesIndex = args.indexOf('--games');
const GAMES = gamesIndex === -1 ? 10 : Number(args[gamesIndex + 1]);
mkdirSync(repo + '/screenshots', { recursive: true });

const server = spawn(process.execPath, ['serve.ts', '--port', String(port)], { cwd: repo, stdio: 'ignore' });
for (let attempt = 0; attempt < 30; attempt += 1) {
  try { const res = await fetch(`http://127.0.0.1:${port}/index.html`); if (res.ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 500));
}

const executablePath = '/home/hatch/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';
const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const errors = [];
const externalRequests = [];
let failed = 0;
let totalDeliveries = 0, totalCrashes = 0, totalScore = 0, gamesOver = 0, gamesSurvived = 0;
function check(name, cond, extra) {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra !== undefined ? ` — ${extra}` : ''}`);
  if (!cond) failed += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Autoplay bot: steer toward the safest x each tick; pull into the shoulder
// when a customer is near the player's row; ring the bell when a scooter
// is close ahead.
async function botTick(page, held) {
  const d = await page.evaluate(() => {
    const c = window.CYCLO;
    return { st: c.state, score: c.score, lives: c.lives, wave: c.wave, deliveries: c.deliveries, crashes: c.crashes, debug: c.debug() };
  });
  if (d.st !== 'playing') return { ...d, done: true };
  const px = d.debug.player.x, py = d.debug.player.y;
  let target = 450;
  // Delivery first: a customer near our row -> go to the shoulder.
  const nearOrder = d.debug.orders.find((o) => Math.abs(o.y - py) < 230);
  if (nearOrder) {
    target = 850;
  } else {
    // Pick the lane/shoulder x with the fewest threats ahead.
    const spots = [280, 450, 620, 850];
    let bestSpot = target, bestCost = Infinity;
    for (const sx of spots) {
      let cost = 0;
      for (const o of d.debug.obstacles) {
        if (o.y > 180 && o.y < py + 40 && Math.abs(o.x - sx) < (o.w / 2 + 34)) {
          cost += (o.kind === 'bus' || o.kind === 'stall') ? 3 : 1;
          cost += (py - o.y) < 160 ? 2 : 0;
        }
      }
      cost += Math.abs(sx - px) / 400; // prefer staying put
      if (cost < bestCost) { bestCost = cost; bestSpot = sx; }
    }
    target = bestSpot;
  }
  // Steer with held keys.
  const want = target > px + 12 ? 'right' : target < px - 12 ? 'left' : null;
  if (held.key !== want) {
    if (held.key === 'left') await page.keyboard.up('ArrowLeft');
    if (held.key === 'right') await page.keyboard.up('ArrowRight');
    if (want === 'left') await page.keyboard.down('ArrowLeft');
    if (want === 'right') await page.keyboard.down('ArrowRight');
    held.key = want;
  }
  // Bell when a scooter is close ahead.
  const closeScooter = d.debug.obstacles.some((o) => o.kind === 'scooter' && o.y > py - 260 && o.y < py && Math.abs(o.x - px) < 130);
  if (closeScooter) await page.keyboard.press('Space');
  return { ...d, done: false };
}

async function newPage() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('requestfailed', (req) => errors.push(`requestfailed: ${req.url()}`));
  page.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith(`http://localhost:${port}`) && !u.startsWith(`http://127.0.0.1:${port}`)) externalRequests.push(u);
  });
  return page;
}

async function canvasShot(page, name) {
  const el = await page.$('#game');
  await el.screenshot({ path: `${repo}/screenshots/${name}`, type: 'jpeg', quality: 82 });
}

try {
  // ---- 1. Title screen
  let page = await newPage();
  await page.goto(`http://localhost:${port}/index.html`, { waitUntil: 'load', timeout: 30000 });
  await sleep(900);
  let st = await page.evaluate(() => ({ state: window.CYCLO.state, errors: window.CYCLO.errors }));
  check('title screen loads', st.state === 'title', JSON.stringify(st));

  // ---- 2. Rush Hour gameplay with the bot; gameplay screenshot at ~12s
  await page.keyboard.press('1');
  await sleep(500);
  st = await page.evaluate(() => window.CYCLO.state);
  check('rush mode starts with key 1', st === 'playing', st);
  const held = { key: null };
  await page.keyboard.down('ArrowUp');
  let snap = null;
  const t0 = Date.now();
  let shotTaken = false;
  while (Date.now() - t0 < 25000) {
    const r = await botTick(page, held);
    if (r.done) break;
    snap = r;
    if (!shotTaken && Date.now() - t0 > 16000) {
      await canvasShot(page, '1-gameplay.jpg');
      shotTaken = true;
      console.log(`gameplay shot: score=${r.score} lives=${r.lives} wave=${r.wave} deliveries=${r.deliveries}`);
    }
    await sleep(120);
  }
  await page.keyboard.up('ArrowUp');
  if (held.key === 'left') await page.keyboard.up('ArrowLeft');
  if (held.key === 'right') await page.keyboard.up('ArrowRight');
  check('gameplay screenshot taken', shotTaken);
  check('score increased during play', snap && snap.score > 0, snap ? `score=${snap.score}` : 'no snap');
  check('at least one delivery happened', snap && snap.deliveries >= 1, snap ? `deliveries=${snap.deliveries}` : 'no snap');
  check('wave is at least 1', snap && snap.wave >= 1, snap ? `wave=${snap.wave}` : 'no snap');
  check('fps healthy', (await page.evaluate(() => window.CYCLO.fps)) >= 20, `fps=${await page.evaluate(() => window.CYCLO.fps)}`);
  await canvasShot(page, '2-title.jpg').catch(() => {});
  // Title shot must be the title screen, not gameplay: reload for a clean one.
  await page.goto(`http://localhost:${port}/index.html`, { waitUntil: 'load' });
  await sleep(900);
  await canvasShot(page, '2-title.jpg');
  check('title screenshot is the title screen', (await page.evaluate(() => window.CYCLO.state)) === 'title');
  // Pause / resume check
  await page.keyboard.press('1');
  await sleep(400);
  await page.keyboard.press('p');
  await sleep(200);
  check('pause works', (await page.evaluate(() => window.CYCLO.state)) === 'paused');
  await page.keyboard.press('p');
  await sleep(200);
  check('resume works', (await page.evaluate(() => window.CYCLO.state)) === 'playing');
  await page.close();

  // ---- 3. Night Shift screenshot
  page = await newPage();
  await page.goto(`http://localhost:${port}/index.html?mode=night&autostart=1`, { waitUntil: 'load' });
  await sleep(600);
  check('night mode autostarts', (await page.evaluate(() => window.CYCLO.state)) === 'playing');
  check('night mode is night', (await page.evaluate(() => window.CYCLO.mode)) === 'night');
  const held2 = { key: null };
  await page.keyboard.down('ArrowUp');
  for (let i = 0; i < 60; i++) { const r = await botTick(page, held2); if (r.done) break; await sleep(120); }
  await page.keyboard.up('ArrowUp');
  await canvasShot(page, '3-night.jpg');
  const nightSnap = await page.evaluate(() => ({ score: window.CYCLO.score, deliveries: window.CYCLO.deliveries }));
  console.log(`night shot: score=${nightSnap.score} deliveries=${nightSnap.deliveries}`);
  await page.close();

  // ---- 4. Game over: steer INTO traffic until 3 crashes
  page = await newPage();
  await page.goto(`http://localhost:${port}/index.html?mode=rush&autostart=1`, { waitUntil: 'load' });
  await sleep(500);
  const held3 = { key: null };
  const t1 = Date.now();
  let over = false;
  while (Date.now() - t1 < 90000) {
    const d = await page.evaluate(() => ({ st: window.CYCLO.state, lives: window.CYCLO.lives, debug: window.CYCLO.debug() }));
    if (d.st === 'over') { over = true; break; }
    // Steer toward the nearest obstacle ahead.
    let target = null, bestY = -1;
    for (const o of d.debug.obstacles) {
      if (o.y > 150 && o.y < 520 && o.y > bestY && o.kind !== 'puddle') { bestY = o.y; target = o.x; }
    }
    const px = d.debug.player.x;
    const want = target === null ? null : target > px + 10 ? 'right' : target < px - 10 ? 'left' : null;
    if (held3.key !== want) {
      if (held3.key === 'left') await page.keyboard.up('ArrowLeft');
      if (held3.key === 'right') await page.keyboard.up('ArrowRight');
      if (want === 'left') await page.keyboard.down('ArrowLeft');
      if (want === 'right') await page.keyboard.down('ArrowRight');
      held3.key = want;
    }
    await sleep(100);
  }
  if (held3.key === 'left') await page.keyboard.up('ArrowLeft');
  if (held3.key === 'right') await page.keyboard.up('ArrowRight');
  check('game over reached by crashing', over);
  const overSnap = await page.evaluate(() => ({ state: window.CYCLO.state, score: window.CYCLO.score, lives: window.CYCLO.lives, crashes: window.CYCLO.crashes }));
  check('game over shows final score', over && overSnap.score >= 0 && overSnap.lives === 0, JSON.stringify(overSnap));
  check('crashes counted', overSnap.crashes >= 3, `crashes=${overSnap.crashes}`);
  await canvasShot(page, '4-gameover.jpg');
  // Restart with R
  await page.keyboard.press('r');
  await sleep(400);
  check('restart with R works', (await page.evaluate(() => window.CYCLO.state)) === 'playing');
  await page.close();

  // ---- 5. Ten full autoplay games (rush), 60s cap each
  for (let g = 1; g <= GAMES; g++) {
    page = await newPage();
    await page.goto(`http://localhost:${port}/index.html?mode=rush&autostart=1`, { waitUntil: 'load' });
    await sleep(400);
    const h = { key: null };
    await page.keyboard.down('ArrowUp');
    const tg = Date.now();
    let last = null;
    while (Date.now() - tg < 60000) {
      const r = await botTick(page, h);
      if (r.done) { last = r; break; }
      last = r;
      await sleep(120);
    }
    await page.keyboard.up('ArrowUp');
    if (h.key === 'left') await page.keyboard.up('ArrowLeft');
    if (h.key === 'right') await page.keyboard.up('ArrowRight');
    const fin = await page.evaluate(() => ({ state: window.CYCLO.state, score: window.CYCLO.score, lives: window.CYCLO.lives, wave: window.CYCLO.wave, deliveries: window.CYCLO.deliveries, crashes: window.CYCLO.crashes }));
    totalDeliveries += fin.deliveries; totalCrashes += fin.crashes; totalScore += fin.score;
    if (fin.state === 'over') gamesOver += 1; else gamesSurvived += 1;
    console.log(`game ${g}: state=${fin.state} score=${fin.score} wave=${fin.wave} deliveries=${fin.deliveries} crashes=${fin.crashes} lives=${fin.lives} (${Math.round((Date.now() - tg) / 1000)}s)`);
    await page.close();
  }
  check('10 autoplay games completed', true, `over=${gamesOver} survived60s=${gamesSurvived}`);
  check('deliveries across 10 games', totalDeliveries >= 5, `total=${totalDeliveries}`);
  check('total score across 10 games', totalScore > 0, `total=${totalScore}`);
} finally {
  await browser.close();
  server.kill();
}

console.log('---');
console.log(`errors: ${errors.length} ${errors.slice(0, 5).join(' | ')}`);
console.log(`external requests: ${externalRequests.length} ${externalRequests.slice(0, 5).join(' | ')}`);
console.log(`10 games: deliveries=${totalDeliveries} crashes=${totalCrashes} totalScore=${totalScore} gameOver=${gamesOver} survived=${gamesSurvived}`);
check('no page/js errors', errors.length === 0, errors.slice(0, 3).join(' | '));
check('no external network requests', externalRequests.length === 0, externalRequests.slice(0, 3).join(' | '));
console.log(failed === 0 ? 'PLAYTEST: ALL PASS' : `PLAYTEST: ${failed} FAILURES`);
process.exit(failed === 0 ? 0 : 1);
