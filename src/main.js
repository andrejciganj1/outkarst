import * as THREE from 'three/webgpu';
import { buildVolumetricWorld, SANCTUM_POS, SANCTUM_WIN_RADIUS, SPAWN_POS } from './volumetricWorld.js';
import { Watcher } from './watcher.js';
import { Player } from './player.js';
import { DreadAudio } from './audio.js';
import { ShadowMinimap } from './minimap.js';
import { ManaField, MANA_FOR_CLIMBING, MANA_FOR_FULL, MANA_FOR_HOOK, MANA_SITES, pointerPlace } from './mana.js';
import { BoltTowerManager } from './boltTowers.js';
import { LaserTowerManager } from './towers.js';
import { createSky } from './sky.js';
import { AbilityCard } from './abilityCard.js';
import { softGround } from './terrainMath.js';
import { uCoarse } from './terrainMaterial.js';
import { firstStep, frameCost, ResolutionControl, resolutionSteps, savings } from './quality.js';
import { saveToFolder } from './saveToFolder.js';
import { createSoftGlow } from './softGlow.js';

// =========================================================
// WEBGPU RENDERER & SCENE SETUP
// =========================================================
const canvas = document.getElementById('game-canvas');
const renderer = new THREE.WebGPURenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
const RATIOS = resolutionSteps(window.devicePixelRatio, window.screen.width * window.screen.height);
renderer.setPixelRatio(RATIOS.steps[RATIOS.start]);
const resolution = new ResolutionControl(RATIOS.steps, (ratio) => {
  renderer.setPixelRatio(ratio);
  sky.setPixelRatio(ratio);
  const { spare, coarse } = savings(ratio, RATIOS.steps[RATIOS.start]);
  uCoarse.value = coarse;
  if (softGlow && spare !== spared) softGlow.show(!spare);
  watcher.shadowPause = spare ? 4 : 1;
  spared = spare;
}, RATIOS.start);
let spared = false;
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.4;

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

const sky = createSky(scene);

// ?glow=0 turns the soft glow off, to compare looks and frame times
const softGlow = new URLSearchParams(window.location.search).get('glow') === '0' ? null : createSoftGlow(renderer, scene, camera);
// ?sharpness=0.5 keeps the picture at that share of the normal resolution, as weak GPUs get it (quality.js)
const FIXED_SHARPNESS = Number(new URLSearchParams(window.location.search).get('sharpness')) || 0;
const draw = () => (softGlow ? softGlow.render() : renderer.render(scene, camera));

// =========================================================
// GAME ENTITIES (initialized asynchronously with loading bar)
// =========================================================
let world = null;
let watcher = null;
let laserTowers = null;
let boltTowers = null;
let player = null;
let mana = null;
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
const stanceHint = document.getElementById('stance-hint');
const staminaMax = document.getElementById('stamina-max');
const manaPointer = document.getElementById('mana-pointer');
const manaArrow = document.getElementById('mana-arrow');
const manaDistance = document.getElementById('mana-distance');
const vignette = document.getElementById('vignette');
const hurtOverlay = document.getElementById('hurt');
const beamFlash = document.getElementById('beam-flash');
const caughtStats = document.getElementById('caught-stats');
const victoryStats = document.getElementById('victory-stats');
const saveToast = document.getElementById('save-toast');
const interactPrompt = document.getElementById('interact-prompt');
const climbPrompt = document.getElementById('climb-prompt');
const boostBadge = document.getElementById('boost-badge');
const crosshairEl = document.getElementById('crosshair');

const btnContinueTitle = document.getElementById('btn-continue-title');
const btnStart = document.getElementById('btn-start');
const btnSavePause = document.getElementById('btn-save-pause');
const btnLoadPause = document.getElementById('btn-load-pause');
const btnLoadCaught = document.getElementById('btn-load-caught');

