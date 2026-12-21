import * as THREE from 'three';
import { PRESETS, sampleDensity, WORLD_MAX_Y } from './density.js';
import { buildSurfaceNetsChunk } from './surfaceNets.js';

// =========================================================
// RENDERER & NEUTRAL ARCHITECTURAL LIGHTING (PURE TOPOLOGY FOCUS)
// =========================================================
const canvas = document.getElementById('lab-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x19202e);
scene.fog = new THREE.FogExp2(0x19202e, 0.00145);

const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.25, 2200);

// Clean neutral 3-point clay lighting so overhangs, shafts, ledges & wormholes pop clearly!
const hemi = new THREE.HemisphereLight(0xd8e8ff, 0x262c3a, 0.95);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.35);
keyLight.position.set(160, 280, 120);
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0x7cb8ff, 0.55);
rimLight.position.set(-180, 90, -160);
scene.add(rimLight);

// =========================================================
// CHUNKED 3D VOLUMETRIC STREAMING MANAGER
// =========================================================
const CELLS_XZ = 24;
const CELLS_Y = 48;
const VOXEL_SIZE = 4.5; // Each chunk = 108m x 216m x 108m of pure 3D volumetric terrain!
const CHUNK_WORLD_SIZE = CELLS_XZ * VOXEL_SIZE;
const VIEW_RADIUS_CHUNKS = 3; // 7x7 grid = 756m x 756m x 216m live around camera

const terrainMat = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.88,
  metalness: 0.05,
  flatShading: true,
  side: THREE.DoubleSide,
});

const cfg = { ...PRESETS.huntedWorld };
const chunks = new Map(); // key "cx,cz" -> THREE.Mesh | null
const buildQueue = [];
const queuedKeys = new Set();

function clearAllChunks() {
  for (const mesh of chunks.values()) {
    if (mesh) {
      scene.remove(mesh);
      mesh.geometry.dispose();
    }
  }
  chunks.clear();
  buildQueue.length = 0;
  queuedKeys.clear();
}

function updateChunkStreaming(camX, camZ) {
  const curCx = Math.floor(camX / CHUNK_WORLD_SIZE);
  const curCz = Math.floor(camZ / CHUNK_WORLD_SIZE);

  // Enqueue missing chunks in spiral / distance order
  const needed = [];
  for (let dz = -VIEW_RADIUS_CHUNKS; dz <= VIEW_RADIUS_CHUNKS; dz++) {
    for (let dx = -VIEW_RADIUS_CHUNKS; dx <= VIEW_RADIUS_CHUNKS; dx++) {
      const cx = curCx + dx;
      const cz = curCz + dz;
      const key = `${cx},${cz}`;
      if (!chunks.has(key) && !queuedKeys.has(key)) {
        needed.push({ cx, cz, key, d2: dx * dx + dz * dz });
      }
    }
  }
  needed.sort((a, b) => a.d2 - b.d2);
  for (const item of needed) {
    buildQueue.push(item);
    queuedKeys.add(item.key);
  }

  // Unload far chunks
  for (const [key, mesh] of chunks.entries()) {
    const [cx, cz] = key.split(',').map(Number);
    if (Math.abs(cx - curCx) > VIEW_RADIUS_CHUNKS + 1 || Math.abs(cz - curCz) > VIEW_RADIUS_CHUNKS + 1) {
      if (mesh) {
        scene.remove(mesh);
        mesh.geometry.dispose();
      }
      chunks.delete(key);
    }
  }

  // Build up to 2 chunks per frame so streaming stays silky smooth!
  const budget = chunks.size < 9 ? 3 : 1;
  for (let i = 0; i < budget && buildQueue.length > 0; i++) {
    const item = buildQueue.shift();
    queuedKeys.delete(item.key);
    if (chunks.has(item.key)) continue;

    const geo = buildSurfaceNetsChunk(item.cx, item.cz, CELLS_XZ, CELLS_Y, VOXEL_SIZE, cfg);
    if (geo) {
      const mesh = new THREE.Mesh(geo, terrainMat);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      scene.add(mesh);
      chunks.set(item.key, mesh);
    } else {
      chunks.set(item.key, null);
    }
  }
}

// =========================================================
// FLY / WALK DUAL-MODE CAMERA CONTROLLER
// =========================================================
let mode = 'FLY'; // 'FLY' | 'WALK'
let flySpeed = 48;
const pos = new THREE.Vector3(0, 128, 0);
const vel = new THREE.Vector3();
let yaw = 0;
let pitch = -0.25;
let isGrounded = false;

