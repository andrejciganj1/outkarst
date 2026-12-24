import { CAVE_TRAILS } from './caveTrails.js';
import { CELL, IN_REACH, LIT, TILE, TILE_CELLS } from './shadowTile.js';
import { SANCTUM_POS } from './volumetricWorld.js';
import { EYE_POS } from './watcher.js';

const VIEW_RADIUS = 460; // Metres from the centre to the edge
const SPAN = Math.ceil((VIEW_RADIUS * 2) / TILE) + 1; // Tiles across the drawn part
const KEEP = SPAN; // Tiles further away than this are dropped
const HEADROOM = 12; // Rock this far above the player is a roof: the map then shows the floor below it
const REPAINT_CLIMB = 4; // Metres up or down before roofs are judged again

const createShadowWorker = () => new Worker(new URL('./shadowWorker.js', import.meta.url), { type: 'module' });

/**
 * Round map around the player, north up. Dark blue: hidden from the Arbiter, by rock or a tower. Amber: it can see you
 * there. Grey: open, but too far away for it. A worker works out the shadows in tiles (shadowTile.js), nearest first.
 */
export class ShadowMinimap {
  constructor(canvas, speedBuffs, towers = [], createWorker = createShadowWorker) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = canvas.width;
    this.viewRadius = VIEW_RADIUS;
    this.visible = true;
    this.towers = towers;
    this.speedBuffs = speedBuffs;

