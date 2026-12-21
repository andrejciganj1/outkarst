import * as THREE from 'three/webgpu';
import {
  uniform,
  uv,
  positionLocal,
  normalView,
  positionViewDirection,
  vec3,
  float,
  sin,
  atan2,
  length,
  dot,
  abs,
  pow,
  exp,
  smoothstep,
  mix,
  clamp,
  mod,
} from 'three/tsl';
import { buildVolumetricWorld, SANCTUM_POS, SANCTUM_WIN_RADIUS, SPAWN_POS } from './volumetricWorld.js';
import { Watcher } from './watcher.js';
import { Player } from './player.js';
import { DreadAudio } from './audio.js';
import { ShadowMinimap } from './minimap.js';
import { LaserTowerManager } from './towers.js';

// =========================================================
// WEBGPU RENDERER & SCENE SETUP
// =========================================================
const canvas = document.getElementById('game-canvas');
const renderer = new THREE.WebGPURenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.LinearToneMapping;
renderer.toneMappingExposure = 1.08;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0c1120);
// Cosmic twilight-indigo horizon fog matching the nebula sky so distant 3D mountains (up to 17.8km+)
// read as dramatic layered silhouettes instead of washing out!
scene.fog = new THREE.FogExp2(0x131a2c, 0.000044);

const camera = new THREE.PerspectiveCamera(
  64,
  window.innerWidth / window.innerHeight,
  0.32,
  26000
);
// Add camera to scene so player-attached flashlight renders properly!
scene.add(camera);

// Diffuse cosmic starlight & nebula sky illumination + subtle warm ground bounce
const hemiLight = new THREE.HemisphereLight(0x7898d4, 0x2c2424, 0.50);
scene.add(hemiLight);

const ambientLight = new THREE.AmbientLight(0x3a496b, 0.25);
scene.add(ambientLight);

// =========================================================
// CELESTIAL NEUTRON STAR (PULSAR) — High in the SW sky!
// Casts bright, crisp electric blue-white light across the 20km continent,
// contrasting against the warm amber Arbiter on the northern horizon.
// =========================================================
const pulsarDir = new THREE.Vector3(-0.46, 0.68, 0.56).normalize();
const pulsarLight = new THREE.DirectionalLight(0xbce4ff, 1.72);
pulsarLight.position.copy(pulsarDir).multiplyScalar(5000);
scene.add(pulsarLight);

const pulsarGroup = new THREE.Group();
pulsarGroup.position.copy(pulsarDir).multiplyScalar(17500);
pulsarGroup.rotation.set(0.52, 0.28, -0.58); // Tilted pulsar spin axis

// Procedural radial corona + astronomical 4-point diffraction star-flare texture
function createPulsarCoronaTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const half = size / 2;

  // Intense multi-stop electric blue-white radial halo
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.11, 'rgba(235, 250, 255, 0.98)');
  grad.addColorStop(0.24, 'rgba(130, 220, 255, 0.70)');
  grad.addColorStop(0.45, 'rgba(60, 155, 255, 0.24)');
  grad.addColorStop(0.72, 'rgba(55, 80, 210, 0.06)');
  grad.addColorStop(1.0, 'rgba(20, 35, 110, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Crisp 4-point astronomical diffraction spikes
  ctx.save();
  ctx.translate(half, half);
  for (let i = 0; i < 2; i++) {
    ctx.rotate(i === 0 ? 0.12 : Math.PI / 2);
    const spike = ctx.createLinearGradient(-half, 0, half, 0);
    spike.addColorStop(0.0, 'rgba(120, 210, 255, 0.0)');
    spike.addColorStop(0.35, 'rgba(160, 230, 255, 0.22)');
    spike.addColorStop(0.5, 'rgba(255, 255, 255, 0.92)');
    spike.addColorStop(0.65, 'rgba(160, 230, 255, 0.22)');
    spike.addColorStop(1.0, 'rgba(120, 210, 255, 0.0)');
    ctx.fillStyle = spike;
    ctx.fillRect(-half, -2.2, size, 4.4);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

// Blazing pure white-cyan neutron star core
const pulsarCore = new THREE.Mesh(
  new THREE.SphereGeometry(195, 24, 16),
  new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false })
);
pulsarGroup.add(pulsarCore);

// Radiant corona & diffraction spikes (always faces camera cleanly)
const pulsarCorona = new THREE.Sprite(
  new THREE.SpriteMaterial({
    map: createPulsarCoronaTexture(),
    color: 0xd8f4ff,
    transparent: true,
    opacity: 0.96,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  })
);
pulsarCorona.scale.set(2700, 2700, 1);
pulsarGroup.add(pulsarCorona);