const keys = {};
const raycaster = new THREE.Raycaster();
const downDir = new THREE.Vector3(0, -1, 0);
const upDir = new THREE.Vector3(0, 1, 0);
const horizDirs = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2;
  return new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
});

const modeBadge = document.getElementById('mode-badge');
const coordsEl = document.getElementById('coords');
const panelEl = document.getElementById('panel');
const btnMode = document.getElementById('btn-mode');

function updateModeUI() {
  const locked = document.pointerLockElement === canvas;
  const lockHint = locked ? 'ESC TO RELEASE' : 'CLICK CANVAS TO LOOK';
  modeBadge.textContent =
    mode === 'FLY'
      ? `FLY MODE (${Math.round(flySpeed)} m/s) · ${lockHint}`
      : `WALK MODE (HUMAN SCALE) · ${lockHint}`;
  btnMode.textContent = mode === 'FLY' ? 'WALK MODE (V)' : 'FLY MODE (V)';
}

function toggleMode() {
  mode = mode === 'FLY' ? 'WALK' : 'FLY';
  vel.set(0, 0, 0);
  // If switching to WALK inside solid rock, nudge upward into nearest open air pocket
  if (mode === 'WALK') {
    let tries = 0;
    while (sampleDensity(pos.x, pos.y + 1.5, pos.z, cfg) > 0 && pos.y < WORLD_MAX_Y && tries < 60) {
      pos.y += 3.5;
      tries++;
    }
  }
  updateModeUI();
}

canvas.addEventListener('click', () => {
  canvas.requestPointerLock?.();
});
document.addEventListener('pointerlockchange', updateModeUI);

window.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  yaw -= e.movementX * 0.0022;
  pitch = Math.max(-Math.PI * 0.48, Math.min(Math.PI * 0.48, pitch - e.movementY * 0.0022));
});

window.addEventListener('wheel', (e) => {
  if (mode !== 'FLY') return;
  flySpeed = Math.max(12, Math.min(220, flySpeed * (e.deltaY < 0 ? 1.15 : 0.87)));
  updateModeUI();
});

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'KeyV' && !e.repeat) toggleMode();
  if (e.code === 'KeyG' && !e.repeat) {
    terrainMat.wireframe = !terrainMat.wireframe;
  }
  if (e.code === 'Tab') {
    e.preventDefault();
    panelEl.classList.toggle('hidden');
  }
});
window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
});

function getActiveChunkMeshes() {
  const curCx = Math.floor(pos.x / CHUNK_WORLD_SIZE);
  const curCz = Math.floor(pos.z / CHUNK_WORLD_SIZE);
  const list = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const m = chunks.get(`${curCx + dx},${curCz + dz}`);
      if (m) list.push(m);
    }
  }
  return list;
}

