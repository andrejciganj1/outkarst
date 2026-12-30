import * as THREE from 'three/webgpu';
import { float, Fn } from 'three/tsl';
import {
  findTopSurfaceY,
  getMacroElevation,
  SANCTUM_POS,
  SPAWN_POS,
  WORLD_HALF_X,
} from './volumetricWorld.js';
import { AirStreaks, airRush } from './airRush.js';
import { Climber } from './climbing.js';
import { flightTime, Hook } from './hook.js';
import { HookSlip } from './hookSlip.js';
import { ClimbingPicks } from './picks.js';
import { Hands } from './hands.js';
import { TORCH_DECAY, ToolLight } from './toolLight.js';
import { softGround } from './terrainMath.js';

const STAND_EYE_HEIGHT = 1.35;
const CROUCH_EYE_HEIGHT = 0.72;
const PLAYER_RADIUS = 0.85;

const WALK_SPEED = 8.0;
const SPRINT_SPEED = 15.2;
const CROUCH_SPEED = 4.0;
const FLASHLIGHT_INTENSITY = 115;
const FLASHLIGHT_CLIMBING = 5; // Rock at arm's length would be plain white at full power
const GRAVITY = 22.0; // Climb (hold W at a wall) or use the Grappling Hook (LMB) to scale cliffs
const HARMLESS_FALL = 3; // Metres. Higher ones hurt, though only in how they look and sound
const WORST_FALL = 350;
const LIMP_FROM = 0.28; // How hard a landing has to be to leave a limp: a fall of about 28m
const FALL_FOV = 24; // Degrees the view widens in a long fall
const JUMP_VELOCITY = 8.8; // ~1.75m grounded hop

export const GRAPPLE_MAX_RANGE = 60.0; // Links most of the spires to a neighbour
const GRAPPLE_MIN_RANGE = 3.2;
const GRAPPLE_PULL_SPEED = 32.0;
const GRAPPLE_COOLDOWN = 0.42;
const GRAPPLE_SLIP_COOLDOWN = 0.8;

