import * as THREE from 'three/webgpu';
import { DreadAudio } from '../audio.js';
import { BoltTowerManager } from '../boltTowers.js';
import { MANA_FOR_CLIMBING, MANA_FOR_FULL, MANA_FOR_HOOK, manaLightFor, maxStaminaFor } from '../mana.js';
import { Player } from '../player.js';
import { resolutionSteps, ResolutionControl } from '../quality.js';
import { saveToFolder } from '../saveToFolder.js';
import { createSky } from '../sky.js';
import { createSoftGlow } from '../softGlow.js';
import { LaserTowerManager } from '../towers.js';
import { ARENAS, buildArena } from './arena.js';

// tower-studio.html: fight one kind of tower in a small arena, again and again. Everything that decides how a fight feels
// (towers, shots, player, tools, sounds) is the game's own code; only the ground is made here (arena.js).
// ?arena=2 opens the second one; ?debug=1 puts the parts on window.__studio

const el = (id) => document.getElementById(id);
const params = new URLSearchParams(window.location.search);

// The same picture as in main.js
const canvas = el('game-canvas');
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0c1120);
scene.fog = new THREE.FogExp2(0x131a2c, 0.000044);
const camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.32, 26000);
scene.add(camera, new THREE.HemisphereLight(0x7898d4, 0x2c2424, 0.5), new THREE.AmbientLight(0x3a496b, 0.25));
const sky = createSky(scene);
const { steps, start } = resolutionSteps(window.devicePixelRatio, window.screen.width * window.screen.height);
const resolution = new ResolutionControl(steps, (ratio) => {
  renderer.setPixelRatio(ratio);
  sky.setPixelRatio(ratio);
}, start);
renderer.setPixelRatio(steps[start]);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.4;
renderer.shadowMap.enabled = true;
const glow = createSoftGlow(renderer, scene, camera);

const audio = new DreadAudio();
const NO_ARBITER = { state: 'PATROL', beamDistToPlayer: Infinity, menace: 0, exposure: 0, inReach: false, crown: { motion: 0 } };

const HIT_MODES = ['HITS: KEEP GOING', 'HITS: BACK TO THE START'];
// mana: how much of it one would have in the game, which also sets the stamina
const TOOLS = [
  { label: 'TOOLS: PICKS AND HOOK', mana: MANA_FOR_FULL },
  { label: 'TOOLS: PICKS', mana: MANA_FOR_CLIMBING },
  { label: 'TOOLS: NONE', mana: 0 },
];

const built = new Map(); // Arenas are made when first opened
let current = null; // { arena, world, group, lasers, bolts }
let index = 0;
let player = null;
let playing = false;
let hitMode = 0;
let tools = 0;
let elapsed = 0;
const fight = { time: 0, hits: 0, clean: 0, best: 0, beaten: false }; // clean: seconds since the last hit
const pain = { strength: 0, age: 0 };

function open(i) {
  index = i;
  if (current) current.group.visible = false;
  if (!built.has(i)) {
    const world = buildArena(ARENAS[i]);
    const group = new THREE.Group();
    group.add(world.mesh);
    scene.add(group);
    built.set(i, {
      arena: ARENAS[i], world, group,
      lasers: new LaserTowerManager(group, world, world.lasers), bolts: new BoltTowerManager(group, world, world.bolts),
    });
  }
  current = built.get(i);
  current.group.visible = true;
  if (player) player.world = current.world;
  else player = new Player(camera, current.world, scene, current.world.spawn);
  restart();
  document.querySelectorAll('#arenas button').forEach((button, n) => button.classList.toggle('primary-btn', n === i));
}

function toStart() {
  player.reset(current.world.spawn);
  current.lasers.reset();
  current.bolts.reset();
  // Poses and lights them behind the menu, without having aimed at anyone
  current.lasers.update(0, elapsed, player);
  current.bolts.update(0, elapsed, player);
  current.lasers.reset();
  current.bolts.reset();
}

function restart() {
  toStart();
  Object.assign(fight, { time: 0, hits: 0, clean: 0, best: 0, beaten: false });
  pain.strength = 0;
  el('hurt').style.opacity = '0';
}