// Swirling TSL Accretion Disk (white-cyan inner plasma -> electric sapphire -> deep violet rim)
const uPulsarTime = uniform(0);
const pulsarUniforms = { uTime: uPulsarTime };
{
  const p = uv().mul(2.0).sub(1.0);
  const r = length(p);
  const angle = atan2(p.y, p.x);

  const spiral1 = sin(angle.mul(3.0).sub(r.mul(14.0)).add(uPulsarTime.mul(2.4))).mul(0.5).add(0.5);
  const spiral2 = sin(angle.mul(5.0).sub(r.mul(22.0)).add(uPulsarTime.mul(3.8))).mul(0.5).add(0.5);
  const streaks = mix(0.65, 1.35, spiral1.mul(0.65).add(spiral2.mul(0.35)));

  const innerFade = smoothstep(0.12, 0.24, r);
  const outerFade = pow(float(1.0).sub(smoothstep(0.22, 1.0, r)), 1.75);
  const alpha = clamp(innerFade.mul(outerFade).mul(streaks).mul(0.72), 0.0, 0.9);

  const colInner = vec3(0.95, 0.99, 1.0);
  const colMid   = vec3(0.28, 0.78, 1.0);
  const colOuter = vec3(0.32, 0.22, 0.85);
  const diskCol = mix(mix(colInner, colMid, smoothstep(0.15, 0.45, r)), colOuter, smoothstep(0.45, 0.92, r));

  const accretionMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  accretionMat.colorNode = diskCol.mul(1.15);
  accretionMat.opacityNode = alpha;

  const pulsarDisk = new THREE.Mesh(new THREE.PlaneGeometry(2500, 2500), accretionMat);
  pulsarDisk.rotation.x = Math.PI / 2;
  pulsarGroup.add(pulsarDisk);
}

// Precessing spin rig for the twin relativistic magnetic polar jets
const pulsarSpinRig = new THREE.Group();
pulsarGroup.add(pulsarSpinRig);

const pulsarJetRig = new THREE.Group();
pulsarJetRig.rotation.z = 0.22; // 12.6 deg magnetic axis misalignment -> authentic pulsar beam sweep!
pulsarSpinRig.add(pulsarJetRig);

// Volumetric TSL Relativistic Polar Jets (blazing pole core -> smooth fade into deep space)
const jetGeo = new THREE.CylinderGeometry(360, 28, 6800, 24, 1, true);
{
  const vy = uv().y;
  const edgeSoft = pow(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 1.35);
  const baseFade = smoothstep(0.0, 0.04, vy);
  const tipFade = pow(float(1.0).sub(smoothstep(0.05, 1.0, vy)), 2.1);
  const pulse = sin(vy.mul(26.0).sub(uPulsarTime.mul(7.5))).mul(0.20).add(0.80);
  const coreBeam = exp(vy.mul(-4.5));

  const jetMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  jetMat.colorNode = mix(vec3(0.35, 0.80, 1.0), vec3(0.95, 0.99, 1.0), coreBeam);
  jetMat.opacityNode = clamp(edgeSoft.mul(baseFade).mul(tipFade).mul(pulse).mul(coreBeam.mul(0.42).add(0.58)), 0.0, 0.92);

  const jetTop = new THREE.Mesh(jetGeo, jetMat);
  jetTop.position.y = 3400;
  pulsarJetRig.add(jetTop);

  const jetBot = new THREE.Mesh(jetGeo, jetMat);
  jetBot.position.y = -3400;
  jetBot.rotation.x = Math.PI;
  pulsarJetRig.add(jetBot);
}

scene.add(pulsarGroup);