// Game state: 'TITLE' | 'PLAYING' | 'CARD' (reading an explanation) | 'PAUSED' | 'CAUGHT' | 'VICTORY'
let gameState = 'TITLE';
let runTime = 0;
let lastAutoSavePos = new THREE.Vector3(0, 0, 9999);
let saveToastTimer = null;
const hurt = { strength: 0, age: 0 }; // The last hard landing
// How much of it is left, 1..0
const hurtLeft = () => Math.max(0, 1 - hurt.age / (0.5 + 3.5 * hurt.strength));
function clearHurt() {
  hurt.strength = 0;
  hurtOverlay.style.opacity = '0';
}

const SAVE_KEY = 'outkarst_save_v6';

// Optional debug spawn via URL params:
//   ?x=120&z=3870&yaw=0&pitch=-8
//   ?pos=x,y,z  (without y: placed on the surface)
//   &mana=5 to start with some mana (climbing needs 2, the hook 5)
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
  const manaCount = parseInt(qs.get('mana'), 10) || 0;
  const showBox = qs.get('box') === '1' || qs.get('box') === 'true';
  return {
    x,
    y: Number.isFinite(y) ? y : null,
    z,
    yaw: Number.isFinite(yawDeg) ? (yawDeg * Math.PI) / 180 : null,
    pitch: Number.isFinite(pitchDeg) ? (pitchDeg * Math.PI) / 180 : null,
    autostart,
    manaCount,
    showBox,
  };
}
const DEBUG_SPAWN = parseDebugSpawnParams();
const abilityCard = new AbilityCard(document.getElementById('ability-card'), () => (DEBUG_SPAWN ? null : window.localStorage));

// Chrome rejects the request for about a second after Esc; clicking the canvas asks again (see mousedown)
function lockPointer() {
  canvas.requestPointerLock?.()?.catch?.(() => {});
}

// Without climbing or the hook there are places nobody can walk out of, so until both are unlocked holding B leads back
const RETURN_HOLD = 1.2;
let returnHeld = 0;
let returnKey = false;
function updateReturn(dt) {
  if (!returnKey || player.canHook) {
    returnHeld = 0;
    return;
  }
  returnHeld += dt;
  if (returnHeld < RETURN_HOLD) return;
  returnKey = false;
  const site = mana.last;
  if (site) player.loadSaveState({ ...player.getSaveState(), x: site.x, y: site.y + 1, z: site.z });
  else player.reset();
  clearHurt();
  lastAutoSavePos.copy(player.position);
  showSaveToast(site ? 'BACK AT YOUR LAST MANA' : 'BACK AT THE START');
}

function updateControlsHint() {
  stanceHint.textContent = [
    'WASD Move', player.canClimb && 'Hold W at Wall: Climb', player.canHook && 'LMB Grapple', 'Space Jump',
    'L Flashlight', 'M Map', 'Q Save', !player.canHook && 'Stuck? Hold B',
  ].filter(Boolean).join(' · ');
}

function showSaveToast(message, duration = 2200) {
  saveToast.textContent = message;
  saveToast.classList.remove('hidden');
  if (saveToastTimer) clearTimeout(saveToastTimer);
  saveToastTimer = setTimeout(() => {
    saveToast.classList.add('hidden');
  }, duration);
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
    btnStart.textContent = 'START OVER';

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

function saveProgress(label = 'PROGRESS SAVED', quiet = false) {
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
    disabledTowers: [...laserTowers.getSaveState(), ...boltTowers.getSaveState()],
    mana: mana.getSaveState(),
  };
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(payload));
    lastAutoSavePos.copy(player.position);
    refreshSaveButtons();
    if (gameState === 'PAUSED') prepareJumps();
    if (!quiet) showSaveToast(`${label} — ${formatDistance(distLeft)}`);
  } catch {
    showSaveToast('SAVE FAILED');
  }
}