    this.tiles = new Map(); // "tx,tz" -> what buildShadowTile returned
    this.busy = null; // Key of the tile being worked out
    this.shadows = document.createElement('canvas');
    this.shadows.width = this.shadows.height = SPAN * TILE_CELLS;
    this.shadowCtx = this.shadows.getContext('2d');
    this.originX = this.originZ = NaN; // Tile in the top left corner of that canvas
    this.paintedY = 0;
    this.worker = createWorker();
    this.worker.onmessage = ({ data }) => {
      this.tiles.set(this.busy, data);
      this.busy = null;
      this._paint(data);
      this._request();
    };
    this.worker.onerror = (e) => {
      console.error(`[ShadowMinimap] tile ${this.busy} failed: ${e.message}`);
      this.tiles.set(this.busy, null); // Stays blank
      this.busy = null;
      this._request();
    };
    this.worker.postMessage({ shafts: towers.map((t) => t.shaft) });
  }

  // Asks for the missing tile nearest to the player
  _request() {
    if (this.busy) return;
    let best = null, bestDist = Infinity;
    for (let j = 0; j < SPAN; j++) {
      for (let i = 0; i < SPAN; i++) {
        const tx = this.originX + i, tz = this.originZ + j;
        const dist = Math.hypot((tx + 0.5) * TILE - this.playerX, (tz + 0.5) * TILE - this.playerZ);
        if (dist < bestDist && !this.tiles.has(`${tx},${tz}`)) {
          best = { tx, tz };
          bestDist = dist;
        }
      }
    }
    if (!best) return;
    this.busy = `${best.tx},${best.tz}`;
    this.worker.postMessage(best);
  }

  _paint(tile) {
    const px = (tile.tx - this.originX) * TILE_CELLS, py = (tile.tz - this.originZ) * TILE_CELLS;
    if (px < 0 || py < 0 || px >= this.shadows.width || py >= this.shadows.height) return;
    const img = this.shadowCtx.createImageData(TILE_CELLS, TILE_CELLS);
    for (let c = 0; c < tile.top.length; c++) {
      const flags = tile.top[c] > this.paintedY + HEADROOM ? tile.floorFlags[c] : tile.topFlags[c];
      const light = 0.45 + 0.75 * (tile.relief[c] / 255);
      const [r, g, b] = !(flags & LIT) ? [17, 24, 44] : flags & IN_REACH ? [150, 102, 58] : [84, 88, 98];
      img.data.set([r * light, g * light, b * light, 255], c * 4);
    }
    this.shadowCtx.putImageData(img, px, py);
  }

  _updateShadows({ x, y, z }) {
    this.playerX = x;
    this.playerZ = z;
    const originX = Math.floor((x - VIEW_RADIUS) / TILE), originZ = Math.floor((z - VIEW_RADIUS) / TILE);
    if (originX !== this.originX || originZ !== this.originZ) {
      this.originX = originX;
      this.originZ = originZ;
      this.paintedY = y;
      this.shadowCtx.clearRect(0, 0, this.shadows.width, this.shadows.height);
      for (const [key, tile] of this.tiles) {
        const [tx, tz] = key.split(',').map(Number);
        if (Math.abs(tx - originX) > KEEP || Math.abs(tz - originZ) > KEEP) this.tiles.delete(key);
        else if (tile) this._paint(tile);
      }
      this._request();
    } else if (Math.abs(y - this.paintedY) > REPAINT_CLIMB) {
      this.paintedY = y;
      for (const tile of this.tiles.values()) if (tile?.roofed) this._paint(tile);
    }
  }

  toggle() {
    this.visible = !this.visible;
    this.canvas.parentElement.classList.toggle('hidden', !this.visible);
  }

  render(player, watcher) {
    if (!this.visible) return;
    const ctx = this.ctx;
    const s = this.size;
    const half = s * 0.5;
    const scale = half / this.viewRadius; // pixels per world meter

    ctx.clearRect(0, 0, s, s);

    // Clip to circular radar mask
    ctx.save();
    ctx.beginPath();
    ctx.arc(half, half, half - 1, 0, Math.PI * 2);
    ctx.clip();

    // Fill background void
    ctx.fillStyle = '#070910';
    ctx.fillRect(0, 0, s, s);

    this._updateShadows(player.position);
    const cell = CELL * scale;
    ctx.drawImage(
      this.shadows,
      half + (this.originX * TILE - player.position.x) * scale,
      half + (this.originZ * TILE - player.position.z) * scale,
      this.shadows.width * cell,
      this.shadows.height * cell
    );

    // The Sanctum
    ctx.strokeStyle = '#8ee4ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(half + (SANCTUM_POS.x - player.position.x) * scale, half + (SANCTUM_POS.z - player.position.z) * scale, 16, 0, Math.PI * 2);
    ctx.stroke();

    // Draw live Watcher Focus Beam & Spotlight sweeping across the terrain!
    const fx = half + (watcher.focusPos.x - player.position.x) * scale;
    const fy = half + (watcher.focusPos.z - player.position.z) * scale;
    const ex = half + (EYE_POS.x - player.position.x) * scale;
    const ey = half + (EYE_POS.z - player.position.z) * scale;

    const beamDist = Math.hypot(
      watcher.focusPos.x - EYE_POS.x,
      watcher.focusPos.y - EYE_POS.y,
      watcher.focusPos.z - EYE_POS.z
    );
    const spotR = Math.max(8, Math.tan(0.044) * beamDist * scale);

    const isAlert = watcher.state === 'TURNING' || watcher.state === 'LOCKED';
    const beamColor = isAlert ? '255, 65, 30' : '255, 175, 80';

    // Subtle beam ray line from the Eye toward focus spot
    const dx = fx - ex;
    const dy = fy - ey;
    const dLen = Math.hypot(dx, dy) + 0.001;
    const perpX = (-dy / dLen) * spotR;
    const perpY = (dx / dLen) * spotR;

    ctx.fillStyle = `rgba(${beamColor}, 0.14)`;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(fx + perpX, fy + perpY);
    ctx.lineTo(fx - perpX, fy - perpY);
    ctx.closePath();
    ctx.fill();

    // Spotlight impact circle on terrain
    const grad = ctx.createRadialGradient(fx, fy, 1, fx, fy, spotR);
    grad.addColorStop(0, `rgba(${beamColor}, 0.65)`);
    grad.addColorStop(0.65, `rgba(${beamColor}, 0.28)`);
    grad.addColorStop(1, `rgba(${beamColor}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(fx, fy, spotR, 0, Math.PI * 2);
    ctx.fill();

    // The marked trails through the caves
    ctx.strokeStyle = 'rgba(255, 184, 82, 0.75)';
    ctx.lineWidth = 1.6;
    for (const trail of CAVE_TRAILS) {
      ctx.beginPath();
      for (const [x, , z] of trail) ctx.lineTo(half + (x - player.position.x) * scale, half + (z - player.position.z) * scale);
      ctx.stroke();
    }

    // Speed Surges: small dots, only while they can be picked up
    ctx.fillStyle = '#ffe066';
    for (const b of this.speedBuffs) {
      const bx = half + (b.x - player.position.x) * scale;
      const by = half + (b.z - player.position.z) * scale;
      if (b.cooldown > 0 || bx < -5 || bx > s + 5 || by < -5 || by > s + 5) continue;
      ctx.beginPath();
      ctx.arc(bx, by, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Nearby towers (red = laser, lime = blaster or missiles, cyan = disabled)
    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      const tx = half + (t.x - player.position.x) * scale;
      const ty = half + (t.z - player.position.z) * scale;
      if (tx < -10 || tx > s + 10 || ty < -10 || ty > s + 10) continue;
      ctx.fillStyle = t.disabled ? '#6ad8ff' : (t.mapColor ?? '#ff3344');
      ctx.beginPath();
      ctx.arc(tx, ty, 3.6, 0, Math.PI * 2);
      ctx.fill();
      if (!t.disabled) {
        ctx.strokeStyle = t.mapColor ? 'rgba(184, 255, 60, 0.35)' : 'rgba(255, 50, 65, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(tx, ty, 6.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Draw subtle range ring
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(half, half, half * 0.5, 0, Math.PI * 2);
    ctx.stroke();

    // Player directional chevron in center
    ctx.save();
    ctx.translate(half, half);
    // Player yaw=0 faces North (-Z, which is up/-Y on canvas)
    ctx.rotate(-player.yaw);
    ctx.fillStyle =
      watcher.state === 'LOCKED'
        ? '#ff3b1f'
        : watcher.isExposed
        ? '#ffaa44'
        : '#8ee4ff';
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.restore(); // end circular clip

    // Sanctum direction pip on the outer rim
    const toSancX = SANCTUM_POS.x - player.position.x;
    const toSancZ = SANCTUM_POS.z - player.position.z;
    const sancAngle = Math.atan2(toSancZ, toSancX);
    const pipX = half + Math.cos(sancAngle) * (half - 4);
    const pipY = half + Math.sin(sancAngle) * (half - 4);
    ctx.fillStyle = '#8ee4ff';
    ctx.beginPath();
    ctx.arc(pipX, pipY, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
}