let toastTimer = null;
function toast(text) {
  el('save-toast').textContent = text;
  el('save-toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el('save-toast').classList.add('hidden'), 2200);
}

function applyOptions() {
  const { label, mana } = TOOLS[tools];
  player.canClimb = mana >= MANA_FOR_CLIMBING;
  player.canHook = mana >= MANA_FOR_HOOK;
  player.maxStamina = maxStaminaFor(mana);
  player.manaLight = manaLightFor(mana);
  player.stamina = player.maxStamina;
  if (!player.canHook) player.releaseGrapple(false);
  el('option-tools').textContent = label;
  el('option-hits').textContent = HIT_MODES[hitMode];
}

function nextOption(name) {
  if (name === 'hits') hitMode = (hitMode + 1) % HIT_MODES.length;
  else tools = (tools + 1) % TOOLS.length;
  applyOptions();
  if (playing) toast(name === 'hits' ? HIT_MODES[hitMode] : TOOLS[tools].label);
}

function setPlaying(on) {
  playing = on;
  el('studio-menu').classList.toggle('hidden', on);
  el('hud').classList.toggle('hidden', !on);
}

function play() {
  audio.init();
  canvas.requestPointerLock?.()?.catch?.(() => {});
  setPlaying(true);
}

function hit(by) {
  if (fight.beaten) return;
  fight.hits++;
  fight.best = Math.max(fight.best, fight.clean);
  toast(`${by} · AFTER ${fight.clean.toFixed(1)}s`);
  fight.clean = 0;
  audio.playLock();
  el('beam-flash').style.opacity = '0.7';
  setTimeout(() => { el('beam-flash').style.opacity = '0'; }, 160);
  if (hitMode === 1) resetNextFrame = true; // Not now: the towers are in the middle of their update
}
let resetNextFrame = false;

function disable() {
  const callbacks = {
    onTowerDisabled: (tower) => {
      audio.playTowerDisabled();
      const left = [...current.lasers.towers, ...current.bolts.towers].filter((t) => !t.disabled).length;
      fight.beaten = left === 0;
      toast(fight.beaten ? `BEATEN IN ${fight.time.toFixed(1)}s · HITS ${fight.hits} · R FOR ANOTHER GO` : `${tower.name ?? 'LASER TOWER'} DISABLED`);
    },
  };
  return current.lasers.disableNearbyTower(callbacks) || current.bolts.disableNearbyTower(callbacks);
}

async function screenshot() {
  glow.render(); // The canvas can only be read right after drawing
  const image = canvas.toDataURL('image/png');
  const { arena, lasers, bolts } = current, { x, y, z } = player.position;
  const saved = await saveToFolder(image, {
    x, y, z, yaw: THREE.MathUtils.radToDeg(player.yaw), pitch: THREE.MathUtils.radToDeg(player.pitch),
    studio: arena.name, towers: [...lasers.towers, ...bolts.towers].map((t) => ({ kind: t.kind ?? 'laser', state: t.state, disabled: t.disabled })),
    ...fight, tools: TOOLS[tools].label, url: `tower-studio.html?arena=${index + 1}`,
  });
  toast(saved ? 'SCREENSHOT IN FOLDER' : 'SCREENSHOTS ONLY WORK IN A LOCAL COPY');
}

window.addEventListener('mousedown', (e) => {
  if (!playing || e.button !== 0) return;
  if (document.pointerLockElement === null) { play(); return; }
  if (disable()) return;
  const hook = player.fireGrapple();
  if (hook === 'holds') audio.playGrappleFire();
});
window.addEventListener('mouseup', (e) => {
  if (e.button === 0 && player?.releaseGrapple(true)) audio.playGrappleRelease();
});
window.addEventListener('keydown', (e) => {
  if (e.repeat || !current) return;
  const number = Number(e.code.match(/^Digit(\d)$/)?.[1]);
  if (number >= 1 && number <= ARENAS.length) {
    open(number - 1);
    if (playing) toast(ARENAS[index].name);
    else play();
  }
  if (e.code === 'KeyR' && !e.metaKey && !e.ctrlKey) restart();
  if (e.code === 'KeyH') nextOption('hits');
  if (e.code === 'KeyT') nextOption('tools');
  if (e.code === 'KeyE' && playing) disable();
  if (e.code === 'KeyP') screenshot();
});
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === null) setPlaying(false);
});
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function step(dt) {
  const { lasers, bolts, world } = current;
  if (resetNextFrame) {
    resetNextFrame = false;
    toStart();
  }
  if (!fight.beaten) {
    fight.time += dt;
    fight.clean += dt;
  }
  pain.age += dt;
  player.update(dt, {
    onFootstep: (volume) => audio.playFootstep(volume),
    onPick: () => audio.playPick(),
    onFall: (strength) => { audio.playFall(strength); pain.strength = strength; pain.age = 0; },
    onGrappleRelease: () => audio.playGrappleRelease(),
  });
  world.keepInside(player.position);
  lasers.update(dt, elapsed, player, {
    onLaserChargeStart: () => audio.playLaserCharge(),
    onLaserFire: () => audio.playLaserFire(),
    onLaserHitPlayer: () => hit('HIT BY THE LASER'),
  });
  bolts.update(dt, elapsed, player, {
    onCharge: (kind) => audio.playBoltCharge(kind),
    onFire: (kind, distance) => audio.playBoltFire(kind, distance),
    onPass: (distance) => audio.playBoltPass(distance),
    onImpact: (distance, explodes) => audio.playBoltImpact(distance, explodes),
    onHoming: (distance) => audio.playHomingBeep(distance),
    onHit: (kind) => hit(kind === 'fork' ? 'BURNED BY THE BEAM' : 'SHOT'),
  });
  audio.update(dt, NO_ARBITER, true, player.airRush, bolts.sweepNearness);
}