function loadProgressAndPlay() {
  const save = readSaveData();
  if (!save) return;
  audio.init();
  mana.loadSaveState(save.mana);
  player.loadSaveState(save.player);
  watcher.loadSaveState(save.watcher);
  laserTowers.loadSaveState(save.disabledTowers || []);
  boltTowers.loadSaveState(save.disabledTowers || []);
  runTime = save.runTime ?? 0;
  lastAutoSavePos.copy(player.position);
  beamFlash.style.opacity = '0';
  clearHurt();
  abilityCard.clear();
  gameState = 'PLAYING';
  showOnlyOverlay(null);
  lockPointer();
  showSaveToast(`LOADED — ${formatDistance(save.distanceLeft ?? 0)}`);
}

function showOnlyOverlay(target) {
  overlayLoading.classList.toggle('hidden', target !== overlayLoading);
  overlayTitle.classList.toggle('hidden', target !== overlayTitle);
  overlayPause.classList.toggle('hidden', target !== overlayPause);
  overlayCaught.classList.toggle('hidden', target !== overlayCaught);
  overlayVictory.classList.toggle('hidden', target !== overlayVictory);
  hud.classList.toggle('hidden', target !== null);
  if (target && target !== overlayLoading) prepareJumps();
}

// The screens that offer a restart or a load get both places ready, so that neither freezes the game
function prepareJumps() {
  const places = [SPAWN_POS];
  const save = readSaveData();
  if (save && Number.isFinite(save.player.x) && Number.isFinite(save.player.z)) places.push(save.player);
  world.prepareChunks(places);
}

function startOrResumeGame(isFreshReset = false) {
  audio.init();
  if (isFreshReset) {
    mana.reset();
    player.reset();
    watcher.reset();
    laserTowers.reset();
    boltTowers.reset();
    runTime = 0;
    lastAutoSavePos.copy(player.position);
    beamFlash.style.opacity = '0';
    clearHurt();
    abilityCard.clear();
  }
  gameState = abilityCard.pending ? 'CARD' : 'PLAYING';
  showOnlyOverlay(null);
  if (abilityCard.pending) abilityCard.show();
  lockPointer();
}

let viewAtCard = null;
const CARDS_OFF = new URLSearchParams(window.location.search).get('cards') === '0'; // For tools/verify.mjs
function openCard(name) {
  if (CARDS_OFF || gameState !== 'PLAYING') return; // Caught in this very frame
  const { x, y, z } = player.position;
  abilityCard.open(name, softGround(x, y, z));
  viewAtCard = [player.yaw, player.pitch];
  gameState = 'CARD';
}

// For what is explained only the first time
function openCardOnce(name) {
  if (!abilityCard.seen.has(name)) openCard(name);
}

function dismissCard() {
  if (!abilityCard.dismiss()) return;
  [player.yaw, player.pitch] = viewAtCard; // The mouse moved unseen while reading
  gameState = 'PLAYING';
  if (document.pointerLockElement === null) lockPointer();
}