function updateController(dt) {
  let fwd = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  let right = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);

  if (mode === 'FLY') {
    const up = (keys.Space ? 1 : 0) - (keys.KeyC || keys.ShiftLeft || keys.ControlLeft ? 1 : 0);
    const euler = new THREE.Euler(pitch, yaw, 0, 'YXZ');
    const fwdVec = new THREE.Vector3(0, 0, -1).applyEuler(euler);
    const rightVec = new THREE.Vector3(1, 0, 0).applyEuler(euler);
    const move = new THREE.Vector3()
      .addScaledVector(fwdVec, fwd)
      .addScaledVector(rightVec, right);
    move.y += up;
    if (move.lengthSq() > 0) move.normalize();
    pos.addScaledVector(move, flySpeed * dt);
  } else {
    // True 3D volumetric WALK MODE on the single unified terrain mesh!
    const eyeH = 1.65;
    const speed = keys.ShiftLeft ? 16 : 8.5;
    if (fwd !== 0 || right !== 0) {
      const len = Math.hypot(fwd, right);
      fwd /= len;
      right /= len;
      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);
      const dx = -sinY * fwd + cosY * right;
      const dz = -cosY * fwd - sinY * right;
      vel.x += (dx * speed - vel.x) * Math.min(1, dt * 12);
      vel.z += (dz * speed - vel.z) * Math.min(1, dt * 12);
    } else {
      vel.x *= Math.max(0, 1 - 10 * dt);
      vel.z *= Math.max(0, 1 - 10 * dt);
    }

    // Low-gravity alien jump feel: easy & fun to scale vertical ledges & bridges!
    if (keys.Space && isGrounded) {
      vel.y = keys.ShiftLeft ? 25 : 15; // Space = ~8m jump, Shift+Space = ~22m heroic leap!
      isGrounded = false;
    }

    vel.y -= 14 * dt; // Low gravity for effortless vertical exploration
    pos.addScaledVector(vel, dt);

    const nearby = getActiveChunkMeshes();
    if (nearby.length > 0) {
      // Horizontal wall pushout (ignores walkable slopes normal.y > 0.5)
      const origin = new THREE.Vector3(pos.x, pos.y + 0.9, pos.z);
      const nVec = new THREE.Vector3();
      for (let i = 0; i < horizDirs.length; i++) {
        const d = horizDirs[i];
        raycaster.set(origin, d);
        raycaster.near = 0.05;
        raycaster.far = 0.9;
        const hits = raycaster.intersectObjects(nearby, false);
        if (hits.length > 0) {
          if (hits[0].face) {
            nVec.copy(hits[0].face.normal);
            if (nVec.y > 0.5) continue;
          }
          const pen = 0.9 - hits[0].distance;
          pos.x -= d.x * pen;
          pos.z -= d.z * pen;
        }
      }

      // Ground raycast straight down from head
      origin.set(pos.x, pos.y + eyeH, pos.z);
      raycaster.set(origin, downDir);
      raycaster.near = 0.05;
      raycaster.far = eyeH + 0.85;
      const floorHits = raycaster.intersectObjects(nearby, false);
      if (floorHits.length > 0) {
        const floorY = origin.y - floorHits[0].distance;
        if (pos.y <= floorY + 0.15 && vel.y <= 0) {
          pos.y = floorY;
          vel.y = 0;
          isGrounded = true;
        } else {
          isGrounded = false;
        }
      } else {
        isGrounded = false;
      }

      // Ceiling raycast straight up
      origin.set(pos.x, pos.y + 0.5, pos.z);
      raycaster.set(origin, upDir);
      raycaster.near = 0.05;
      raycaster.far = eyeH + 0.25;
      const ceilHits = raycaster.intersectObjects(nearby, false);
      if (ceilHits.length > 0 && vel.y > 0) {
        vel.y = 0;
      }
    }

    if (pos.y < 2) {
      pos.y = 2;
      vel.y = 0;
      isGrounded = true;
    }
  }

  camera.position.set(pos.x, pos.y + (mode === 'WALK' ? 1.65 : 0), pos.z);
  camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
}

// =========================================================
// LIVE UI CONTROLS & PRESETS
// =========================================================
const sliderKeys = ['openBasins', 'highBridges', 'verticality', 'wormholes', 'strata', 'gyroidMix', 'caveScale', 'terraceFlatness'];

function syncSlidersFromCfg() {
  for (const k of sliderKeys) {
    const sl = document.getElementById(`sl-${k}`);
    const vl = document.getElementById(`val-${k}`);
    if (sl) sl.value = cfg[k];
    if (vl) vl.textContent = Number(cfg[k]).toFixed(2);
  }
}

for (const k of sliderKeys) {
  const sl = document.getElementById(`sl-${k}`);
  const vl = document.getElementById(`val-${k}`);
  sl.addEventListener('input', () => {
    cfg[k] = parseFloat(sl.value);
    vl.textContent = cfg[k].toFixed(2);
  });
  sl.addEventListener('change', () => {
    clearAllChunks();
  });
}

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    Object.assign(cfg, PRESETS[btn.dataset.preset]);
    syncSlidersFromCfg();
    clearAllChunks();
  });
});

document.getElementById('btn-seed').addEventListener('click', () => {
  cfg.seed = Math.floor(Math.random() * 9999);
  clearAllChunks();
});
document.getElementById('btn-regen').addEventListener('click', () => {
  clearAllChunks();
});
document.getElementById('btn-wire').addEventListener('click', () => {
  terrainMat.wireframe = !terrainMat.wireframe;
});
btnMode.addEventListener('click', toggleMode);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

syncSlidersFromCfg();
updateModeUI();

// =========================================================
// MAIN LOOP
// =========================================================
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  updateController(dt);
  updateChunkStreaming(pos.x, pos.z);

  coordsEl.textContent = `X: ${Math.round(pos.x)}  Y: ${Math.round(pos.y)}  Z: ${Math.round(pos.z)} · CHUNKS: ${chunks.size} · SEED: ${cfg.seed}`;
  renderer.render(scene, camera);
}

animate();
