// Vite plugin: pictures taken with P in a locally running game go straight into screenshots/
// (or the folder in OUTKARST_SCREENSHOTS, for a game that runs from a temporary copy).
// Each picture gets a .json with the same name that says where it was taken.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PATH = '/__screenshot';
const MAX_BYTES = 100e6;
const PNG_START = 'data:image/png;base64,';

// Writes both files and returns the path of the picture
export function saveScreenshot(dir, { image, place }, now = new Date()) {
  if (typeof image !== 'string' || !image.startsWith(PNG_START)) throw new Error('Not a PNG');
  const at = [place?.x, place?.y, place?.z];
  if (!at.every(Number.isFinite)) throw new Error('No position');
  const time = now.toISOString().replace(/[:.]/g, '-'); // To the millisecond, and sorts by age
  const name = `${time}_x${Math.round(at[0])}_y${Math.round(at[1])}_z${Math.round(at[2])}`;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.png`);
  writeFileSync(file, Buffer.from(image.slice(PNG_START.length), 'base64'));
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify({ takenAt: now.toISOString(), ...place }, null, 2)}\n`);
  return file;
}

function handler(dir) {
  return async (req, res) => {
    const reply = (status, body) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
    };
    // Only the game itself may write files, not another website open in the same browser
    if (req.method !== 'POST' || req.headers.origin !== `http://${req.headers.host}`) return reply(403, { error: 'Not allowed' });
    try {
      const parts = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size > MAX_BYTES) return reply(413, { error: 'Too large' });
        parts.push(part);
      }
      reply(200, { file: saveScreenshot(dir, JSON.parse(Buffer.concat(parts).toString())) });
    } catch (error) {
      reply(400, { error: error.message });
    }
  };
}

export function screenshots() {
  let dir;
  const install = (server) => { server.middlewares.use(PATH, handler(dir)); };
  return {
    name: 'outkarst-screenshots',
    config: () => ({ server: { watch: { ignored: ['**/screenshots/**'] } } }),
    configResolved(config) { dir = resolve(config.root, process.env.OUTKARST_SCREENSHOTS || 'screenshots'); },
    configureServer: install,
    configurePreviewServer: install,
  };
}