export class Player {
  constructor(camera, world, scene, customSpawn = null) {
    this.camera = camera;
    this.world = world;
    this.scene = scene;
    this.customSpawn = customSpawn;
    this.raycaster = new THREE.Raycaster();

    this.horizDirs = Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    });
    this._rayOrigin = new THREE.Vector3();
    this._visPt = new THREE.Vector3();
    this._hitNormal = new THREE.Vector3();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._downDir = new THREE.Vector3(0, -1, 0);
    this._upDir = new THREE.Vector3(0, 1, 0);
    this._lookDir = new THREE.Vector3();
    this._grappleTargetTmp = new THREE.Vector3();
    this._grappleVec = new THREE.Vector3();

    // Grappling Hook state & 3D tether visuals
    this.isGrappling = false;
    this.grappleInRange = false;
    this.grappleSoft = false; // Something in range, but too soft to hold
    this.grappleCooldown = 0;
    this.grappleAnchor = new THREE.Vector3();
    this.toolLight = new ToolLight(world.crystals);
    this.hookSlip = new HookSlip(scene, this.toolLight);
    this._grappleScanTick = 0;

    this.hook = new Hook(scene, this.toolLight);

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0.08;

    this.eyeHeight = STAND_EYE_HEIGHT;
    this.canClimb = this.canHook = true; // Also unlocked by mana
    this.wallRefused = false; // Walked at a wall before climbing is unlocked
    this.maxStamina = 1; // Set by the mana collected (mana.js)
    this.manaLight = 0; // 0..1: in the veins of the hands, also by the mana
    this.stamina = this.maxStamina;
    this.staminaExhausted = false;
    this._outOfBreath = false; // Sprinted until the bar was empty, and still holding Shift
    this.speedBoostTimer = 0;
    this.isGrounded = true;
    this.isCrouching = false;
    this.isSprinting = false;
    this.isMoving = false;
    this.flashlightOn = false;

    this.flashlight = new THREE.SpotLight(0xdceeff, 0, 115, 0.68, 0.85, TORCH_DECAY);
    // No shadow map: only a place where tools say how much of it they take, as for the pulsar (sky.js)
    this.flashlight.castShadow = true;
    this.flashlight.shadow.autoUpdate = false;
    const shade = Fn((builder) => builder.material.userData.torchShade ?? float(1));
    Object.defineProperty(this.flashlight.shadow, 'shadowNode', { value: shade(), enumerable: false });
    this.flashlight.position.set(0.18, -0.14, -0.1);
    this.flashlightTarget = new THREE.Object3D();
    this.flashlightTarget.position.set(0, -0.06, -12);
    this.camera.add(this.flashlight);
    this.camera.add(this.flashlightTarget);
    this.flashlight.target = this.flashlightTarget;

    this.bobPhase = 0;
    this.stepAccum = 0;

    this.keys = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      sprint: false,
      crouch: false,
      jump: false,
    };

    this.climber = new Climber(this);
    this.picks = new ClimbingPicks(scene, this.toolLight);
    this.hands = new Hands(scene, this.toolLight);
    this.airStreaks = new AirStreaks(scene);
    this.airRush = 0; // 0..1: wind in the ears, from falling or from the hook's pull
    this.fallRush = 0; // 0..1: from falling alone, for the view
    this.tremor = 0; // 0..1: the ground shakes when the Arbiter's beam is close
    this._tremorTime = 0;
    this._jolt = 0; // Camera kick from a pick hitting rock, 1 fading to 0
    this._joltSide = 1;
    this._slam = 0; // How hard the last landing was, 0..1
    this._slamTime = 10; // Seconds since
    this._slamSide = 1;
    this.limp = 0; // Seconds left
    this._limpDepth = 0; // 0..1
    this._limpSway = 0;
    this._impact = 0; // Downward speed at the moment of landing
    this._offWall = false;
    this._safePos = new THREE.Vector3();
    this._hasSafePos = false;
    this._safeTick = 0;

    this._bindEvents();
    this.reset();
  }

  _bindEvents() {
    window.addEventListener('keydown', (e) => {
      switch (e.code) {
        case 'KeyW': case 'ArrowUp': this.keys.forward = true; break;
        case 'KeyS': case 'ArrowDown': this.keys.backward = true; break;
        case 'KeyA': case 'ArrowLeft': this.keys.left = true; break;
        case 'KeyD': case 'ArrowRight': this.keys.right = true; break;
        case 'ShiftLeft': case 'ShiftRight': this.keys.sprint = true; break;
        case 'KeyC': case 'ControlLeft': case 'ControlRight': this.keys.crouch = true; break;
        case 'Space': this.keys.jump = true; break;
        case 'KeyL': if (!e.repeat) this.toggleFlashlight(); break;
      }
    });

    window.addEventListener('mousedown', (e) => {
      if (e.button === 2 && document.pointerLockElement !== null) {
        this.toggleFlashlight();
      }
    });
    window.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keyup', (e) => {
      switch (e.code) {
        case 'KeyW': case 'ArrowUp': this.keys.forward = false; break;
        case 'KeyS': case 'ArrowDown': this.keys.backward = false; break;
        case 'KeyA': case 'ArrowLeft': this.keys.left = false; break;
        case 'KeyD': case 'ArrowRight': this.keys.right = false; break;
        case 'ShiftLeft': case 'ShiftRight': this.keys.sprint = false; break;
        case 'KeyC': case 'ControlLeft': case 'ControlRight': this.keys.crouch = false; break;
        case 'Space': this.keys.jump = false; break;
      }
    });

    // keyup never arrives if focus is lost mid-press (Alt+Tab), which would leave the player walking
    window.addEventListener('blur', () => {
      for (const k in this.keys) this.keys[k] = false;
    });

    window.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === null) return;
      const sensitivity = 0.0021;
      this.yaw -= e.movementX * sensitivity;
      this.pitch -= e.movementY * sensitivity;
      const maxPitch = Math.PI * 0.47;
      this.pitch = Math.max(-maxPitch, Math.min(maxPitch, this.pitch));
    });
  }

  reset(customSpawn = this.customSpawn) {
    const hasCustom = customSpawn && Number.isFinite(customSpawn.x) && Number.isFinite(customSpawn.z);
    const sx = hasCustom ? customSpawn.x : SPAWN_POS.x;
    const sz = hasCustom ? customSpawn.z : SPAWN_POS.z;
    const startY = hasCustom && Number.isFinite(customSpawn.y)
      ? customSpawn.y
      : findTopSurfaceY(sx, sz) + 0.8;
    this.position.set(sx, startY, sz);
    this.velocity.set(0, 0, 0);
    this.yaw = hasCustom && Number.isFinite(customSpawn.yaw) ? customSpawn.yaw : 0;
    this.pitch = hasCustom && Number.isFinite(customSpawn.pitch) ? customSpawn.pitch : 0.06;
    this.eyeHeight = STAND_EYE_HEIGHT;
    this.stamina = this.maxStamina;
    this.staminaExhausted = false;
    this.speedBoostTimer = 0;
    this.isGrounded = true;
    this.isCrouching = false;
    this.isSprinting = false;
    this.isMoving = false;
    this.flashlightOn = false;
    this.flashlight.intensity = 0;
    this.bobPhase = 0;
    this.stepAccum = 0;
    this.releaseGrapple(false);
    this.hookSlip.stop();
    this.hook.reset();
    this.grappleCooldown = 0;
    this.climber.reset();
    this.picks.reset();
    this._jolt = 0;
    this._slamTime = 10;
    this._impact = 0;
    this.airRush = this.fallRush = 0;
    this.limp = this._limpSway = 0;
    this._offWall = false;
    this._hasSafePos = false;
    this.world.ensureChunksAround(this.position.x, this.position.z);
    if (!hasCustom || !Number.isFinite(customSpawn.y)) this._snapToFloor();
    this._syncCamera(0);
  }

  // Heights of the collision surfaces straight above/below (x, z): floors face up, ceilings face down
  _surfacesAt(x, z, meshes, dir) {
    this._rayOrigin.set(x, dir.y < 0 ? 5000 : -5000, z);
    this.raycaster.set(this._rayOrigin, dir);
    this.raycaster.near = 0;
    this.raycaster.far = Infinity;
    return this.raycaster.intersectObjects(meshes, false)
      .filter((h) => this._hitNormal.copy(h.face.normal).transformDirection(h.object.matrixWorld).y * dir.y < 0)
      .map((h) => h.point.y);
  }

  // The surface estimate can be metres off the mesh, so start on the nearest real floor
  _snapToFloor() {
    const { x, y, z } = this.position;
    const floors = this._surfacesAt(x, z, this.world.getCollisionMeshesNear(x, z), this._downDir);
    if (floors.length === 0) return;
    this.position.y = floors.reduce((best, f) => (Math.abs(f - y) < Math.abs(best - y) ? f : best));
  }

  // Remembers standing room, for _escapeRock
  _rememberSafePos(meshes) {
    this._rayOrigin.copy(this.position);
    this._rayOrigin.y += 0.1;
    this.raycaster.set(this._rayOrigin, this._upDir);
    this.raycaster.near = 0;
    this.raycaster.far = 1.7;
    if (this.raycaster.intersectObjects(meshes, false).length > 0) return;
    this._safePos.copy(this.position);
    this._hasSafePos = true;
  }

  // Floors only stop the player from above, so anyone inside rock (terrain streamed in late, a bad spawn or save)
  // would drop to the bottom of the world. Inside rock, the next surface overhead is a floor, not a ceiling.
  _escapeRock(meshes) {
    const { x, y, z } = this.position;
    let exit = Infinity;
    // Two probes, so a ray slipping between two triangles cannot trigger it
    for (const offset of [0.31, 0]) {
      const above = (list) => Math.min(...list.filter((v) => v > y + 0.25));
      exit = above(this._surfacesAt(x + offset, z + offset, meshes, this._downDir));
      if (exit === Infinity || exit > above(this._surfacesAt(x + offset, z + offset, meshes, this._upDir)) - 0.05) return;
    }
    // Straight up can mean the top of a hill above a cave, so go back to where the player last stood instead
    if (exit - y > 2.5 && this._hasSafePos) this.position.copy(this._safePos);
    else this.position.y = exit;
    this.velocity.set(0, 0, 0);
    this.isGrounded = true;
  }

  // 'holds', 'rock' or 'sand' (too soft, it breaks out) or null when nothing is in reach
  _findGrappleTarget(outPoint) {
    this.camera.getWorldDirection(this._lookDir);
    const origin = this.camera.position;

    // Collision meshes only. The 3x3 chunks always reach at least 110m, past the grapple's reach, and raw density
    // would offer anchors on pruned rock that is neither drawn nor solid.
    const meshes = this.world.getCollisionMeshesNear(this.position.x, this.position.z);
    this.raycaster.set(origin, this._lookDir);
    this.raycaster.near = GRAPPLE_MIN_RANGE;
    this.raycaster.far = GRAPPLE_MAX_RANGE;
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    outPoint.copy(hits[0].point);
    return (hits[0].object.isTerrain && softGround(outPoint.x, outPoint.y, outPoint.z)) || 'holds';
  }

  // Returns 'holds', 'rock' or 'sand' (it hit, but broke out), 'locked' or null
  fireGrapple() {
    if (!this.canHook) return 'locked';
    if (this.grappleCooldown > 0 || this.isGrappling || this.staminaExhausted) return null;
    const target = this._findGrappleTarget(this.grappleAnchor);
    if (!target) return null;
    if (target !== 'holds') {
      this.grappleCooldown = GRAPPLE_SLIP_COOLDOWN;
      this.hookSlip.start(this.grappleAnchor, this.camera.position, target, flightTime(this.camera.position.distanceTo(this.grappleAnchor)));
      this.hook.fire(this.grappleAnchor, true);
      return target;
    }
    this.hookSlip.stop();
    this.climber.release();
    this.isGrappling = true;
    this.isGrounded = false;
    this.hook.fire(this.grappleAnchor, false);
    return target;
  }

  releaseGrapple(withVault = false) {
    if (!this.isGrappling) return false;
    this.isGrappling = false;
    this.grappleCooldown = GRAPPLE_COOLDOWN;
    this.hook.release();
    if (withVault) {
      // Crisp upward ledge-vault boost when releasing near a cliff edge!
      this.velocity.y = Math.max(this.velocity.y, 9.2);
    }
    return true;
  }

  activateSpeedBoost(duration = 14) {
    this.speedBoostTimer = Math.max(this.speedBoostTimer, duration);
    this.stamina = this.maxStamina;
    this.staminaExhausted = false;
  }

  toggleFlashlight() {
    this.flashlightOn = !this.flashlightOn;
    const intensity = this.climber.active ? FLASHLIGHT_CLIMBING : FLASHLIGHT_INTENSITY;
    this.flashlight.intensity = this.flashlightOn ? intensity : 0;
  }

  getSaveState() {
    return {
      x: this.position.x,
      y: this.position.y,
      z: this.position.z,
      yaw: this.yaw,
      pitch: this.pitch,
      stamina: this.stamina,
      flashlightOn: this.flashlightOn,
    };
  }

  loadSaveState(data) {
    if (!data) return;
    this.releaseGrapple(false);
    this.grappleCooldown = 0;
    this.hookSlip.stop();
    this.hook.reset();
    this.climber.reset();
    this.picks.reset();
    this._jolt = 0;
    this._slamTime = 10;
    this._impact = 0;
    this.airRush = this.fallRush = 0;
    this.limp = this._limpSway = 0;
    this._offWall = false;
    this._hasSafePos = false;
    this.position.set(data.x, data.y + 0.5, data.z);
    this.velocity.set(0, 0, 0);
    this.yaw = data.yaw ?? 0;
    this.pitch = data.pitch ?? 0.08;
    this.stamina = Math.min(data.stamina ?? 1, this.maxStamina);
    this.staminaExhausted = false;
    this.speedBoostTimer = 0;
    this.eyeHeight = STAND_EYE_HEIGHT;
    this.flashlightOn = !!data.flashlightOn;
    this.flashlight.intensity = this.flashlightOn ? FLASHLIGHT_INTENSITY : 0;
    this.world.ensureChunksAround(this.position.x, this.position.z);
    this._syncCamera(0);
  }

  getVisibilityPoint() {
    return this._visPt.set(
      this.position.x + this.climber.head.x,
      this.position.y + this.eyeHeight * 0.88 + this.climber.head.y,
      this.position.z + this.climber.head.z
    );
  }

  // How bad the limp is right now, 0..1; it wears off over the last seconds
  get limping() {
    return this._limpDepth * Math.min(1, this.limp / 4);
  }

  _syncCamera(bobOffset) {
    this.camera.position.set(
      this.position.x + this.climber.head.x,
      this.position.y + this.eyeHeight + bobOffset + this.climber.head.y,
      this.position.z + this.climber.head.z
    );
    // A landing: the knees give way and the view sinks, tips over and comes back up, all slower the higher the fall
    const since = this._slamTime, slam = this._slam;
    const down = slam * Math.min(1, since / 0.07) * Math.exp(-since * (4.5 - 3 * slam));
    const rattle = slam * Math.exp(-since * 7) * 0.05;
    this.camera.position.y -= Math.min(this.eyeHeight - 0.4, down * 1.05);
    const roll = -this._jolt * this._joltSide * 0.02 + down * this._slamSide * 0.2 + Math.sin(since * 71) * rattle + this._limpSway * 0.045;
    const t = this._tremorTime, shake = this.tremor * 0.0045; // Small: the player still has to aim
    const shakeX = (Math.sin(t * 41) + Math.sin(t * 67 + 1)) * shake, shakeY = (Math.sin(t * 37 + 2) + Math.sin(t * 59)) * shake * 0.6;
    // Falling: the air tears at the head, harder the faster it goes
    const buffet = this.fallRush ** 1.5 * 0.011;
    const buffetX = (Math.sin(t * 47) + Math.sin(t * 73 + 1)) * buffet * 0.6, buffetRoll = (Math.sin(t * 31 + 2) + Math.sin(t * 53) + Math.sin(t * 7) * 1.5) * buffet;
    this._euler.set(this.pitch + buffetX - this._jolt * 0.032 + shakeX - down * 0.22 + Math.sin(since * 83) * rattle, this.yaw + shakeY, roll + shakeY + buffetRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  update(dt, callbacks) {
    this.isCrouching = this.keys.crouch;
    const targetEye = this.isCrouching ? CROUCH_EYE_HEIGHT : STAND_EYE_HEIGHT;
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, dt * 11);

    let moveF = (this.keys.forward ? 1 : 0) - (this.keys.backward ? 1 : 0);
    let moveR = (this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0);
    const hasInput = moveF !== 0 || moveR !== 0;
    this.isMoving = hasInput;

    if (this.speedBoostTimer > 0) {
      this.speedBoostTimer = Math.max(0, this.speedBoostTimer - dt);
      this.stamina = this.maxStamina;
      this.staminaExhausted = false;
    }

    const climbing = this.climber.active;
    // No rest between leaving a wall and landing, or hopping up it would be free
    if (climbing) this._offWall = true;
    else if (this.isGrounded) this._offWall = false;
    // Out of breath: walk until Shift is let go or the bar is full. Sprinting again on the first bit of stamina would
    // switch speed and view back and forth for as long as Shift is held.
    if (!this.keys.sprint || this.stamina >= this.maxStamina) this._outOfBreath = false;
    const wantsSprint = this.keys.sprint && !climbing && hasInput && !this.isCrouching && !this.staminaExhausted && !this._outOfBreath;
    if (wantsSprint) {
      this.isSprinting = true;
      if (this.speedBoostTimer <= 0) {
        this.stamina = Math.max(0, this.stamina - dt * 0.22);
        if (this.stamina <= 0.01) {
          this.staminaExhausted = this._outOfBreath = true;
          this.isSprinting = false;
        }
      }
    } else {
      this.isSprinting = false;
      if (!climbing && !this.isGrappling && !this._offWall) this.stamina = Math.min(this.maxStamina, this.stamina + dt * (hasInput ? 0.18 : 0.30));
      if (this.staminaExhausted && this.stamina > 0.25 * this.maxStamina) this.staminaExhausted = false;
    }

    const boostMult = this.speedBoostTimer > 0 ? 1.85 : 1.0;
    // Slow while the weight is on the bad leg, quicker on the good one. A Speed Surge carries one over it.
    this.limp = Math.max(0, this.limp - dt);
    const limping = boostMult > 1 ? 0 : this.limping;
    const speed = (1 - limping * (0.38 + 0.24 * Math.sin(this.bobPhase / 2))) *
      (this.isCrouching ? CROUCH_SPEED : this.isSprinting ? SPRINT_SPEED : WALK_SPEED) * boostMult;

    const collisionMeshes = this.world.getCollisionMeshesNear(this.position.x, this.position.z);
    if (this.grappleCooldown > 0) {
      this.grappleCooldown = Math.max(0, this.grappleCooldown - dt);
    }

    // Check crosshair grapple target availability every 2nd frame for HUD reticle highlight
    this._grappleScanTick++;
    if (!this.isGrappling && (this._grappleScanTick & 1) === 0) {
      const target = this.canHook && this.grappleCooldown <= 0 && !this.staminaExhausted ? this._findGrappleTarget(this._grappleTargetTmp) : null;
      this.grappleInRange = target === 'holds';
      this.grappleSoft = target !== null && target !== 'holds';
    }

    if (!this._updateClimb(dt, collisionMeshes, moveF, moveR, callbacks)) {
      this._updateFreeMovement(dt, collisionMeshes, moveF, moveR, speed, callbacks);
    }
    if (this.isGrounded && ++this._safeTick % 10 === 0) this._rememberSafePos(collisionMeshes); // Before the bedrock fallback, which is no place to be sent back to
    this._keepInWorld();

    this._updateRush(dt);

    // Head-bob & footsteps
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    let bobOffset = 0;
    this._limpSway *= Math.exp(-dt * 6);
    if (this.isGrounded && horizSpeed > 0.6) {
      const bobFreq = this.isSprinting ? 13.5 : this.isCrouching ? 6.8 : 9.6;
      const bobAmp = this.isSprinting ? 0.062 : this.isCrouching ? 0.024 : 0.04;
      this.bobPhase += dt * bobFreq;
      bobOffset = Math.sin(this.bobPhase) * bobAmp - limping * 0.11 * Math.max(0, Math.sin(this.bobPhase / 2)) ** 2;
      this._limpSway = Math.sin(this.bobPhase / 2 - 0.4) * limping;

      this.stepAccum += dt * horizSpeed;
      const stride = this.isSprinting ? 2.6 : this.isCrouching ? 1.5 : 1.95;
      if (this.stepAccum >= stride) {
        this.stepAccum = 0;
        if (callbacks?.onFootstep) {
          // The bad foot drags, the good one lands heavily
          const weight = 1 + limping * (Math.sin(this.bobPhase / 2) > 0 ? -0.6 : 0.7);
          callbacks.onFootstep((this.isCrouching ? 0.35 : this.isSprinting ? 1.0 : 0.65) * weight);
        }
      }
    }

    const boostFov = this.speedBoostTimer > 0 && this.isMoving ? 6 : 0;
    const targetFov = (this.isSprinting ? 70 : this.isCrouching ? 59 : 64) + boostFov + FALL_FOV * this.fallRush;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 7);
      this.camera.updateProjectionMatrix();
    }

    this._syncCamera(bobOffset);
    this.airStreaks.update(this.camera.position, this.velocity, this.fallRush);
    if (this.hookSlip.active) {
      this.hookSlip.update(dt);
      if (!this.hookSlip.active) {
        this.hookSlip.stop();
        this.hook.release();
      }
    }
    this.toolLight.update(dt, this.camera.position, this.flashlightOn ? this.flashlight.intensity : 0);
    this.hook.update(dt, this.camera, this.hookSlip.point);
    this.hands.update(dt, this);
  }

  // Builds with the speed, and stops dead on landing or on catching a wall, so that the impact is heard in silence
  _updateRush(dt) {
    const stopped = this.isGrounded || this.climber.active;
    const fall = stopped ? 0 : airRush(-this.velocity.y);
    const air = this.isGrappling ? airRush(this.velocity.length()) : fall;
    const blend = 1 - Math.exp(-dt * (stopped ? 25 : 7));
    this.fallRush += (fall - this.fallRush) * blend;
    this.airRush += (air - this.airRush) * blend;
  }

  // Returns true while the player is on a wall
  _updateClimb(dt, meshes, moveF, moveR, callbacks) {
    const { climber } = this;
    climber.cooldown = Math.max(0, climber.cooldown - dt);
    const rock = meshes.filter((m) => !m.isMesh); // Terrain only: towers are ordinary meshes
    const stood = this.isGrounded;
    const grabbed = !climber.active && moveF > 0 && climber.tryGrab(rock);
    if (grabbed && stood) this._rememberSafePos(meshes);
    const climbing = climber.active;
    if (climbing) climber.update(dt, rock, moveF, moveR);
    climber.updateHead(dt, rock);
    this._tremorTime = (this._tremorTime + dt) % 1000;
    this._slamTime = Math.min(10, this._slamTime + dt);
    this._jolt *= Math.exp(-dt * 8);
    this.picks.update(dt, this, rock, (side) => {
      this._jolt = 1;
      this._joltSide = side;
      callbacks?.onPick?.();
    });
    if (this.flashlightOn) {
      const intensity = climbing ? FLASHLIGHT_CLIMBING : FLASHLIGHT_INTENSITY;
      this.flashlight.intensity += (intensity - this.flashlight.intensity) * Math.min(1, dt * 6);
    }
    return climbing;
  }

  _updateFreeMovement(dt, collisionMeshes, moveF, moveR, speed, callbacks) {
    if (moveF !== 0 || moveR !== 0) {
      const len = Math.hypot(moveF, moveR);
      moveF /= len;
      moveR /= len;
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      const dirX = -sinY * moveF + cosY * moveR;
      const dirZ = -cosY * moveF - sinY * moveR;

      const accel = this.isGrounded ? 14 : 8.0;
      this.velocity.x += (dirX * speed - this.velocity.x) * Math.min(1, dt * accel);
      this.velocity.z += (dirZ * speed - this.velocity.z) * Math.min(1, dt * accel);
    } else {
      const friction = this.isGrounded ? 11 : 1.2;
      this.velocity.x *= Math.max(0, 1 - friction * dt);
      this.velocity.z *= Math.max(0, 1 - friction * dt);
    }

    if (this.isGrappling) {
      // Pressing Space while grappling detaches with an upward vault boost!
      if (this.keys.jump) {
        this.releaseGrapple(true);
        if (callbacks?.onGrappleRelease) callbacks.onGrappleRelease();
      } else {
        this._grappleVec.copy(this.grappleAnchor).sub(this.position);
        const distToAnchor = this._grappleVec.length();
        if (distToAnchor < 3.6) {
          this.releaseGrapple(true);
          if (callbacks?.onGrappleRelease) callbacks.onGrappleRelease();
        } else {
          this._grappleVec.divideScalar(distToAnchor);
          const pullSpeed = GRAPPLE_PULL_SPEED * (this.speedBoostTimer > 0 ? 1.25 : 1.0);
          // Slight upward arc so you glide cleanly over cliff lips instead of scraping walls
          const targetVx = this._grappleVec.x * pullSpeed;
          const targetVy = this._grappleVec.y * pullSpeed + 3.2;
          const targetVz = this._grappleVec.z * pullSpeed;
          const blend = Math.min(1, dt * 10.0);
          this.velocity.x += (targetVx - this.velocity.x) * blend;
          this.velocity.y += (targetVy - this.velocity.y) * blend;
          this.velocity.z += (targetVz - this.velocity.z) * blend;

          if (this.speedBoostTimer <= 0) {
            this.stamina = Math.max(0, this.stamina - dt * 0.14);
            if (this.stamina <= 0.01) {
              this.staminaExhausted = true;
              this.releaseGrapple(false);
              if (callbacks?.onGrappleRelease) callbacks.onGrappleRelease();
            }
          }
        }
      }
    } else {
      // Grounded hop (Space = ~1.75m; use LMB Grappling Hook for high cliffs & chasms!)
      if (this.keys.jump && this.isGrounded) {
        this.velocity.y = JUMP_VELOCITY;
        this.isGrounded = false;
      }

      this.velocity.y -= GRAVITY * dt;
    }

    // True 3D volumetric mesh + SDF collision (substepped so fast falls/sprints never tunnel through FrontSide faces!)
    const totalStepDist = Math.hypot(this.velocity.x * dt, this.velocity.y * dt, this.velocity.z * dt);
    const substeps = Math.max(1, Math.min(5, Math.ceil(totalStepDist / 0.42)));
    const subDt = dt / substeps;

    let groundedThisFrame = false;

    for (let s = 0; s < substeps; s++) {
      const prevY = this.position.y;
      this.position.addScaledVector(this.velocity, subDt);

      if (collisionMeshes.length > 0) {
        // 1. Dual-height horizontal wall collision (waist AND eye level) so head never pokes into overhangs/cliffs!
        const clearance = PLAYER_RADIUS + 0.14;
        const rayHeights = [0.65, this.eyeHeight];
        for (let h = 0; h < rayHeights.length; h++) {
          this._rayOrigin.set(this.position.x, this.position.y + rayHeights[h], this.position.z);
          for (let i = 0; i < this.horizDirs.length; i++) {
            const dir = this.horizDirs[i];
            this.raycaster.set(this._rayOrigin, dir);
            this.raycaster.near = 0.02;
            this.raycaster.far = clearance;
            const hits = this.raycaster.intersectObjects(collisionMeshes, false);
            if (hits.length > 0) {
              const hit = hits[0];
              let walkable = false;
              if (hit.face && h === 0) {
                // Only treat low slopes as walkable; head-height hits always block so camera never clips!
                this._hitNormal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
                if (this._hitNormal.y > 0.52) walkable = true;
              }
              if (!walkable) {
                const pen = clearance - hit.distance;
                if (pen > 0.001) {
                  this.position.x -= dir.x * pen;
                  this.position.z -= dir.z * pen;
                  // The next directions see what is left of the overlap; otherwise one wall pushes three times
                  this._rayOrigin.x -= dir.x * pen;
                  this._rayOrigin.z -= dir.z * pen;
                  const velInto = this.velocity.x * dir.x + this.velocity.z * dir.z;
                  if (velInto > 0) {
                    this.velocity.x -= dir.x * velInto;
                    this.velocity.z -= dir.z * velInto;
                  }
                }
              }
            }
          }
        }

        // 2. Swept downward floor raycast starting from ABOVE prevY (prevents falling through FrontSide floors!)
        const rayTopY = Math.max(prevY, this.position.y) + this.eyeHeight + 0.35;
        const rayLen = (rayTopY - this.position.y) + 0.85;
        this._rayOrigin.set(this.position.x, rayTopY, this.position.z);
        this.raycaster.set(this._rayOrigin, this._downDir);
        this.raycaster.near = 0.02;
        this.raycaster.far = rayLen;
        const floorHits = this.raycaster.intersectObjects(collisionMeshes, false);
        if (floorHits.length > 0) {
          const floorY = rayTopY - floorHits[0].distance;
          if (this.position.y <= floorY + 0.22 && this.velocity.y <= 0) {
            this.position.y = floorY;
            this._impact = Math.max(this._impact, -this.velocity.y);
            this.velocity.y = 0;
            groundedThisFrame = true;
          }
        }

        // 3. Upward ceiling raycast (prevents jumping through cave/tunnel roofs)
        this._rayOrigin.set(this.position.x, this.position.y + 0.45, this.position.z);
        this.raycaster.set(this._rayOrigin, this._upDir);
        this.raycaster.near = 0.02;
        this.raycaster.far = this.eyeHeight + 0.35;
        const ceilHits = this.raycaster.intersectObjects(collisionMeshes, false);
        if (ceilHits.length > 0 && this.velocity.y > 0) {
          const ceilY = this._rayOrigin.y + ceilHits[0].distance - this.eyeHeight - 0.18;
          if (this.position.y > ceilY) this.position.y = ceilY;
          this.velocity.y = 0;
        }
      }
    }

    this.isGrounded = groundedThisFrame;
    const fall = this._impact ** 2 / (2 * GRAVITY);
    this._impact = 0;
    if (fall > HARMLESS_FALL) {
      const slam = Math.min(1, Math.sqrt((fall - HARMLESS_FALL) / (WORST_FALL - HARMLESS_FALL)) * 0.98 + 0.02);
      // A small drop right after a big one must not cut the big one short
      if (slam > this._slam * Math.exp(-this._slamTime * (4.5 - 3 * this._slam))) {
        this._slam = slam;
        this._slamTime = 0;
        this._slamSide = Math.random() < 0.5 ? -1 : 1;
      }
      if (slam > LIMP_FROM) {
        const depth = Math.max(this.limping, 0.4 + 0.6 * slam);
        this.limp = Math.max(this.limp, 2.5 + 14 * (slam - LIMP_FROM) / (1 - LIMP_FROM));
        this._limpDepth = depth;
      }
      callbacks?.onFall?.(slam);
    }

    // Not while rising: floors do not catch the feet then, so they may dip into a slope for a moment
    if (!this.isGrounded && !this.isGrappling && this.velocity.y <= 0) this._escapeRock(collisionMeshes);
  }

  _keepInWorld() {
    // Safety bedrock floor fallback if chunk is still streaming in (below deepest -155m karst chasms)
    const bedrockY = getMacroElevation(this.position.x, this.position.z) - 165;
    if (this.position.y < bedrockY) {
      this.position.y = bedrockY;
      this.velocity.y = 0;
      this.isGrounded = true;
    }

    // World bounds
    this.position.x = Math.max(-WORLD_HALF_X + 750, Math.min(WORLD_HALF_X - 750, this.position.x));
    this.position.z = Math.max(SANCTUM_POS.z - 900, Math.min(SPAWN_POS.z + 290, this.position.z));
  }
}