// Pre-painted Equirectangular Cosmic Nebula Sky Texture (zero runtime noise cost, native WebGPU!)
{
  const w = 512;
  const h = 256;
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = w;
  skyCanvas.height = h;
  const ctx = skyCanvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const data = img.data;

  const hash3 = (x, y, z) => {
    const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
    return n - Math.floor(n);
  };
  const noise3 = (x, y, z) => {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
    const nx00 = hash3(ix, iy, iz) + (hash3(ix + 1, iy, iz) - hash3(ix, iy, iz)) * ux;
    const nx10 = hash3(ix, iy + 1, iz) + (hash3(ix + 1, iy + 1, iz) - hash3(ix, iy + 1, iz)) * ux;
    const nx01 = hash3(ix, iy, iz + 1) + (hash3(ix + 1, iy, iz + 1) - hash3(ix, iy, iz + 1)) * ux;
    const nx11 = hash3(ix, iy + 1, iz + 1) + (hash3(ix + 1, iy + 1, iz + 1) - hash3(ix, iy + 1, iz + 1)) * ux;
    return (nx00 + (nx10 - nx00) * uy) + ((nx01 + (nx11 - nx01) * uy) - (nx00 + (nx10 - nx00) * uy)) * uz;
  };
  const fbm3 = (x, y, z) => {
    let v = 0, a = 0.5;
    for (let i = 0; i < 3; i++) {
      v += a * noise3(x, y, z);
      x *= 2.05; y *= 2.05; z *= 2.05; a *= 0.5;
    }
    return v;
  };
  const ss = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  for (let py = 0; py < h; py++) {
    const phi = (py / (h - 1)) * Math.PI;
    const dy = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    const elev = Math.max(0, Math.min(1, dy));
    const elevPow = Math.pow(elev, 0.55);
    const baseR = 0.075 + (0.018 - 0.075) * elevPow;
    const baseG = 0.102 + (0.024 - 0.102) * elevPow;
    const baseB = 0.172 + (0.052 - 0.172) * elevPow;

    for (let px = 0; px < w; px++) {
      const theta = (px / w) * Math.PI * 2;
      const dx = -Math.cos(theta) * sinPhi;
      const dz = Math.sin(theta) * sinPhi;

      const bandCoord = dy * 0.72 + dx * 0.48 - dz * 0.25;
      const bandMask = Math.exp(-bandCoord * bandCoord * 7.5) * ss(-0.02, 0.25, dy);
      const n1 = fbm3(dx * 3.4 + 1.2, dy * 3.4 + 0.5, dz * 3.4 - 0.8);
      const n2 = fbm3(dx * 6.8 - 2.1 + n1 * 0.9, dy * 6.8 + 1.4 + n1 * 0.9, dz * 6.8 + 2.3 + n1 * 0.9);
      const wisp = ss(0.36, 0.80, n1 * 0.55 + n2 * 0.45);

      const tV = ss(0.32, 0.72, n1);
      const tT = ss(0.48, 0.85, n2) * 0.65;
      let nr = (0.10 + (0.24 - 0.10) * tV) * (1 - tT) + 0.07 * tT;
      let ng = (0.14 + (0.10 - 0.14) * tV) * (1 - tT) + 0.22 * tT;
      let nb = (0.30 + (0.28 - 0.30) * tV) * (1 - tT) + 0.28 * tT;

      const pDot = Math.max(0, dx * pulsarDir.x + dy * pulsarDir.y + dz * pulsarDir.z);
      const pGlow = Math.pow(pDot, 6.0) * 0.55;
      const wMul = wisp * (0.35 + bandMask * 0.95);

      const r = Math.min(1, baseR + nr * wMul + 0.10 * pGlow);
      const g = Math.min(1, baseG + ng * wMul + 0.24 * pGlow);
      const b = Math.min(1, baseB + nb * wMul + 0.42 * pGlow);

      const idx = (py * w + px) * 4;
      data[idx] = Math.round(Math.pow(r, 1 / 2.2) * 255);
      data[idx + 1] = Math.round(Math.pow(g, 1 / 2.2) * 255);
      data[idx + 2] = Math.round(Math.pow(b, 1 / 2.2) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const skyTex = new THREE.CanvasTexture(skyCanvas);
  skyTex.mapping = THREE.EquirectangularReflectionMapping;
  skyTex.colorSpace = THREE.SRGBColorSpace;
  scene.background = skyTex;
}

// Rich multi-tinted starfield (follows camera cleanly behind terrain)
let starFieldMesh;
{
  const starCount = 2200;
  const starPos = new Float32Array(starCount * 3);
  const starCols = new Float32Array(starCount * 3);
  const palette = [
    new THREE.Color(0xeef4ff), // crisp blue-white
    new THREE.Color(0xc2d8ff), // pale sapphire
    new THREE.Color(0xfff1d6), // warm starlight
    new THREE.Color(0xd8c8ff), // faint nebula violet
    new THREE.Color(0xa6e8ff), // cyan star
  ];
  for (let i = 0; i < starCount; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(0.03 + Math.random() * 0.97);
    const r = 21500;
    starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPos[i * 3 + 1] = r * Math.cos(phi);
    starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

    const c = palette[Math.floor(Math.random() * palette.length)];
    const brightness = 0.45 + Math.pow(Math.random(), 2.0) * 0.55;
    starCols[i * 3] = c.r * brightness;
    starCols[i * 3 + 1] = c.g * brightness;
    starCols[i * 3 + 2] = c.b * brightness;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(starCols, 3));
  const starMat = new THREE.PointsMaterial({
    size: 48,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    fog: false,
  });
  starFieldMesh = new THREE.Points(starGeo, starMat);
  starFieldMesh.frustumCulled = false;
  starFieldMesh.renderOrder = -999;
  scene.add(starFieldMesh);
}

// Atmospheric cosmic dust motes wrapped continuously around the player everywhere on Outkarst (pure TSL!)
const DUST_BOX = 220;
const uDustPlayerPos = uniform(new THREE.Vector3());
const uDustTime = uniform(0);
const dustUniforms = { uPlayerPos: uDustPlayerPos, uTime: uDustTime };
const dustCount = 650;
const dustGeo = new THREE.BufferGeometry();
const dustPositions = new Float32Array(dustCount * 3);
for (let i = 0; i < dustCount; i++) {
  dustPositions[i * 3] = Math.random() * DUST_BOX;
  dustPositions[i * 3 + 1] = Math.random() * DUST_BOX * 0.5;
  dustPositions[i * 3 + 2] = Math.random() * DUST_BOX;
}
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
const boxVec = vec3(DUST_BOX, DUST_BOX * 0.5, DUST_BOX);
const driftVec = vec3(uDustTime.mul(0.9), sin(uDustTime.mul(0.35).add(positionLocal.x.mul(0.1))).mul(1.6), uDustTime.mul(0.45));
const dustRel = mod(positionLocal.add(driftVec).sub(uDustPlayerPos).add(boxVec.mul(0.5)), boxVec).sub(boxVec.mul(0.5));
const dustDist = length(dustRel);
const dustMat = new THREE.PointsNodeMaterial({
  transparent: true,
  depthWrite: false,
  size: 2.2,
});
dustMat.positionNode = uDustPlayerPos.add(dustRel);
dustMat.colorNode = vec3(0.76, 0.86, 0.98);
dustMat.opacityNode = smoothstep(105.0, 28.0, dustDist).mul(smoothstep(2.0, 10.0, dustDist)).mul(0.32);
const dustPoints = new THREE.Points(dustGeo, dustMat);
dustPoints.frustumCulled = false;
scene.add(dustPoints);

// =========================================================
// GAME ENTITIES (initialized asynchronously with loading bar)
// =========================================================
let world = null;
let watcher = null;
let laserTowers = null;
let player = null;
let minimap = null;
const audio = new DreadAudio();

// =========================================================
// UI ELEMENTS & STATE MACHINE
// =========================================================
const hud = document.getElementById('hud');
const overlayLoading = document.getElementById('overlay-loading');
const loadingBarFill = document.getElementById('loading-bar-fill');
const loadingStatus = document.getElementById('loading-status');
const overlayTitle = document.getElementById('overlay-title');
const overlayPause = document.getElementById('overlay-pause');
const overlayCaught = document.getElementById('overlay-caught');
const overlayVictory = document.getElementById('overlay-victory');

const distanceValue = document.getElementById('distance-value');
const watcherStateEl = document.getElementById('watcher-state');
const exposureContainer = document.getElementById('exposure-container');
const exposureLabel = document.getElementById('exposure-label');
const exposureBarFill = document.getElementById('exposure-bar-fill');
const eyeOutline = document.getElementById('eye-outline');
const eyePupil = document.getElementById('eye-pupil');
const staminaFill = document.getElementById('stamina-fill');
const vignette = document.getElementById('vignette');
const beamFlash = document.getElementById('beam-flash');
const caughtStats = document.getElementById('caught-stats');
const victoryStats = document.getElementById('victory-stats');
const saveToast = document.getElementById('save-toast');
const interactPrompt = document.getElementById('interact-prompt');
const boostBadge = document.getElementById('boost-badge');
const crosshairEl = document.getElementById('crosshair');

const btnContinueTitle = document.getElementById('btn-continue-title');
const btnStart = document.getElementById('btn-start');
const btnSavePause = document.getElementById('btn-save-pause');
const btnLoadPause = document.getElementById('btn-load-pause');
const btnLoadCaught = document.getElementById('btn-load-caught');

// Game state: 'TITLE' | 'PLAYING' | 'PAUSED' | 'CAUGHT' | 'VICTORY'
let gameState = 'TITLE';
let runTime = 0;
let lastAutoSavePos = new THREE.Vector3(0, 0, 9999);
let saveToastTimer = null;

const SAVE_KEY = 'outkarst_save_v4';

// Optional debug spawn via URL params:
//   ?x=-249.9&y=616.4&z=9703.3&yaw=355&pitch=-16
//   ?pos=-249.9,616.4,9703.3  (or ?pos=-249.9,9703.3 to auto-place on surface)
//   &autostart=1 to skip the title screen immediately
function parseDebugSpawnParams() {
  const qs = new URLSearchParams(window.location.search);
  let x = parseFloat(qs.get('x'));
  let y = parseFloat(qs.get('y'));
  let z = parseFloat(qs.get('z'));
  const posParam = qs.get('pos');
  if (posParam) {
    const parts = posParam.split(',').map((s) => parseFloat(s.trim()));
    if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      x = parts[0];
      z = parts[1];
    } else if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      x = parts[0];
      y = parts[1];
      z = parts[2];
    }
  }
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const yawDeg = parseFloat(qs.get('yaw'));
  const pitchDeg = parseFloat(qs.get('pitch'));
  const autostart = qs.get('autostart') === '1' || qs.get('autostart') === 'true';
  const showBox = qs.get('box') === '1' || qs.get('box') === 'true';
  return {
    x,
    y: Number.isFinite(y) ? y : null,
    z,
    yaw: Number.isFinite(yawDeg) ? (yawDeg * Math.PI) / 180 : null,
    pitch: Number.isFinite(pitchDeg) ? (pitchDeg * Math.PI) / 180 : null,
    autostart,
    showBox,
  };
}
const DEBUG_SPAWN = parseDebugSpawnParams();

function showSaveToast(message) {
  saveToast.textContent = message;
  saveToast.classList.remove('hidden');
  if (saveToastTimer) clearTimeout(saveToastTimer);
  saveToastTimer = setTimeout(() => {
    saveToast.classList.add('hidden');
  }, 2200);
}

function readSaveData() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.player || !parsed.watcher) return null;
    return parsed;
  } catch {
    return null;
  }
}