function triggerCaught(reason = 'CONSUMED BY ITS GAZE') {
  if (gameState !== 'PLAYING') return;
  gameState = 'CAUGHT';
  clearHurt();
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
  clearHurt();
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
  const label = isFs ? 'EXIT FULLSCREEN' : 'FULLSCREEN';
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
  if (document.pointerLockElement === null && (gameState === 'PLAYING' || gameState === 'CARD')) {
    gameState = 'PAUSED';
    abilityCard.hide(); // Back after the pause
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
  const callbacks = {
    onTowerDisabled: (tower) => {
      audio.playTowerDisabled();
      showSaveToast(`${tower.name ?? 'LASER TOWER'} DISABLED`);
    },
  };
  return laserTowers.disableNearbyTower(callbacks) || boltTowers.disableNearbyTower(callbacks);
}

// Left-click while pointer-locked disables a nearby tower, or fires the Grappling Hook!
window.addEventListener('mousedown', (e) => {
  if (gameState === 'CARD' && e.button === 0) return dismissCard();
  if (gameState !== 'PLAYING') return;
  if (document.pointerLockElement === null) {
    lockPointer();
    return;
  }
  if (e.button === 0) {
    if (!tryDisableTower()) {
      const hook = player.fireGrapple();
      if (hook === 'locked') return showSaveToast(`THE HOOK NEEDS ${MANA_FOR_HOOK} MANA · YOU HAVE ${mana.count}`);
      if (hook) audio.playGrappleFire();
      if (hook && hook !== 'holds') {
        audio.playHookSlip();
        showSaveToast(hook === 'sand' ? 'SAND IS TOO SOFT FOR THE HOOK' : 'RED ROCK IS TOO SOFT FOR THE HOOK · CLIMB IT');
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

async function captureDebugScreenshot() {
  // Render fresh frame immediately so WebGL drawing buffer is populated
  draw();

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

  const image = out.toDataURL('image/png');
  const spot = `X:${Math.round(px)} Y:${Math.round(py)} Z:${Math.round(pz)}`;
  const back = new URLSearchParams({
    x: px.toFixed(1), y: py.toFixed(1), z: pz.toFixed(1), yaw: yawDeg, pitch: pitchDeg, mana: mana.count, autostart: 1,
  });
  const place = {
    x: px, y: py, z: pz, yaw: yawDeg, pitch: pitchDeg, mana: mana.count,
    arbiter: wState, exposed: watcher.isExposed, flashlight: player.flashlightOn,
    url: `?${back}`, // Opens the game at this spot
  };
  if (await saveToFolder(image, place)) return showSaveToast(`SCREENSHOT IN FOLDER (${spot})`);

  const link = document.createElement('a');
  link.download = `outkarst_x${Math.round(px)}_y${Math.round(py)}_z${Math.round(pz)}.png`;
  link.href = image;
  link.click();
  showSaveToast(`SCREENSHOT DOWNLOADED (${spot})`);
}

// Hotkeys: Q (quick save), M (toggle minimap), E (disable tower), P (debug screenshot)
window.addEventListener('keyup', (e) => { if (e.code === 'KeyB') returnKey = false; });
window.addEventListener('blur', () => { returnKey = false; });
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyP' && !e.repeat && player) {
    captureDebugScreenshot();
  }
  if (e.code === 'KeyB' && !e.repeat && gameState === 'PLAYING') {
    returnKey = true;
    if (!player.canHook) world.prepareChunks([mana.last ?? SPAWN_POS]); // Ready by the time the key was held long enough
  }
  if (e.code === 'KeyE' && !e.repeat) {
    if (gameState === 'CARD') dismissCard();
    else tryDisableTower();
  }
  if (e.code === 'KeyQ' && !e.repeat && (gameState === 'PLAYING' || gameState === 'PAUSED')) {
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
  staminaMax.style.width = `${player.maxStamina * 100}%`;
  staminaFill.style.opacity = player.staminaExhausted ? '0.35' : '0.85';
  if (crosshairEl) {
    crosshairEl.classList.toggle('in-range', player.grappleInRange && !player.isGrappling);
    crosshairEl.classList.toggle('soft', player.grappleSoft);
    crosshairEl.classList.toggle('grappling', player.isGrappling);
  }

  if (stanceHint.dataset.mana !== String(mana.count)) {
    stanceHint.dataset.mana = mana.count;
    updateControlsHint();
  }

  const target = mana.nearest;
  manaPointer.classList.toggle('hidden', !target);
  if (target) {
    camera.updateMatrixWorld();
    const place = pointerPlace(target.group.position, camera);
    manaPointer.style.transform = `translate(${(place.x * window.innerWidth).toFixed(1)}px, ${(place.y * window.innerHeight).toFixed(1)}px)`;
    manaArrow.style.display = place.outside ? '' : 'none';
    manaArrow.setAttribute('transform', `rotate(${((place.angle * 180) / Math.PI).toFixed(1)} 12 12)`);
    manaDistance.textContent = formatDistance(target.group.position.distanceTo(player.position));
  }

  // Tower disable interaction prompt & Speed Surge countdown
  const canDisable = laserTowers.nearbyDisableTower || boltTowers.nearbyDisableTower;
  const atFoot = !canDisable && [...laserTowers.towers, ...boltTowers.towers].some((t) => !t.disabled
    && Math.hypot(player.position.x - t.x, player.position.z - t.z) < 42 && Math.abs(player.position.y - t.y) < 30);
  interactPrompt.classList.toggle('hidden', !canDisable);
  climbPrompt.classList.toggle('hidden', !atFoot);
  if (player.speedBoostTimer > 0) {
    boostBadge.textContent = `SPEED SURGE · ${player.speedBoostTimer.toFixed(1)}s`;
    boostBadge.classList.remove('hidden');
  } else {
    boostBadge.classList.add('hidden');
  }

  // Vignette dread glow & lock-on flash (also pulses red when a tower is charging on you or a shard is after you!)
  const dangerGlow = Math.max(
    watcher.exposure * 0.55,
    watcher.state === 'TURNING' ? 0.45 : 0,
    watcher.lockProgress,
    laserTowers.activeChargeLevel * 0.85,
    boltTowers.activeChargeLevel * 0.85
  );
  if (dangerGlow > 0.05) {
    const rAlpha = Math.min(0.75, dangerGlow * 0.55);
    vignette.style.boxShadow = `inset 0 0 ${Math.round(80 + dangerGlow * 140)}px rgba(200, 35, 10, ${rAlpha.toFixed(2)})`;
  } else {
    vignette.style.boxShadow = 'none';
  }

  // Red at once, fading over up to 4 seconds; after high falls the pain comes back in pulses
  const left = hurtLeft();
  const pulse = 1 - 0.3 * hurt.strength * (0.5 - 0.5 * Math.cos(hurt.age * 7.5));
  hurtOverlay.style.opacity = hurt.strength > 0 ? (Math.min(1, 0.12 + 0.9 * hurt.strength) * left * pulse).toFixed(3) : '0';
  if (left === 0) hurt.strength = 0;

  beamFlash.style.opacity = watcher.lockProgress > 0.05 ? (watcher.lockProgress * 0.72).toFixed(2) : '0';
}

// =========================================================
// MAIN LOOP
// =========================================================
let lastFrameTime = 0;
let elapsed = 0;
let minimapAccum = 0;
// Frame timings, recorded only with ?debug=1 (read through window.__outkarst.frameStats)
const DEBUG_HANDLE = new URLSearchParams(window.location.search).get('debug') === '1';
const perf = { cpuMs: [], frameMs: [], lastStart: 0 };

// Subtle slow cinematic camera pan on the Title screen looking across the continent toward the Arbiter
function showTitleView() {
  camera.position.set(player.position.x + Math.sin(elapsed * 0.08) * 18, player.position.y + 8.5, player.position.z + 8);
  camera.lookAt(SANCTUM_POS.x, 1150, SANCTUM_POS.z);
}

const setSharpness = (share) => resolution.apply(share * RATIOS.steps[RATIOS.start]);

// A weak GPU starts at a lower resolution, instead of stuttering until ResolutionControl has found it
async function chooseResolution() {
  if (FIXED_SHARPNESS) return setSharpness(FIXED_SHARPNESS);
  if (DEBUG_HANDLE) return; // Tests compare pictures
  if (gameState === 'TITLE') showTitleView();
  sky.update(0, camera.position);
  const ms = await frameCost(() => {
    renderer._nodes.nodeFrame.update(); // three.js draws the scene for the glow once per displayed frame
    draw();
  }, () => renderer.backend.device.queue.onSubmittedWorkDone());
  resolution.begin(firstStep(RATIOS, ms), ms);
}

function animate(frameTime = performance.now()) {
  requestAnimationFrame(animate);
  const frameStart = DEBUG_HANDLE ? performance.now() : 0;
  // Time between displayed frames, not between runs of this function: those vary by several ms, which shakes the view near walls
  const dt = lastFrameTime ? Math.max(0, Math.min((frameTime - lastFrameTime) / 1000, 0.05)) : 0;
  if (lastFrameTime && gameState === 'PLAYING' && !FIXED_SHARPNESS) resolution.frame(frameTime - lastFrameTime);
  lastFrameTime = frameTime;
  elapsed += dt;

  world.update(dt, elapsed, player.position);

  if (gameState === 'PLAYING') {
    runTime += dt;
    hurt.age += dt;
    player.update(dt, {
      onFootstep: (vol) => audio.playFootstep(vol),
      onPick: () => audio.playPick(),
      onFall: (strength) => {
        audio.playFall(strength);
        if (strength < hurt.strength * hurtLeft()) return;
        hurt.strength = strength;
        hurt.age = 0;
        hurtOverlay.style.setProperty('--reach', strength.toFixed(2));
        hurtOverlay.style.setProperty('--dark', (strength * 0.9).toFixed(2));
      },
      onGrappleRelease: () => audio.playGrappleRelease(),
    });
    watcher.update(dt, elapsed, player, {
      onAlert: () => audio.playWatcherAlert(),
      onLock: () => audio.playLock(),
      onCaught: () => triggerCaught('CONSUMED BY THE ARBITER'),
    });
    player.tremor = watcher.menace;
    laserTowers.update(dt, elapsed, player, {
      onLaserChargeStart: () => audio.playLaserCharge(),
      onLaserFire: () => audio.playLaserFire(),
      onLaserHitPlayer: () => triggerCaught('STRUCK BY SENTINEL LASER'),
    });
    boltTowers.update(dt, elapsed, player, {
      onCharge: (kind) => audio.playBoltCharge(kind),
      onFire: (kind, distance) => audio.playBoltFire(kind, distance),
      onPass: (distance) => audio.playBoltPass(distance),
      onImpact: (distance, explodes) => audio.playBoltImpact(distance, explodes),
      onHoming: (distance) => audio.playHomingBeep(distance),
      onHit: (kind) => triggerCaught(kind === 'fork' ? 'BURNED BY A SENTINEL BEAM' : 'SHOT DOWN BY A SENTINEL TOWER'),
    });

    if (watcher.isExposed) openCardOnce('arbiter');
    if (laserTowers.activeChargeLevel > 0) openCardOnce('tower');

    if (player.wallRefused) {
      player.wallRefused = false;
      if (saveToast.classList.contains('hidden')) showSaveToast(`CLIMBING NEEDS ${MANA_FOR_CLIMBING} MANA · YOU HAVE ${mana.count}`);
    }
    updateReturn(dt);
    mana.update(dt, elapsed, (count) => {
      audio.playMana();
      if (count === 1 && !abilityCard.seen.has('mana')) return openCard('mana');
      if (count === MANA_FOR_CLIMBING) return openCard('climb');
      if (count === MANA_FOR_HOOK) return openCard('hook');
      showSaveToast(count < MANA_FOR_FULL ? `MANA ${count} / ${MANA_FOR_FULL} · STAMINA RAISED` : count === MANA_FOR_FULL ? 'FULL STAMINA' : 'STAMINA RESTORED');
    });

    // Check Speed Surge buff pickups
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
    audio.update(dt, watcher, true, player.airRush, boltTowers.sweepNearness);
    updateHUD();

    // Throttle 2D minimap redraws to ~20fps (imperceptible visually, big CPU savings!)
    minimapAccum += dt;
    if (minimapAccum >= 0.05) {
      minimapAccum = 0;
      minimap.render(player, watcher);
    }

    // Auto-save checkpoint when safely sheltered & at least 220m past the previous save
    // (never from a ?x=&z= debug spawn, which must not overwrite the real save)
    if (
      !DEBUG_SPAWN &&
      !watcher.isExposed &&
      watcher.state === 'PATROL' &&
      player.position.distanceTo(lastAutoSavePos) >= 220
    ) {
      saveProgress('CHECKPOINT SAVED', !saveToast.classList.contains('hidden')); // An unlock message matters more
    }

    // Check victory condition: entering the sheltered Sanctum beneath the Spire!
    const distSanctum = Math.hypot(
      player.position.x - SANCTUM_POS.x,
      player.position.z - SANCTUM_POS.z
    );
    if (distSanctum < SANCTUM_WIN_RADIUS) {
      triggerVictory();
    }
  } else if (gameState === 'CARD') {
    abilityCard.update(dt);
    audio.update(dt, watcher, false);
  } else {
    // Keep the Watcher eerily scanning in the background on Title / Pause / End screens!
    watcher.update(dt * 0.5, elapsed, player, {});
    audio.update(dt, watcher, false);

    if (gameState === 'TITLE') showTitleView();
  }

  sky.update(elapsed, camera.position);

  draw();

  if (DEBUG_HANDLE) {
    perf.cpuMs.push(performance.now() - frameStart);
    if (perf.lastStart) perf.frameMs.push(frameStart - perf.lastStart);
    perf.lastStart = frameStart;
    if (perf.cpuMs.length > 1000) perf.cpuMs.shift();
    if (perf.frameMs.length > 1000) perf.frameMs.shift();
  }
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
  if (!renderer.backend.isWebGPUBackend) {
    // navigator.gpu exists but no adapter was granted, so three.js fell back to WebGL (no compute shaders)
    setLoadingProgress(0, 'NO WEBGPU ADAPTER AVAILABLE — CHECK BROWSER GPU / HARDWARE ACCELERATION SETTINGS');
    return;
  }

  setLoadingProgress(28, 'COMPILING 5-RING GPU CLIPMAP PIPELINES...');
  await nextFrame();
  world = buildVolumetricWorld(scene, renderer);

  setLoadingProgress(52, 'DISPATCHING 17.8 KM 3D TERRAIN ON GPU...');
  await nextFrame();
  const bootX = DEBUG_SPAWN ? DEBUG_SPAWN.x : SPAWN_POS.x;
  const bootZ = DEBUG_SPAWN ? DEBUG_SPAWN.z : SPAWN_POS.z;
  world.ensureChunksAround(bootX, bootZ);

  setLoadingProgress(70, 'AWAKENING THE ARBITER PRISM...');
  await nextFrame();
  watcher = new Watcher(scene, world);

  setLoadingProgress(82, 'ARMING SENTINEL TOWERS...');
  await nextFrame();
  laserTowers = new LaserTowerManager(scene, world);
  boltTowers = new BoltTowerManager(scene, world);
  player = new Player(camera, world, scene, DEBUG_SPAWN);
  laserTowers.update(0, 0, player); // Poses and lights them for the title screen...
  laserTowers.reset(); // ...without having aimed at anyone
  boltTowers.update(0, 0, player);
  boltTowers.reset();
  mana = new ManaField(scene, player);
  if (DEBUG_SPAWN?.manaCount > 0) {
    mana.loadSaveState(MANA_SITES.slice(0, DEBUG_SPAWN.manaCount).map((site) => site.id));
    player.stamina = player.maxStamina;
  }

  setLoadingProgress(92, 'CHARTING THE SHADOWS...');
  await nextFrame();
  minimap = new ShadowMinimap(
    document.getElementById('minimap-canvas'),
    world.speedBuffs,
    [...laserTowers.towers, ...boltTowers.towers]
  );

  setLoadingProgress(97, 'TESTING THE GRAPHICS CARD...');
  await nextFrame();
  await chooseResolution();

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
  animate();

  if (DEBUG_HANDLE) {
    const { installDebugHandle } = await import('./debug.js');
    installDebugHandle({
      world, watcher, laserTowers, boltTowers, player, mana, minimap, renderer, scene, camera, perf, softGlow, setSharpness,
      get gameState() { return gameState; },
    });
  }
}

bootGame().catch((err) => {
  console.error(err);
  setLoadingProgress(0, 'FAILED TO START — SEE THE BROWSER CONSOLE');
});
