import { getMacroElevation, SANCTUM_POS } from './volumetricWorld.js';
import { EYE_POS, WATCHER_REACH } from './watcher.js';
import { TOWER_RANGE } from './towers.js';

const MAP_WORLD_X = 14000;
const MAP_WORLD_Z = 22400;
const BAKED_RES = 256;

/**
 * Tactical shadow minimap:
 * - Pre-bakes real terrain elevation + true line-of-sight shadows cast by the Watcher
 *   plus projected boulder, monolith, bridge, cave, and underground tunnel shadows!
 * - Renders a smooth player-centered view with the live sweeping Focus Beam & Sanctum compass.
 */
export class ShadowMinimap {
  constructor(canvas, fullMapCanvas, mapFeatures, towers = []) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = canvas.width;
    this.viewRadius = 460; // meters visible from center to edge (920m diameter!)
    this.visible = true;
    this.towers = towers;

    this.fullCanvas = fullMapCanvas;
    this.fullCtx = fullMapCanvas.getContext('2d');
    this.fullOpen = false;

    // Breadcrumb trail of player's expedition across the valley
    this.trail = [];
    this._lastTrailX = Infinity;
    this._lastTrailZ = Infinity;

    this.bakedCanvas = document.createElement('canvas');
    this.bakedCanvas.width = BAKED_RES;
    this.bakedCanvas.height = BAKED_RES;
    this._bakeShadowTerrain(mapFeatures);
  }

  resetTrail() {
    this.trail.length = 0;
    this._lastTrailX = Infinity;
    this._lastTrailZ = Infinity;
  }

  toggleFullMap(forceState) {
    this.fullOpen = typeof forceState === 'boolean' ? forceState : !this.fullOpen;
    this.fullCanvas.parentElement.classList.toggle('hidden', !this.fullOpen);
  }

  _worldToBakedX(wx) {
    return ((wx + MAP_WORLD_X * 0.5) / MAP_WORLD_X) * BAKED_RES;
  }

  _worldToBakedY(wz) {
    return ((wz + MAP_WORLD_Z * 0.5) / MAP_WORLD_Z) * BAKED_RES;
  }

  _bakeShadowTerrain(features) {
    const ctx = this.bakedCanvas.getContext('2d');
    const img = ctx.createImageData(BAKED_RES, BAKED_RES);
    const data = img.data;

    // 1. Pre-sample heights into a flat Float32Array ONCE (65k calls instead of 12 million!)
    const heights = new Float32Array(BAKED_RES * BAKED_RES);
    const stepX = MAP_WORLD_X / BAKED_RES;
    const stepZ = MAP_WORLD_Z / BAKED_RES;
    for (let py = 0; py < BAKED_RES; py++) {
      const wz = (py / BAKED_RES - 0.5) * MAP_WORLD_Z;
      const row = py * BAKED_RES;
      for (let px = 0; px < BAKED_RES; px++) {
        const wx = (px / BAKED_RES - 0.5) * MAP_WORLD_X;
        heights[row + px] = getMacroElevation(wx, wz);
      }
    }

    const eyeBx = this._worldToBakedX(EYE_POS.x);
    const eyeBy = this._worldToBakedY(EYE_POS.z);

    // 2. Shade every pixel using O(1) height-grid lookups for normals & raymarched Eye shadows!
    for (let py = 0; py < BAKED_RES; py++) {
      const wz = (py / BAKED_RES - 0.5) * MAP_WORLD_Z;
      const row = py * BAKED_RES;
      const pyPrev = Math.max(0, py - 1);
      const pyNext = Math.min(BAKED_RES - 1, py + 1);

      for (let px = 0; px < BAKED_RES; px++) {
        const wx = (px / BAKED_RES - 0.5) * MAP_WORLD_X;
        const hCenter = heights[row + px];

        const pxPrev = Math.max(0, px - 1);
        const pxNext = Math.min(BAKED_RES - 1, px + 1);
        const dydx = (heights[row + pxNext] - heights[row + pxPrev]) / (stepX * (pxNext - pxPrev || 1));
        const dydz = (heights[pyNext * BAKED_RES + px] - heights[pyPrev * BAKED_RES + px]) / (stepZ * (pyNext - pyPrev || 1));
        const invN = 1 / Math.hypot(-dydx, 1, -dydz);
        const nx = -dydx * invN;
        const ny = invN;
        const nz = -dydz * invN;

        const toEyeX = EYE_POS.x - wx;
        const toEyeY = EYE_POS.y - hCenter;
        const toEyeZ = EYE_POS.z - wz;
        const distEye = Math.hypot(toEyeX, toEyeY, toEyeZ);
        const ndl = Math.max(0, (nx * toEyeX + ny * toEyeY + nz * toEyeZ) / distEye);

        const horizDist = Math.hypot(toEyeX, toEyeZ);
        const inReach = horizDist <= WATCHER_REACH;
        let inShadow = !inReach || ndl < 0.06;

        // Ultra-fast O(1) grid shadow raymarch toward EYE_POS!
        if (!inShadow && horizDist > 160) {
          const steps = 28;
          const dbx = (eyeBx - px) / steps;
          const dby = (eyeBy - py) / steps;
          const dhy = (EYE_POS.y - (hCenter + 2.5)) / steps;
          for (let s = 1; s < steps - 1; s++) {
            const sx = Math.round(px + dbx * s);
            const sy = Math.round(py + dby * s);
            if (sx < 0 || sx >= BAKED_RES || sy < 0 || sy >= BAKED_RES) break;
            if (heights[sy * BAKED_RES + sx] > hCenter + 2.5 + dhy * s) {
              inShadow = true;
              break;
            }
          }
        }

        const elev = Math.max(0, Math.min(1, hCenter / 920));
        let r, g, b;
        if (!inReach) {
          if (wz > 6200) {
            r = 28 + elev * 48;
            g = 34 + elev * 52;
            b = 48 + elev * 58;
          } else if (wz > 1800) {
            r = 58 + elev * 64;
            g = 36 + elev * 38;
            b = 28 + elev * 28;
          } else {
            r = 26 + elev * 40;
            g = 30 + elev * 42;
            b = 40 + elev * 48;
          }
        } else if (inShadow) {
          r = 12 + elev * 18;
          g = 17 + elev * 22;
          b = 30 + elev * 30;
        } else {
          const lit = 0.42 + ndl * 0.58;
          r = (58 + elev * 56) * lit;
          g = (42 + elev * 40) * lit;
          b = (30 + elev * 26) * lit;
        }

        const idx = (row + px) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    const sx = BAKED_RES / MAP_WORLD_X;
    const sz = BAKED_RES / MAP_WORLD_Z;

    // 2. Speed Surge buff markers (luminous gold dots in the > 10km frontier)
    if (features.buffs) {
      ctx.fillStyle = '#ffe066';
      for (let i = 0; i < features.buffs.length; i++) {
        const bf = features.buffs[i];
        const bx = this._worldToBakedX(bf.x);
        const by = this._worldToBakedY(bf.z);
        ctx.beginPath();
        ctx.arc(bx, by, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. High-Jump Launch Pad markers (luminous violet dots)
    if (features.jumpPads) {
      ctx.fillStyle = '#c27dff';
      for (let i = 0; i < features.jumpPads.length; i++) {
        const jp = features.jumpPads[i];
        const jx = this._worldToBakedX(jp.x);
        const jy = this._worldToBakedY(jp.z);
        ctx.beginPath();
        ctx.arc(jx, jy, 1.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Northern Sanctum / Arbiter marker
    const sancX = this._worldToBakedX(SANCTUM_POS.x);
    const sancY = this._worldToBakedY(SANCTUM_POS.z);
    ctx.strokeStyle = '#8ee4ff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(sancX, sancY, 4.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  toggle() {
    this.visible = !this.visible;
    this.canvas.parentElement.classList.toggle('hidden', !this.visible);
  }

  render(player, watcher) {
    // Record expedition trail point every ~18m
    const dxT = player.position.x - this._lastTrailX;
    const dzT = player.position.z - this._lastTrailZ;
    if (dxT * dxT + dzT * dzT > 324) {
      this.trail.push([player.position.x, player.position.z]);
      if (this.trail.length > 600) this.trail.shift();
      this._lastTrailX = player.position.x;
      this._lastTrailZ = player.position.z;
    }

    if (this.fullOpen) {
      this._renderFullMap(player, watcher);
    }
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

    // Draw baked shadow terrain cropped around player (North-up so landmarks stay intuitive)
    const srcW = (this.viewRadius * 2 / MAP_WORLD_X) * BAKED_RES;
    const srcH = (this.viewRadius * 2 / MAP_WORLD_Z) * BAKED_RES;
    const srcX = this._worldToBakedX(player.position.x) - srcW * 0.5;
    const srcY = this._worldToBakedY(player.position.z) - srcH * 0.5;

    ctx.drawImage(this.bakedCanvas, srcX, srcY, srcW, srcH, 0, 0, s, s);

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

    // Draw nearby Laser Sentinel Towers on minimap (red = active, cyan = disabled)
    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      const tx = half + (t.x - player.position.x) * scale;
      const ty = half + (t.z - player.position.z) * scale;
      if (tx < -10 || tx > s + 10 || ty < -10 || ty > s + 10) continue;
      ctx.fillStyle = t.disabled ? '#6ad8ff' : '#ff3344';
      ctx.beginPath();
      ctx.arc(tx, ty, 3.6, 0, Math.PI * 2);
      ctx.fill();
      if (!t.disabled) {
        ctx.strokeStyle = 'rgba(255, 50, 65, 0.35)';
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

  _renderFullMap(player, watcher) {
    const ctx = this.fullCtx;
    const w = this.fullCanvas.width;
    const h = this.fullCanvas.height;

    // Full 20km expedition continent bounds (x: -6400..+6400, z: -10400..+10800)
    const minX = -6400;
    const maxX = 6400;
    const minZ = -10400;
    const maxZ = 10800;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;

    const toCanvasX = (wx) => ((wx - minX) / spanX) * w;
    const toCanvasY = (wz) => ((wz - minZ) / spanZ) * h;

    ctx.clearRect(0, 0, w, h);

    const sx = this._worldToBakedX(minX);
    const sy = this._worldToBakedY(minZ);
    const sw = (spanX / MAP_WORLD_X) * BAKED_RES;
    const sh = (spanZ / MAP_WORLD_Z) * BAKED_RES;
    ctx.drawImage(this.bakedCanvas, sx, sy, sw, sh, 0, 0, w, h);

    // Subtle 2 km coordinate grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let gx = -4000; gx <= 4000; gx += 2000) {
      const cx = toCanvasX(gx);
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h);
      ctx.stroke();
    }
    for (let gz = -8000; gz <= 10000; gz += 2000) {
      const cy = toCanvasY(gz);
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(w, cy);
      ctx.stroke();
    }

    // Dashed amber boundary showing the Watcher's 7.6 km Hunting Reach!
    const exReach = toCanvasX(EYE_POS.x);
    const eyReach = toCanvasY(EYE_POS.z);
    const reachRx = (WATCHER_REACH / spanX) * w;
    const reachRy = (WATCHER_REACH / spanZ) * h;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 130, 60, 0.45)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.ellipse(exReach, eyReach, reachRx, reachRy, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Draw Laser Sentinel Towers & their 1 km range circles on the full map!
    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      const tx = toCanvasX(t.x);
      const ty = toCanvasY(t.z);
      if (!t.disabled) {
        ctx.strokeStyle = 'rgba(255, 50, 65, 0.24)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(tx, ty, (TOWER_RANGE / spanX) * w, (TOWER_RANGE / spanZ) * h, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = t.disabled ? '#6ad8ff' : '#ff3344';
      ctx.beginPath();
      ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw player's explored expedition trail
    if (this.trail.length > 1) {
      ctx.strokeStyle = 'rgba(142, 228, 255, 0.55)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(toCanvasX(this.trail[0][0]), toCanvasY(this.trail[0][1]));
      for (let i = 1; i < this.trail.length; i++) {
        ctx.lineTo(toCanvasX(this.trail[i][0]), toCanvasY(this.trail[i][1]));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Draw live Watcher Focus Beam & Spotlight across the full valley
    const ex = toCanvasX(EYE_POS.x);
    const ey = toCanvasY(EYE_POS.z);
    const fx = toCanvasX(watcher.focusPos.x);
    const fy = toCanvasY(watcher.focusPos.z);

    const beamDist = Math.hypot(
      watcher.focusPos.x - EYE_POS.x,
      watcher.focusPos.y - EYE_POS.y,
      watcher.focusPos.z - EYE_POS.z
    );
    const spotR = Math.max(8, (Math.tan(0.044) * beamDist / spanX) * w);
    const isAlert = watcher.state === 'TURNING' || watcher.state === 'LOCKED';
    const beamColor = isAlert ? '255, 65, 30' : '255, 175, 80';

    const dx = fx - ex;
    const dy = fy - ey;
    const dLen = Math.hypot(dx, dy) + 0.001;
    const perpX = (-dy / dLen) * spotR;
    const perpY = (dx / dLen) * spotR;

    ctx.fillStyle = `rgba(${beamColor}, 0.16)`;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(fx + perpX, fy + perpY);
    ctx.lineTo(fx - perpX, fy - perpY);
    ctx.closePath();
    ctx.fill();

    const grad = ctx.createRadialGradient(fx, fy, 1, fx, fy, spotR);
    grad.addColorStop(0, `rgba(${beamColor}, 0.72)`);
    grad.addColorStop(0.65, `rgba(${beamColor}, 0.3)`);
    grad.addColorStop(1, `rgba(${beamColor}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(fx, fy, spotR, 0, Math.PI * 2);
    ctx.fill();

    // Northern Spire / Eye & Sanctum icon
    const sxPos = toCanvasX(SANCTUM_POS.x);
    const syPos = toCanvasY(SANCTUM_POS.z);
    ctx.strokeStyle = '#ff9b42';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sxPos, syPos, 11, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#8ee4ff';
    ctx.beginPath();
    ctx.arc(sxPos, syPos, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = 'rgba(142, 228, 255, 0.9)';
    ctx.textAlign = 'center';
    ctx.fillText('SANCTUM / ARBITER', sxPos, syPos - 16);

    // Player live marker & facing chevron
    const px = toCanvasX(player.position.x);
    const py = toCanvasY(player.position.z);

    ctx.strokeStyle = 'rgba(142, 228, 255, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(px, py, 11, 0, Math.PI * 2);
    ctx.stroke();

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-player.yaw);
    ctx.fillStyle =
      watcher.state === 'LOCKED'
        ? '#ff3b1f'
        : watcher.isExposed
        ? '#ffaa44'
        : '#8ee4ff';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.5, 5.5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5.5, 5.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