function refreshSaveButtons() {
  const save = readSaveData();
  if (save) {
    const distStr = formatDistance(save.distanceLeft ?? 0);
    btnContinueTitle.textContent = `CONTINUE (${distStr})`;
    btnContinueTitle.classList.remove('hidden');
    btnStart.classList.remove('primary-btn');
    btnStart.classList.add('secondary-btn');
    btnStart.textContent = 'NEW EXPEDITION';

    btnLoadPause.textContent = `LOAD SAVE (${distStr})`;
    btnLoadPause.classList.remove('hidden');

    btnLoadCaught.textContent = `LOAD LAST SAVE (${distStr})`;
    btnLoadCaught.classList.remove('hidden');
  } else {
    btnContinueTitle.classList.add('hidden');
    btnStart.classList.add('primary-btn');
    btnStart.classList.remove('secondary-btn');
    btnStart.textContent = 'ENTER OUTKARST';

    btnLoadPause.classList.add('hidden');
    btnLoadCaught.classList.add('hidden');
  }
}

function saveProgress(label = 'PROGRESS SAVED') {
  const distLeft = Math.max(
    0,
    Math.hypot(player.position.x - SANCTUM_POS.x, player.position.z - SANCTUM_POS.z)
  );
  const payload = {
    version: 2,
    savedAt: Date.now(),
    runTime,
    distanceLeft: distLeft,
    player: player.getSaveState(),
    watcher: watcher.getSaveState(),
    disabledTowers: laserTowers.getSaveState(),
  };
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(payload));
    lastAutoSavePos.copy(player.position);
    refreshSaveButtons();
    showSaveToast(`${label} — ${formatDistance(distLeft)}`);
  } catch {
    showSaveToast('SAVE FAILED');
  }
}

