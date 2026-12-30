#!/usr/bin/env node
// Live WebGPU verification: boots the game in headless Chrome and, per scene, checks console/WGSL errors,
// CPU <-> GPU terrain parity and frame cost, and saves a screenshot.
//   npm run verify                      all scenes, then the survey
//   npm run verify -- survey            CPU/GPU parity at random places (--survey=<n>, default 100; --seed=<n>)
//   npm run verify -- spawn canyon      named scenes
//   npm run verify -- --at=120,3870,0,-8     ad-hoc x,z[,yaw,pitch]
//   npm run verify -- --dist           test the production build in dist/ instead of the dev server
//   options: --size=<w>x<h> of the window (default 1280x720)
//            --out=<dir> (default .verify)  --json  CHROME_PATH=<binary>
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, preview } from 'vite';

const SCENES = {
  title: { query: '' },
  spawn: { x: -40, z: 7500, yaw: 0, pitch: -4, play: true },
  tower: { x: 80, z: 6925, yaw: 324, pitch: 4 },
  shelves: { x: 300, z: 6500, yaw: 0, pitch: -4 },
  canyon: { x: 120, z: 3870, yaw: 0, pitch: -8 },
  caves: { x: 150, z: 2300, yaw: 0, pitch: 8 },
  spires: { x: 190, z: 1400, yaw: 0, pitch: 12 },
  arches: { x: 180, z: -1480, yaw: 0, pitch: 12 },
  dunes: { x: 180, z: -3850, yaw: 0, pitch: 4 },
  crater: { x: 0, z: -6250, yaw: 0, pitch: -4 },
  highlands: { x: 300, z: -1500, yaw: 0, pitch: -6 },
  arbiter: { x: 600, z: -2600, yaw: 7, pitch: 14 },
  sanctum: { x: 30, z: -7330, yaw: 10, pitch: 8 },
  survey: { query: '' },
};
// Vertices with no counterpart within 0.5m, in percent. Float32 vs float64 rounding flips the odd voxel (up to
// ~0.1% in practice); anything above this means the CPU and GPU terrain have drifted apart.
const MAX_PARITY_MISS_PCT = 0.5;
const MAX_ROUNDING_VERTS = 24;

const args = process.argv.slice(2);
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const positiveInt = (name, fallback) => {
  const n = Number(opt(name) ?? fallback);
  if (Number.isInteger(n) && n > 0) return n;
  console.error(`--${name} must be a positive integer`);
  process.exit(2);
};
const surveyCount = positiveInt('survey', 100);
const surveySeed = positiveInt('seed', 1);
const outDir = resolve(opt('out') ?? '.verify');
let scenes = args.filter((a) => !a.startsWith('--'));
if (opt('at')) {
  const [x, z, yaw = 0, pitch = 0] = opt('at').split(',').map(Number);
  SCENES.at = { x, z, yaw, pitch };
  scenes = ['at'];
}
if (scenes.length === 0) scenes = Object.keys(SCENES);
const unknown = scenes.filter((s) => !SCENES[s]);
if (unknown.length) {
  console.error(`Unknown scene: ${unknown.join(', ')}. Available: ${Object.keys(SCENES).join(', ')}`);
  process.exit(2);
}

const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));
if (!CHROME) {
  console.error('Chrome not found. Set CHROME_PATH.');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Never leave a headless Chrome behind, whatever ends this script
let chromeProc = null;
let chromeProfile = null;
process.on('exit', () => {
  if (chromeProc && chromeProc.exitCode === null) chromeProc.kill('SIGKILL');
  if (chromeProfile) rmSync(chromeProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));

async function launchChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'outkarst-verify-'));
  chromeProfile = profile;
  const proc = chromeProc = spawn(CHROME, [
    '--headless=new', '--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${(opt('size') ?? '1280x720').replace('x', ',')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
    '--disable-extensions', '--mute-audio', 'about:blank',
  ], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  if (!existsSync(portFile)) throw new Error('Chrome did not open a debugging port');
  await sleep(100);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  return {
    port,
    async close() {
      const gone = new Promise((r) => proc.once('exit', r));
      proc.kill();
      await Promise.race([gone, sleep(3000)]);
    },
  };
}

