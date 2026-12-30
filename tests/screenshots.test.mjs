import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { screenshots } from '../tools/screenshots.mjs';

const image = `data:image/png;base64,${Buffer.from('picture').toString('base64')}`;

test('the local server saves a picture and where it was taken, for the game only', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'outkarst-'));
  const server = await createServer({
    root, configFile: false, logLevel: 'error', plugins: [screenshots()], server: { port: 0, host: '127.0.0.1', hmr: false },
  });
  t.after(async () => { await server.close(); rmSync(root, { recursive: true }); });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const post = (body, from = origin) => fetch(`${origin}/__screenshot`, {
    method: 'POST', headers: { origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  const place = { x: 120.4, y: -8, z: 3870, url: '?x=120.4' };
  assert.equal((await post({ image, place }, 'https://example.com')).status, 403);
  assert.equal((await post({ image, place: { ...place, x: '../../x' } })).status, 400);
  assert.equal((await post({ image: 'data:text/html,hi', place })).status, 400);
  assert.ok(!readdirSync(root).includes('screenshots'));

  const { file } = await (await post({ image, place })).json();
  assert.match(file, /screenshots\/[\dTZ-]+_x120_y-8_z3870\.png$/);
  assert.equal(readFileSync(file, 'utf8'), 'picture');
  assert.equal(JSON.parse(readFileSync(file.replace('.png', '.json'))).url, '?x=120.4');
});