function loadProgressAndPlay() {
  const save = readSaveData();
  if (!save) return;
  audio.init();
  player.loadSaveState(save.player);
  watcher.loadSaveState(save.watcher);
  laserTowers.loadSaveState(save.disabledTowers || []);
  runTime = save.runTime ?? 0;
  lastAutoSavePos.copy(player.position);
  beamFlash.style.opacity = '0';
  gameState = 'PLAYING';
  showOnlyOverlay(null);
  canvas.requestPointerLock?.();
  showSaveToast(`LOADED — ${formatDistance(save.distanceLeft ?? 0)}`);
}

function showOnlyOverlay(target) {
  overlayLoading.classList.toggle('hidden', target !== overlayLoading);
  overlayTitle.classList.toggle('hidden', target !== overlayTitle);
  overlayPause.classList.toggle('hidden', target !== overlayPause);
  overlayCaught.classList.toggle('hidden', target !== overlayCaught);
  overlayVictory.classList.toggle('hidden', target !== overlayVictory);
  hud.classList.toggle('hidden', target !== null);
}

function startOrResumeGame(isFreshReset = false) {
  audio.init();
  if (isFreshReset) {
    player.reset();
    watcher.reset();
    laserTowers.reset();
    runTime = 0;
    lastAutoSavePos.copy(player.position);
    beamFlash.style.opacity = '0';
  }
  gameState = 'PLAYING';
  showOnlyOverlay(null);
  canvas.requestPointerLock?.();
}

function triggerCaught(reason = 'CONSUMED BY ITS GAZE') {
  if (gameState !== 'PLAYING') return;
  gameState = 'CAUGHT';
  audio.playCaught();
  document.exitPointerLock?.();
  const caughtHeading = overlayCaught.querySelector('h1');
  if (caughtHeading) caughtHeading.textContent = reason;
  const distLeft = Math.max(
    0,
    Math.hypot(player.position.x - SANCTUM_POS.x, player.position.z - SANCTUM_POS.z)
  );
  caughtStats.textContent = `You made it within ${formatDistance(distLeft)} of the Sanctum (${runTime.toFixed(1)}s).`;
  refreshSaveButtons();
  beamFlash.style.opacity = '0.85';
  setTimeout(() => {
    beamFlash.style.opacity = '0';
  }, 450);
  showOnlyOverlay(overlayCaught);
}

function triggerVictory() {
  if (gameState !== 'PLAYING') return;
  gameState = 'VICTORY';
  audio.playVictory();
  document.exitPointerLock?.();
  victoryStats.textContent = `You crossed Outkarst in ${runTime.toFixed(1)}s and reached the shelter of the Sanctum.`;
  showOnlyOverlay(overlayVictory);
}

// Fullscreen helper
const btnFullscreenTitle = document.getElementById('btn-fullscreen-title');
const btnFullscreenPause = document.getElementById('btn-fullscreen-pause');

function updateFullscreenButtons() {
  const isFs = !!document.fullscreenElement;
  const label = isFs ? 'EXIT FULLSCREEN (F)' : 'FULLSCREEN (F)';
  if (btnFullscreenTitle) btnFullscreenTitle.textContent = label;
  if (btnFullscreenPause) btnFullscreenPause.textContent = label;
}

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch {
    // Ignore browser rejection if not triggered by gesture
  }
}

// UI Button Bindings
btnContinueTitle.addEventListener('click', () => {
  loadProgressAndPlay();
});
btnStart.addEventListener('click', () => {
  startOrResumeGame(true);
});
btnFullscreenTitle.addEventListener('click', () => {
  toggleFullscreen();
});
document.getElementById('btn-resume').addEventListener('click', () => {
  startOrResumeGame(false);
});
btnSavePause.addEventListener('click', () => {
  saveProgress('PROGRESS SAVED');
});
btnLoadPause.addEventListener('click', () => {
  loadProgressAndPlay();
});
btnFullscreenPause.addEventListener('click', () => {
  toggleFullscreen();
});
document.getElementById('btn-restart-pause').addEventListener('click', () => {
  startOrResumeGame(true);
});
btnLoadCaught.addEventListener('click', () => {
  loadProgressAndPlay();
});
document.getElementById('btn-retry').addEventListener('click', () => {
  startOrResumeGame(true);
});
document.getElementById('btn-play-again').addEventListener('click', () => {
  startOrResumeGame(true);
});

// Initialize save/continue buttons on load
refreshSaveButtons();

// Pointer lock exit -> pause cleanly
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === null && gameState === 'PLAYING') {
    gameState = 'PAUSED';
    refreshSaveButtons();
    showOnlyOverlay(overlayPause);
  }
});