async function openPage(port) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const pending = new Map();
  const errors = [];
  let id = 0;
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      if (!pending.has(msg.id)) return; // already timed out
      const { ok, fail } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? fail(new Error(msg.error.message)) : ok(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push(d.exception?.description ?? d.text);
    } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(msg.params.type)) {
      errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (msg.method === 'Log.entryAdded') {
      // WebGPU validation errors surface here, some of them only as warnings
      const { level, text, url } = msg.params.entry;
      const gpuWarning = level === 'warning' && /webgpu|wgsl|gpu|dawn/i.test(text);
      if ((level === 'error' || gpuWarning) && !/favicon/.test(url ?? '')) errors.push(text);
    }
  };
  ws.onclose = () => {
    for (const { fail } of pending.values()) fail(new Error('page or browser crashed'));
    pending.clear();
  };
  const send = (method, params = {}) => new Promise((ok, fail) => {
    if (ws.readyState !== WebSocket.OPEN) return fail(new Error('page or browser crashed'));
    const callId = ++id;
    const timer = setTimeout(() => {
      pending.delete(callId);
      fail(new Error(`${method} timed out after 90s`));
    }, 90_000);
    pending.set(callId, {
      ok: (v) => { clearTimeout(timer); ok(v); },
      fail: (e) => { clearTimeout(timer); fail(e); },
    });
    ws.send(JSON.stringify({ id: callId, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await Promise.all(['Runtime.enable', 'Log.enable', 'Page.enable'].map((m) => send(m)));
  return { send, evaluate, errors, close: () => { ws.close(); return fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {}); } };
}

function sceneUrl(base, s) {
  const q = new URLSearchParams({ debug: '1', cards: '0' }); // Cards would cover the screenshots and stop the game
  if (s.x !== undefined) {
    for (const k of ['x', 'z', 'yaw', 'pitch']) q.set(k, s[k]);
    q.set('autostart', '1');
  }
  return `${base}?${q}`;
}

// Drives the real controls and the worker streaming path, which a static screenshot never touches
async function playCheck(page) {
  const problems = [];
  const pos = () => page.evaluate('({ ...__outkarst.player.position })');
  const key = (type) => page.send('Input.dispatchKeyEvent', { type, code: 'KeyW', key: 'w' });
  const before = await pos();
  await key('keyDown');
  await sleep(1200);
  await key('keyUp');
  const after = await pos();
  if (Math.hypot(after.x - before.x, after.z - before.z) < 3) problems.push('W does not move the player');
  if (Math.abs(after.y - before.y) > 40) problems.push(`player fell from y=${before.y} to y=${after.y}`);

  // Pushed inside the rock, the player must come back up instead of falling to the bottom of the world
  await page.evaluate('__outkarst.player.position.y -= 6; __outkarst.player.isGrounded = false;');
  await sleep(300);
  const rescued = await pos();
  if (Math.abs(rescued.y - after.y) > 2) problems.push(`stuck in rock: put 6m under y=${after.y}, ended at y=${rescued.y}`);

  // Cross chunk borders faster than the workers can build, then come back: every chunk must still load
  const loaded = await page.evaluate(`(async () => {
    const { collision } = __outkarst.world;
    for (const x of [3000, 3300, 3000]) collision.update(x, 5000);
    collision.update = () => {}; // stop the game loop from moving the cache back while the workers finish
    for (let i = 0; i < 100 && (collision.inFlight.size || collision.pending.length); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return collision.meshesNear(3000, 5000).length;
  })()`);
  if (loaded !== 9) problems.push(`only ${loaded}/9 collision chunks streamed in`);
  const streamed = await page.evaluate(`(() => {
    __outkarst.world.update = () => {};
    __outkarst.player.update = () => {};
    __outkarst.player.position.set(3000, 600, 5000);
    __outkarst.world.gpuTerrain.update(3000, 5000);
    return __outkarst.parity();
  })()`);
  const miss = Math.max(streamed.cpuOnlyPct, streamed.gpuOnlyPct);
  if (miss > MAX_PARITY_MISS_PCT) problems.push(`streamed chunks: ${miss}% of vertices unmatched`);
  return problems;
}

async function runScene(port, base, name) {
  const page = await openPage(port);
  const result = { scene: name, failures: [] };
  try {
    await page.send('Page.navigate', { url: sceneUrl(base, SCENES[name]) });
    const deadline = Date.now() + 60_000;
    while (!(await page.evaluate('!!window.__outkarst').catch(() => false))) {
      if (Date.now() > deadline || page.errors.length) {
        const status = await page.evaluate("document.getElementById('loading-status')?.textContent").catch(() => '?');
        throw new Error(`Game did not boot (loading status: ${status})`);
      }
      await sleep(100);
    }
    if (name === 'survey') {
      const places = [];
      for (let i = 0; i < surveyCount; i += 25) {
        places.push(...await page.evaluate(`__outkarst.survey(${i}, ${Math.min(i + 25, surveyCount)}, ${surveySeed})`));
      }
      // One voxel rounding differently moves up to ~20 vertices, a high share of a flat chunk: listed, but no failure
      const over = places.filter((p) => p.pct > MAX_PARITY_MISS_PCT).sort((a, b) => b.missed - a.missed);
      const bad = over.filter((p) => p.missed > MAX_ROUNDING_VERTS);
      result.survey = { places: places.length, bad, tolerated: over.filter((p) => !bad.includes(p)) };
      for (const b of bad) result.failures.push(`terrain parity: ${b.pct}% (${b.missed} vertices) unmatched at --at=${b.x},${b.z}`);
      return result;
    }
    await sleep(700);
    const shot = await page.send('Page.captureScreenshot', { format: 'png' });
    result.screenshot = join(outDir, `${name}.png`);
    writeFileSync(result.screenshot, Buffer.from(shot.data, 'base64'));
    result.parity = await page.evaluate('__outkarst.parity()');
    result.perf = await page.evaluate('__outkarst.frameStats(90)');
    result.gpu = await page.evaluate('__outkarst.gpuCost()');
    result.state = await page.evaluate('__outkarst.gameState');
    if (SCENES[name].play) result.failures.push(...(await playCheck(page)));
    const worst = Math.max(result.parity.cpuOnlyPct, result.parity.gpuOnlyPct);
    if (worst > MAX_PARITY_MISS_PCT) result.failures.push(`terrain parity: ${worst}% of vertices unmatched`);
    if (result.parity.gpuVerts === 0) result.failures.push('GPU Ring 0 is empty');
  } catch (err) {
    result.failures.push(err.message);
  } finally {
    result.failures.push(...new Set(page.errors));
    await page.close();
  }
  return result;
}

mkdirSync(outDir, { recursive: true });
const server = args.includes('--dist')
  ? await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
  : await (await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' })).listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}/`;
const chrome = await launchChrome();
const results = [];
try {
  for (const name of scenes) {
    const r = await runScene(chrome.port, base, name);
    results.push(r);
    if (!args.includes('--json')) {
      const p = r.parity, f = r.perf, g = r.gpu;
      console.log(`${r.failures.length ? 'FAIL' : 'ok  '} ${name.padEnd(10)}` +
        (r.survey ? ` ${r.survey.places} places, ${r.survey.bad.length} mismatched` +
          r.survey.tolerated.map((t) => `\n       tolerated as rounding: ${t.pct}% (${t.missed} vertices) at --at=${t.x},${t.z}`).join('') : '') +
        (p ? ` parity cpuOnly ${p.cpuOnlyPct}% gpuOnly ${p.gpuOnlyPct}% of ${p.gpuVerts}` : '') +
        (f ? ` | js ${f.cpuMedianMs}/${f.cpuP95Ms}ms frame ${f.frameMedianMs}/${f.frameP95Ms}ms (median/p95)` : '') +
        (g ? ` | gpu ${Object.entries(g.frameMs).map(([share, ms]) => `${ms}ms at ${share}`).join(', ')}, rebuild steps up to ${g.rebuildMs.map((r) => r.slowest).join('/')}ms` : ''));
      for (const e of r.failures) console.log(`       ${String(e).split('\n').slice(0, 4).join('\n       ')}`);
    }
  }
} finally {
  await chrome.close();
  await server.close();
}
if (args.includes('--json')) console.log(JSON.stringify(results, null, 2));
else console.log(`Screenshots: ${outDir}`);
process.exit(results.some((r) => r.failures.length) ? 1 : 0);
