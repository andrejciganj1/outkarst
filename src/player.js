import * as THREE from 'three/webgpu';
import {
  findTopSurfaceY,
  getMacroElevation,
  SPAWN_POS,
  WORLD_HALF_X,
  WORLD_HALF_Z,
} from './volumetricWorld.js';

const STAND_EYE_HEIGHT = 1.35;
const CROUCH_EYE_HEIGHT = 0.72;
const PLAYER_RADIUS = 0.85;

const WALK_SPEED = 8.0;
const SPRINT_SPEED = 15.2;
const CROUCH_SPEED = 4.0;
const GRAVITY = 15.5; // Low-gravity alien world for effortless multi-level exploration!
const JUMP_VELOCITY = 13.5; // ~6m normal jump
const HIGH_JUMP_VELOCITY = 21.5; // Shift+Space ~15m ledge jump!

export class Player {
  constructor(camera, world, customSpawn = null) {
    this.camera = camera;
    this.world = world;
    this.customSpawn = customSpawn;
    this.raycaster = new THREE.Raycaster();

    this.horizDirs = Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    });
    this._rayOrigin = new THREE.Vector3();
    this._leanDir = new THREE.Vector3();
    this._visPt = new THREE.Vector3();
    this._hitNormal = new THREE.Vector3();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._downDir = new THREE.Vector3(0, -1, 0);
    this._upDir = new THREE.Vector3(0, 1, 0);

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0.08;

    this.eyeHeight = STAND_EYE_HEIGHT;
    this.lean = 0;
    this.leanOffset = new THREE.Vector3();
    this.stamina = 1.0;
    this.staminaExhausted = false;
    this.speedBoostTimer = 0;
    this.isGrounded = true;
    this.isCrouching = false;
    this.isSprinting = false;
    this.isMoving = false;
    this.flashlightOn = false;

    this.flashlight = new THREE.SpotLight(0xdceeff, 0, 115, 0.58, 0.45, 1.3);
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
      leanLeft: false,
      leanRight: false,
    };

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
        case 'KeyQ': this.keys.leanLeft = true; break;
        case 'KeyE': this.keys.leanRight = true; break;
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
        case 'KeyQ': this.keys.leanLeft = false; break;
        case 'KeyE': this.keys.leanRight = false; break;
      }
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
    this.lean = 0;
    this.leanOffset.set(0, 0, 0);
    this.stamina = 1.0;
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
    this.world.ensureChunksAround(this.position.x, this.position.z);
    this._syncCamera(0);
  }

  activateSpeedBoost(duration = 14) {
    this.speedBoostTimer = Math.max(this.speedBoostTimer, duration);
    this.stamina = 1.0;
    this.staminaExhausted = false;
  }

  launchHighJump(launchVelocity = 40) {
    this.velocity.y = launchVelocity;
    this.isGrounded = false;
  }

  toggleFlashlight() {
    this.flashlightOn = !this.flashlightOn;
    this.flashlight.intensity = this.flashlightOn ? 115 : 0;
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
    this.position.set(data.x, data.y + 0.5, data.z);
    this.velocity.set(0, 0, 0);
    this.yaw = data.yaw ?? 0;
    this.pitch = data.pitch ?? 0.08;
    this.stamina = data.stamina ?? 1.0;
    this.staminaExhausted = false;
    this.speedBoostTimer = 0;
    this.eyeHeight = STAND_EYE_HEIGHT;
    this.lean = 0;
    this.leanOffset.set(0, 0, 0);
    this.flashlightOn = !!data.flashlightOn;
    this.flashlight.intensity = this.flashlightOn ? 115 : 0;
    this.world.ensureChunksAround(this.position.x, this.position.z, 50);
    this._syncCamera(0);
  }

  getVisibilityPoint() {
    return this._visPt.set(
      this.position.x + this.leanOffset.x,
      this.position.y + this.eyeHeight * 0.88 + this.leanOffset.y,
      this.position.z + this.leanOffset.z
    );
  }

  _updateLean(dt, collisionMeshes) {
    const targetLean = (this.keys.leanRight ? 1 : 0) - (this.keys.leanLeft ? 1 : 0);
    this.lean += (targetLean - this.lean) * Math.min(1, dt * 11);
    if (Math.abs(this.lean) < 0.002 && targetLean === 0) this.lean = 0;

    const maxLeanDist = 1.35;
    const rawDist = Math.abs(this.lean) * maxLeanDist;
    if (rawDist < 0.002) {
      this.leanOffset.set(0, 0, 0);
      return;
    }

    const sign = Math.sign(this.lean);
    const dirX = Math.cos(this.yaw) * sign;
    const dirZ = -Math.sin(this.yaw) * sign;

    let allowedDist = rawDist;
    const headY = this.position.y + this.eyeHeight;
    if (collisionMeshes.length > 0) {
      this._rayOrigin.set(this.position.x, headY, this.position.z);
      this._leanDir.set(dirX, 0, dirZ);
      this.raycaster.set(this._rayOrigin, this._leanDir);
      this.raycaster.near = 0.05;
      this.raycaster.far = rawDist + 0.35;
      const hits = this.raycaster.intersectObjects(collisionMeshes, false);
      if (hits.length > 0) {
        allowedDist = Math.max(0, Math.min(allowedDist, hits[0].distance - 0.32));
      }
    }

    const effectiveFraction = allowedDist / maxLeanDist;
    this.leanOffset.set(dirX * allowedDist, -0.08 * effectiveFraction, dirZ * allowedDist);
  }

  _syncCamera(bobOffset) {
    this.camera.position.set(
      this.position.x + this.leanOffset.x,
      this.position.y + this.eyeHeight + bobOffset + this.leanOffset.y,
      this.position.z + this.leanOffset.z
    );
    const roll = -this.lean * 0.18;
    this._euler.set(this.pitch, this.yaw, roll, 'YXZ');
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
      this.stamina = 1.0;
      this.staminaExhausted = false;
    }

    const wantsSprint = this.keys.sprint && hasInput && !this.isCrouching && !this.staminaExhausted;
    if (wantsSprint && this.stamina > 0.02) {
      this.isSprinting = true;
      if (this.speedBoostTimer <= 0) {
        this.stamina = Math.max(0, this.stamina - dt * 0.22);
        if (this.stamina <= 0.01) {
          this.staminaExhausted = true;
          this.isSprinting = false;
        }
      }
    } else {
      this.isSprinting = false;
      this.stamina = Math.min(1, this.stamina + dt * (hasInput ? 0.18 : 0.30));
      if (this.staminaExhausted && this.stamina > 0.25) this.staminaExhausted = false;
    }

    const boostMult = this.speedBoostTimer > 0 ? 1.85 : 1.0;
    const speed =
      (this.isCrouching ? CROUCH_SPEED : this.isSprinting ? SPRINT_SPEED : WALK_SPEED) * boostMult;

    if (hasInput) {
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

    // Low-gravity jump (Space = ~6m, Shift+Space = ~15m ledge jump!)
    if (this.keys.jump && this.isGrounded) {
      this.velocity.y = this.keys.sprint ? HIGH_JUMP_VELOCITY : JUMP_VELOCITY;
      this.isGrounded = false;
    }

    this.velocity.y -= GRAVITY * dt;

    // True 3D volumetric mesh + SDF collision (substepped so fast falls/sprints never tunnel through FrontSide faces!)
    const collisionMeshes = this.world.getCollisionMeshesNear(this.position.x, this.position.z);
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

    // Safety bedrock floor fallback if chunk is still streaming in (below deepest -155m karst chasms)
    const bedrockY = getMacroElevation(this.position.x, this.position.z) - 165;
    if (this.position.y < bedrockY) {
      this.position.y = bedrockY;
      this.velocity.y = 0;
      this.isGrounded = true;
    }

    // World bounds
    this.position.x = Math.max(-WORLD_HALF_X + 750, Math.min(WORLD_HALF_X - 750, this.position.x));
    this.position.z = Math.max(-WORLD_HALF_Z + 800, Math.min(WORLD_HALF_Z - 450, this.position.z));

    // Head-bob & footsteps
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    let bobOffset = 0;
    if (this.isGrounded && horizSpeed > 0.6) {
      const bobFreq = this.isSprinting ? 13.5 : this.isCrouching ? 6.8 : 9.6;
      const bobAmp = this.isSprinting ? 0.062 : this.isCrouching ? 0.024 : 0.04;
      this.bobPhase += dt * bobFreq;
      bobOffset = Math.sin(this.bobPhase) * bobAmp;

      this.stepAccum += dt * horizSpeed;
      const stride = this.isSprinting ? 2.6 : this.isCrouching ? 1.5 : 1.95;
      if (this.stepAccum >= stride) {
        this.stepAccum = 0;
        if (callbacks?.onFootstep) {
          callbacks.onFootstep(this.isCrouching ? 0.35 : this.isSprinting ? 1.0 : 0.65);
        }
      }
    }

    const boostFov = this.speedBoostTimer > 0 && this.isMoving ? 6 : 0;
    const targetFov = (this.isSprinting ? 70 : this.isCrouching ? 59 : 64) + boostFov;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 7);
      this.camera.updateProjectionMatrix();
    }

    this._updateLean(dt, collisionMeshes);
    this._syncCamera(bobOffset);
  }
}