// Fullscreen change -> update labels & renderer size
document.addEventListener('fullscreenchange', () => {
  updateFullscreenButtons();
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function tryDisableTower() {
  if (gameState !== 'PLAYING') return false;
  return laserTowers.disableNearbyTower({
    onTowerDisabled: () => {
      audio.playTowerDisabled();
      showSaveToast('LASER TOWER DISABLED');
    },
  });
}

// Left-click while pointer-locked disables a nearby Laser Tower core, or fires the Grappling Hook!
window.addEventListener('mousedown', (e) => {
  if (e.button === 0 && document.pointerLockElement !== null && gameState === 'PLAYING') {
    if (!tryDisableTower()) {
      if (player.fireGrapple()) {
        audio.playGrappleFire();
      }
    }
  }
});

window.addEventListener('mouseup', (e) => {
  if (e.button === 0 && player && player.isGrappling) {
    if (player.releaseGrapple(true)) {
      audio.playGrappleRelease();
    }
  }
});

function captureDebugScreenshot() {
  // Render fresh frame immediately so WebGL drawing buffer is populated
  renderer.render(scene, camera);

  const src = renderer.domElement;
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(src, 0, 0);

  const px = player.position.x;
  const py = player.position.y;
  const pz = player.position.z;
  const yawDeg = Math.round(((player.yaw * 180) / Math.PI) % 360);
  const pitchDeg = Math.round((player.pitch * 180) / Math.PI);
  const distSanctum = Math.hypot(px - SANCTUM_POS.x, pz - SANCTUM_POS.z);
  const wState = !watcher.inReach ? 'BEYOND REACH' : watcher.state;

  const line1 = `POS  X: ${px.toFixed(1)}   Y: ${py.toFixed(1)}   Z: ${pz.toFixed(1)}`;
  const line2 = `LOOK YAW: ${yawDeg}°  PITCH: ${pitchDeg}°   |   SANCTUM: ${formatDistance(distSanctum)}`;
  const line3 = `WATCHER: ${wState}  |  EXPOSED: ${watcher.isExposed ? 'YES' : 'NO'}  |  LIGHT: ${player.flashlightOn ? 'ON' : 'OFF'}`;

  // Stamp readable debug telemetry bar in top-left corner
  const pad = Math.round(out.height * 0.018);
  const fontSize = Math.max(13, Math.round(out.height * 0.018));
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  const boxW = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width, ctx.measureText(line3).width) + pad * 2.2;
  const lineH = fontSize * 1.45;
  const boxH = lineH * 3 + pad * 1.4;

  ctx.fillStyle = 'rgba(5, 8, 15, 0.82)';
  ctx.fillRect(pad, pad, boxW, boxH);
  ctx.strokeStyle = 'rgba(142, 228, 255, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(pad, pad, boxW, boxH);

  ctx.fillStyle = '#8ee4ff';
  ctx.fillText(line1, pad * 2, pad + lineH * 0.95);
  ctx.fillStyle = '#e8e2d8';
  ctx.fillText(line2, pad * 2, pad + lineH * 1.95);
  ctx.fillStyle = '#ffad66';
  ctx.fillText(line3, pad * 2, pad + lineH * 2.95);

  const link = document.createElement('a');
  link.download = `outkarst_x${Math.round(px)}_y${Math.round(py)}_z${Math.round(pz)}.png`;
  link.href = out.toDataURL('image/png');
  link.click();

  showSaveToast(`SCREENSHOT SAVED (X:${Math.round(px)} Y:${Math.round(py)} Z:${Math.round(pz)})`);
}

// Hotkeys: F (fullscreen), K (quick save), M (toggle minimap), G (disable tower), P (debug screenshot)
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyP' && !e.repeat) {
    captureDebugScreenshot();
  }
  if (e.code === 'KeyG' && !e.repeat) {
    tryDisableTower();
  }
  if (e.code === 'KeyF' && !e.repeat) {
    toggleFullscreen();
  }
  if (e.code === 'KeyK' && !e.repeat && (gameState === 'PLAYING' || gameState === 'PAUSED')) {
    saveProgress('PROGRESS SAVED');
  }
  if (e.code === 'KeyM' && !e.repeat && gameState === 'PLAYING') {
    minimap.toggle();
  }
});