function updateHud() {
  const { lasers, bolts, arena } = current;
  el('score').innerHTML = `<b>${arena.name}</b> · ${arena.tip}<br>HITS <b>${fight.hits}</b> · WITHOUT A HIT <b>${fight.clean.toFixed(1)}s</b> · BEST <b>${Math.max(fight.best, fight.clean).toFixed(1)}s</b>`;
  el('stamina-fill').style.width = `${Math.round(player.stamina * 100)}%`;
  el('stamina-fill').style.opacity = player.staminaExhausted ? '0.35' : '0.85';
  el('stamina-max').style.width = `${player.maxStamina * 100}%`;
  el('crosshair').classList.toggle('in-range', player.grappleInRange && !player.isGrappling);
  el('crosshair').classList.toggle('grappling', player.isGrappling);
  el('interact-prompt').classList.toggle('hidden', !(lasers.nearbyDisableTower || bolts.nearbyDisableTower));
  // As in the game: red edges while something is after the player
  const danger = Math.max(lasers.activeChargeLevel, bolts.activeChargeLevel) * 0.85;
  el('vignette').style.boxShadow = danger > 0.05
    ? `inset 0 0 ${Math.round(80 + danger * 140)}px rgba(200, 35, 10, ${Math.min(0.75, danger * 0.55).toFixed(2)})` : 'none';
  const left = Math.max(0, 1 - pain.age / (0.5 + 3.5 * pain.strength));
  el('hurt').style.setProperty('--reach', pain.strength.toFixed(2));
  el('hurt').style.opacity = pain.strength > 0 ? (Math.min(1, 0.12 + 0.9 * pain.strength) * left).toFixed(3) : '0';
}

let last = 0;
function animate(now = performance.now()) {
  requestAnimationFrame(animate);
  const dt = last ? Math.max(0, Math.min((now - last) / 1000, 0.05)) : 0;
  if (last && playing) resolution.frame(now - last);
  last = now;
  elapsed += dt;
  if (playing) {
    step(dt);
    updateHud();
  } else audio.update(dt, NO_ARBITER, false);
  sky.update(elapsed, camera.position);
  glow.render();
}

async function boot() {
  const status = el('studio-status');
  if (!navigator.gpu) { status.textContent = 'This needs WebGPU: use Chrome, Edge or Safari 18 or later.'; return; }
  await renderer.init();
  if (!renderer.backend.isWebGPUBackend) { status.textContent = 'The browser gives no access to WebGPU.'; return; }
  ARENAS.forEach(({ name }, i) => {
    const button = document.createElement('button');
    button.className = 'secondary-btn';
    button.innerHTML = `<kbd>${i + 1}</kbd>${name}`;
    button.addEventListener('click', () => { open(i); play(); });
    el('arenas').append(button);
  });
  open(Math.max(0, Math.min(ARENAS.length - 1, (parseInt(params.get('arena'), 10) || 1) - 1)));
  applyOptions();
  el('option-hits').addEventListener('click', () => nextOption('hits'));
  el('option-tools').addEventListener('click', () => nextOption('tools'));
  status.textContent = 'Pick a tower. Dodge it, or walk up its ramp and disable it.';
  animate();
  if (params.get('debug') === '1') {
    window.__studio = {
      THREE, renderer, scene, camera, sky, glow, player, fight, open, restart, step, updateHud, setPlaying, toStart,
      get current() { return current; },
    };
  }
}

boot().catch((error) => {
  console.error(error);
  el('studio-status').textContent = 'It failed to start: see the browser console.';
});