// Resize handler
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// =========================================================
// HUD UPDATE
// =========================================================
function formatDistance(meters) {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)} km`;
  }
  return `${Math.round(meters)}m`;
}

function updateHUD() {
  const distToSanctum = Math.max(
    0,
    Math.hypot(player.position.x - SANCTUM_POS.x, player.position.z - SANCTUM_POS.z)
  );
  distanceValue.textContent = formatDistance(distToSanctum);

  // Watcher state badge
  watcherStateEl.className = '';
  if (!watcher.inReach) {
    watcherStateEl.textContent = 'BEYOND ITS REACH';
    watcherStateEl.classList.add('state-patrol');
  } else if (watcher.state === 'LOCKED') {
    watcherStateEl.textContent = 'SEEN';
    watcherStateEl.classList.add('state-locked');
  } else if (watcher.state === 'TURNING') {
    watcherStateEl.textContent = 'IT TURNS TOWARD YOU';
    watcherStateEl.classList.add('state-turning');
  } else if (watcher.state === 'SEARCHING') {
    watcherStateEl.textContent = 'SEARCHING';
    watcherStateEl.classList.add('state-searching');
  } else {
    watcherStateEl.textContent = 'SCANNING';
    watcherStateEl.classList.add('state-patrol');
  }

  // Exposure eye slit indicator
  const exp = watcher.exposure;
  exposureBarFill.style.width = `${Math.round(exp * 100)}%`;

  // Morph SVG eye slit from closed (sheltered) to wide open (exposed/danger)
  const openAmt = watcher.isExposed ? 0.35 + exp * 0.65 : exp * 0.35;
  const topY = 16 - openAmt * 13;
  const botY = 16 + openAmt * 13;
  eyeOutline.setAttribute('d', `M 4 16 Q 40 ${topY.toFixed(1)} 76 16 Q 40 ${botY.toFixed(1)} 4 16 Z`);
  eyePupil.setAttribute('r', (1.5 + openAmt * 4.5).toFixed(1));

  exposureContainer.classList.remove('exposed', 'danger');
  if (watcher.state === 'LOCKED') {
    exposureContainer.classList.add('danger');
    exposureLabel.textContent = 'IN ITS GAZE';
  } else if (watcher.isExposed) {
    if (exp > 0.6 || watcher.state === 'TURNING') {
      exposureContainer.classList.add('danger');
      exposureLabel.textContent = watcher.state === 'TURNING' ? 'SENSED — HIDE!' : 'EXPOSED — IT SENSES YOU';
    } else {
      exposureContainer.classList.add('exposed');
      const lightTag = player.flashlightOn ? ' · LIGHT ON' : '';
      exposureLabel.textContent = (player.isCrouching ? 'EXPOSED (CROUCHED)' : 'EXPOSED') + lightTag;
    }
  } else {
    const lightTag = player.flashlightOn ? ' · FLASHLIGHT' : '';
    exposureLabel.textContent = (player.isCrouching ? 'SHELTERED (CROUCHED)' : 'SHELTERED') + lightTag;
  }

  // Stamina bar & Grapple crosshair indicator
  staminaFill.style.width = `${Math.round(player.stamina * 100)}%`;
  staminaFill.style.opacity = player.staminaExhausted ? '0.35' : '0.85';
  if (crosshairEl) {
    crosshairEl.classList.toggle('in-range', player.grappleInRange && !player.isGrappling);
    crosshairEl.classList.toggle('grappling', player.isGrappling);
  }

  // Tower disable interaction prompt & Speed Surge countdown
  interactPrompt.classList.toggle('hidden', !laserTowers.nearbyDisableTower);
  if (player.speedBoostTimer > 0) {
    boostBadge.textContent = `SPEED SURGE · ${player.speedBoostTimer.toFixed(1)}s`;
    boostBadge.classList.remove('hidden');
  } else {
    boostBadge.classList.add('hidden');
  }

  // Vignette dread glow & lock-on flash (also pulses red when a Laser Tower is charging on you!)
  const dangerGlow = Math.max(
    watcher.exposure * 0.55,
    watcher.state === 'TURNING' ? 0.45 : 0,
    watcher.lockProgress,
    laserTowers.activeChargeLevel * 0.85
  );
  if (dangerGlow > 0.05) {
    const rAlpha = Math.min(0.75, dangerGlow * 0.55);
    vignette.style.boxShadow = `inset 0 0 ${Math.round(80 + dangerGlow * 140)}px rgba(200, 35, 10, ${rAlpha.toFixed(2)})`;
  } else {
    vignette.style.boxShadow = 'none';
  }

  beamFlash.style.opacity = watcher.lockProgress > 0.05 ? (watcher.lockProgress * 0.72).toFixed(2) : '0';
}

// =========================================================
// MAIN LOOP
// =========================================================
const clock = new THREE.Clock();
let elapsed = 0;
let minimapAccum = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  // Animate atmospheric dust motes & the blazing Neutron Star Pulsar
  dustUniforms.uTime.value = elapsed;
  dustUniforms.uPlayerPos.value.copy(camera.position);
  pulsarUniforms.uTime.value = elapsed;
  pulsarSpinRig.rotation.y = elapsed * 1.15;
  const pulsarPulse = 0.5 + 0.5 * Math.sin(elapsed * 2.3);
  pulsarLight.intensity = 1.64 + pulsarPulse * 0.22;
  const coronaScale = 2620 + pulsarPulse * 240;
  pulsarCorona.scale.set(coronaScale, coronaScale, 1);

  world.update(dt, elapsed, player.position);

  if (gameState === 'PLAYING') {
    runTime += dt;
    player.update(dt, {
      onFootstep: (vol) => audio.playFootstep(vol),
      onGrappleRelease: () => audio.playGrappleRelease(),
    });
    watcher.update(dt, elapsed, player, {
      onAlert: () => audio.playWatcherAlert(),
      onCaught: () => triggerCaught('CONSUMED BY THE ARBITER'),
    });
    laserTowers.update(dt, elapsed, player, {
      onLaserChargeStart: () => audio.playLaserCharge(),
      onLaserFire: () => audio.playLaserFire(),
      onLaserHitPlayer: () => triggerCaught('STRUCK BY SENTINEL LASER'),
    });

    // Check Speed Surge buff pickups (> 10 km from the Arbiter)
    for (let i = 0; i < world.speedBuffs.length; i++) {
      const b = world.speedBuffs[i];
      if (b.cooldown > 0) continue;
      if (
        Math.hypot(player.position.x - b.x, player.position.z - b.z) < 4.8 &&
        Math.abs(player.position.y - b.baseY) < 4.5
      ) {
        b.cooldown = 45;
        player.activateSpeedBoost(14);
        audio.playSpeedBoost();
        showSaveToast('SPEED SURGE ACTIVATED (14s)');
      }
    }
    audio.update(dt, watcher, true);
    updateHUD();

    // Throttle 2D minimap redraws to ~20fps (imperceptible visually, big CPU savings!)
    minimapAccum += dt;
    if (minimapAccum >= 0.05) {
      minimapAccum = 0;
      minimap.render(player, watcher);
    }

    // Auto-save checkpoint when safely sheltered & at least 220m past the previous save
    if (
      !watcher.isExposed &&
      watcher.state === 'PATROL' &&
      player.position.distanceTo(lastAutoSavePos) >= 220
    ) {
      saveProgress('CHECKPOINT SAVED');
    }

    // Check victory condition: entering the sheltered Sanctum beneath the Spire!
    const distSanctum = Math.hypot(
      player.position.x - SANCTUM_POS.x,
      player.position.z - SANCTUM_POS.z
    );
    if (distSanctum < SANCTUM_WIN_RADIUS) {
      triggerVictory();
    }
  } else {
    // Keep the Watcher eerily scanning in the background on Title / Pause / End screens!
    watcher.update(dt * 0.5, elapsed, player, {});
    audio.update(dt, watcher, false);

    // Subtle slow cinematic camera pan on the Title screen looking across the 20km continent toward the Arbiter
    if (gameState === 'TITLE') {
      camera.position.set(
        player.position.x + Math.sin(elapsed * 0.08) * 18,
        player.position.y + 8.5,
        player.position.z + 8
      );
      camera.lookAt(0, 1150, -9500);
    }
  }

  // Keep starfield and celestial pulsar centered on camera so camera.far NEVER clips a dark hole!
  starFieldMesh.position.copy(camera.position);
  pulsarGroup.position.copy(camera.position).addScaledVector(pulsarDir, 17500);

  renderer.render(scene, camera);
}

// =========================================================
// STAGED ASYNC BOOT WITH LOADING BAR
// =========================================================
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

function setLoadingProgress(pct, label) {
  loadingBarFill.style.width = `${pct}%`;
  loadingStatus.textContent = label;
}

async function bootGame() {
  if (!navigator.gpu) {
    setLoadingProgress(0, 'WEBGPU REQUIRED — PLEASE USE CHROME, EDGE, OR SAFARI 18+');
    return;
  }

  setLoadingProgress(12, 'INITIALIZING WEBGPU COMPUTE ENGINE...');
  await renderer.init();

  setLoadingProgress(28, 'COMPILING 4-RING GPU CLIPMAP PIPELINES...');
  await nextFrame();
  world = buildVolumetricWorld(scene, renderer);

  setLoadingProgress(52, 'DISPATCHING 17.6 KM 3D TERRAIN ON GPU...');
  await nextFrame();
  const bootX = DEBUG_SPAWN ? DEBUG_SPAWN.x : SPAWN_POS.x;
  const bootZ = DEBUG_SPAWN ? DEBUG_SPAWN.z : SPAWN_POS.z;
  world.ensureChunksAround(bootX, bootZ);

  setLoadingProgress(70, 'AWAKENING THE ARBITER PRISM...');
  await nextFrame();
  watcher = new Watcher(scene, world);

  setLoadingProgress(82, 'ARMING SENTINEL LASER TOWERS...');
  await nextFrame();
  laserTowers = new LaserTowerManager(scene, world);
  player = new Player(camera, world, scene, DEBUG_SPAWN);

  setLoadingProgress(92, 'BAKING 20 KM SHADOW TOPOGRAPHY...');
  await nextFrame();
  minimap = new ShadowMinimap(
    document.getElementById('minimap-canvas'),
    world.mapFeatures,
    laserTowers.towers
  );

  setLoadingProgress(100, 'READY (WEBGPU)');
  await nextFrame();

  refreshSaveButtons();
  if (DEBUG_SPAWN) {
    lastAutoSavePos.copy(player.position);

    if (DEBUG_SPAWN.showBox) {
      // Optional 1m calibration cube (&box=1) raycasted onto collision floor for scale & alignment checks
      const lookYaw = player.yaw;
      const bx = player.position.x - Math.sin(lookYaw) * 4.5;
      const bz = player.position.z - Math.cos(lookYaw) * 4.5;
      const rc = new THREE.Raycaster(
        new THREE.Vector3(bx, player.position.y + 8, bz),
        new THREE.Vector3(0, -1, 0),
        0.05,
        40
      );
      const hits = rc.intersectObjects(world.getCollisionMeshesNear(bx, bz), false);
      const floorY = hits.length > 0 ? hits[0].point.y : player.position.y;
      const boxMesh = new THREE.Mesh(
        new THREE.BoxGeometry(1.0, 1.0, 1.0),
        new THREE.MeshStandardMaterial({ color: 0xff3bd4, emissive: 0x881066, roughness: 0.35 })
      );
      boxMesh.position.set(bx, floorY + 0.5, bz);
      scene.add(boxMesh);
    }

    if (DEBUG_SPAWN.autostart) {
      gameState = 'PLAYING';
      showOnlyOverlay(null);
    } else {
      showOnlyOverlay(overlayTitle);
    }
    showSaveToast(`DEBUG SPAWN (${Math.round(player.position.x)}, ${Math.round(player.position.y)}, ${Math.round(player.position.z)})`);
  } else {
    showOnlyOverlay(overlayTitle);
  }
  clock.start();
  animate();
}

bootGame();
