import * as THREE from 'three/webgpu';
import { uniform, uv, normalView, positionViewDirection, dot, max, pow, smoothstep } from 'three/tsl';
import { rockBetween } from './collision.js';
import { findTopSurfaceY, raymarchWorldDensity, SANCTUM_POS } from './volumetricWorld.js';

// Colossal Astral Prism ("THE ARBITER") suspended 1.92 km above the Northern Sanctum!
export const EYE_POS = new THREE.Vector3(SANCTUM_POS.x, 1920, SANCTUM_POS.z);
const SUN_SHADOW_REACH = 1200; // Metres to either side of the player
const SUN_DISTANCE = 2400; // How far towards the Arbiter rock still casts shadows
const SUN_STEP = 8; // Metres the player moves before the sun's shadows are drawn again
const SHADOW_MAX_AGE = 1; // Seconds; in case something else changed, such as the set of lights
const BEAM_SHADOW_MARGIN = 1.35; // The beam's shadow map is this much wider than the beam, so it can turn a little before a redraw
const SHADOW_ROCK_REACH = 2300; // Beyond this from the player no rock casts shadows (rings 0 to 2)
export const WATCHER_REACH = 7600; // 7.6 km effective scanning reach

const BEAM_HALF_ANGLE = 0.044;
const BEAM_CATCH_ANGLE = 0.037;

export class Watcher {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;

    this._tmpVec1 = new THREE.Vector3();
    this._tmpVec2 = new THREE.Vector3();
    this._tmpVec3 = new THREE.Vector3();
    this._beamHitPt = new THREE.Vector3();
    this._terrainHitPt = new THREE.Vector3();
    this._losRaycaster = new THREE.Raycaster();

    this.state = 'PATROL';
    this.inReach = false;
    this.exposure = 0;
    this.lockProgress = 0;
    this.isExposed = false;
    this.angleToPlayer = Math.PI;
    this.beamDistToPlayer = 9999;

    this.focusPos = new THREE.Vector3(-850, 80, -3200);
    this.currentDir = this.focusPos.clone().sub(EYE_POS).normalize();
    this.desiredDir = this.currentDir.clone();

    this.lastKnownPos = new THREE.Vector3();
    this.searchTimer = 0;
    this.searchCenter = new THREE.Vector3();
    this.patrolIndex = 0;
    this.patrolWait = 0;
    this.smoothBeamDist = 4800;
    this._beamRayFrame = 0;
    this._cachedBeamHit = { point: this.focusPos.clone(), distance: 4800 };

    this.patrolPoints = [
      new THREE.Vector3(-1200, 20, -1200),
      new THREE.Vector3(980, 20, -2200),
      new THREE.Vector3(1400, 20, -4100),
      new THREE.Vector3(-920, 20, -5200),
      new THREE.Vector3(520, 20, -6400),
      new THREE.Vector3(-1450, 20, -3400),
      new THREE.Vector3(240, 20, -600),
      new THREE.Vector3(-640, 20, -6600),
      new THREE.Vector3(1150, 20, -1600),
    ].map((p) => {
      p.y = findTopSurfaceY(p.x, p.z) + 2;
      return p;
    });

    this._buildVisuals();
    this._buildLights();
  }

  _buildVisuals() {
    this.root = new THREE.Group();
    this.root.position.copy(EYE_POS);

    // 1. Three interlocking counter-rotating Gyroscopic Obsidian/Brass Astrolabe Rings
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x1a1c26,
      emissive: 0x452212,
      emissiveIntensity: 0.65,
      roughness: 0.45,
      metalness: 0.72,
      flatShading: true,
      fog: false,
    });

    this.outerRing = new THREE.Mesh(new THREE.TorusGeometry(340, 14, 4, 12), ringMat);
    this.root.add(this.outerRing);

    this.midRing = new THREE.Mesh(new THREE.TorusGeometry(265, 11, 4, 10), ringMat);
    this.midRing.rotation.x = Math.PI / 3;
    this.root.add(this.midRing);

    this.innerRing = new THREE.Mesh(new THREE.TorusGeometry(195, 9, 4, 8), ringMat);
    this.innerRing.rotation.y = Math.PI / 4;
    this.root.add(this.innerRing);

    // 2. Original Astral Prism Core (giant faceted golden-amber Octahedron — NOT an eye!)
    this.coreMat = new THREE.MeshBasicMaterial({
      color: 0xffb35c,
      fog: false,
    });
    this.coreMesh = new THREE.Mesh(new THREE.OctahedronGeometry(142, 0), this.coreMat);
    this.root.add(this.coreMesh);

    // Subtle geometric wireframe cage around the Prism Core
    const cageMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(158, 0),
      new THREE.MeshBasicMaterial({ color: 0x181a24, wireframe: true, fog: false })
    );
    this.coreMesh.add(cageMesh);

    // 3. Directional Hexagonal Focusing Aperture Assembly (aims the searchlight beam!)
    this.apertureGroup = new THREE.Group();
    this.root.add(this.apertureGroup);

    this.lensMat = new THREE.MeshBasicMaterial({
      color: 0xfff0c2,
      side: THREE.DoubleSide,
      fog: false,
    });
    // Hexagonal shutter frame facing +Z along the beam axis
    const shutterFrame = new THREE.Mesh(new THREE.RingGeometry(64, 118, 6), ringMat);
    shutterFrame.position.set(0, 0, 156);
    this.apertureGroup.add(shutterFrame);

    const lensCore = new THREE.Mesh(new THREE.CircleGeometry(56, 6), this.lensMat);
    lensCore.position.set(0, 0, 158);
    this.apertureGroup.add(lensCore);

    // 4. Smooth Fresnel Volumetric Searchlight Cone
    const baseLen = 100;
    const baseRadius = Math.tan(BEAM_HALF_ANGLE) * baseLen;
    const beamGeo = new THREE.ConeGeometry(baseRadius, baseLen, 32, 1, true);
    beamGeo.translate(0, -baseLen / 2, 0);
    beamGeo.rotateX(-Math.PI / 2);

    const uBeamColor = uniform(new THREE.Color(0xffb866));
    const uBeamOpacity = uniform(0.055);
    this.beamUniforms = {
      uColor: uBeamColor,
      uOpacity: uBeamOpacity,
    };

    const edge = pow(max(0.0, dot(normalView.normalize(), positionViewDirection.normalize())), 2.4);
    const baseFade = smoothstep(0.0, 0.24, uv().y);
    const apexFade = smoothstep(1.0, 0.88, uv().y);

    this.beamMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      side: THREE.FrontSide,
    });
    this.beamMat.colorNode = uBeamColor;
    this.beamMat.opacityNode = edge.mul(baseFade).mul(apexFade).mul(uBeamOpacity);
    this.beamMesh = new THREE.Mesh(beamGeo, this.beamMat);
    this.apertureGroup.add(this.beamMesh);

    this.scene.add(this.root);
  }

  _buildLights() {
    this.sunDirLight = new THREE.DirectionalLight(0xffa458, 1.55);
    this.sunDirLight.castShadow = true;
    this.sunDirLight.shadow.mapSize.width = 4096;
    this.sunDirLight.shadow.mapSize.height = 2048;
    // The light comes in almost level, so the map needs width, not height
    this.sunDirLight.shadow.camera.left = -SUN_SHADOW_REACH;
    this.sunDirLight.shadow.camera.right = SUN_SHADOW_REACH;
    this.sunDirLight.shadow.camera.top = 420;
    this.sunDirLight.shadow.camera.bottom = -420;
    this.sunDirLight.shadow.camera.near = 100;
    this.sunDirLight.shadow.camera.far = SUN_DISTANCE + 2400;
    this.sunDirLight.shadow.bias = -0.0003;
    this.sunDirLight.shadow.normalBias = 2.5; // Less, and flat tower decks shadow themselves in stripes that crawl as you walk

    this.sunDirLight.shadow.autoUpdate = false; // See _updateShadows

    this.sunTarget = new THREE.Object3D();
    this.scene.add(this.sunTarget);
    this.sunDirLight.target = this.sunTarget;
    this.scene.add(this.sunDirLight);

    this.focusLight = new THREE.SpotLight(
      0xffe0a3,
      155000,
      6400,
      BEAM_HALF_ANGLE * 1.12,
      0.26,
      0.84
    );
    this.focusLight.position.copy(EYE_POS);
    this.focusLight.castShadow = true;
    this.focusLight.shadow.mapSize.width = 2048;
    this.focusLight.shadow.mapSize.height = 2048;
    this.focusLight.shadow.camera.near = 280;
    this.focusLight.shadow.camera.far = 7800;
    this.focusLight.shadow.bias = -0.00015;
    this.focusLight.shadow.normalBias = 0.04;
    this.focusLight.shadow.focus = BEAM_SHADOW_MARGIN;
    this.focusLight.shadow.autoUpdate = false;
    this._shadowsOf = this._beamShadowOf = -1; // Terrain version in each shadow map
    this._sunDrawn = this._beamDrawn = -Infinity;
    this._sunAt = new THREE.Vector3(Infinity, 0, 0);
    this._beamShadowDir = new THREE.Vector3();

    this.focusTargetObj = new THREE.Object3D();
    this.focusTargetObj.position.copy(this.focusPos);
    this.scene.add(this.focusTargetObj);
    this.focusLight.target = this.focusTargetObj;
    this.scene.add(this.focusLight);
  }

  reset() {
    this.state = 'PATROL';
    this.exposure = 0;
    this.lockProgress = 0;
    this.isExposed = false;
    this.patrolIndex = 0;
    this.patrolWait = 0;
    this.searchTimer = 0;
    this.focusPos.set(-850, findTopSurfaceY(-850, -3200) + 2, -3200);
    this.currentDir.copy(this.focusPos).sub(EYE_POS).normalize();
    this.desiredDir.copy(this.currentDir);
    this.smoothBeamDist = EYE_POS.distanceTo(this.focusPos);
  }

  getSaveState() {
    return {
      state: this.state === 'LOCKED' ? 'PATROL' : this.state,
      exposure: Math.min(0.4, this.exposure),
      currentDir: [this.currentDir.x, this.currentDir.y, this.currentDir.z],
      desiredDir: [this.desiredDir.x, this.desiredDir.y, this.desiredDir.z],
      lastKnownPos: [this.lastKnownPos.x, this.lastKnownPos.y, this.lastKnownPos.z],
      searchCenter: [this.searchCenter.x, this.searchCenter.y, this.searchCenter.z],
      searchTimer: this.searchTimer,
      patrolIndex: this.patrolIndex,
      patrolWait: this.patrolWait,
      smoothBeamDist: this.smoothBeamDist,
    };
  }

  loadSaveState(data) {
    if (!data) return;
    this.state = data.state || 'PATROL';
    this.exposure = data.exposure ?? 0;
    this.lockProgress = 0;
    if (data.currentDir) this.currentDir.fromArray(data.currentDir).normalize();
    if (data.desiredDir) this.desiredDir.fromArray(data.desiredDir).normalize();
    if (data.lastKnownPos) this.lastKnownPos.fromArray(data.lastKnownPos);
    if (data.searchCenter) this.searchCenter.fromArray(data.searchCenter);
    this.searchTimer = data.searchTimer ?? 0;
    this.patrolIndex = data.patrolIndex ?? 0;
    this.patrolWait = data.patrolWait ?? 0;
    this.smoothBeamDist = data.smoothBeamDist ?? 4800;
  }

  /**
   * True 3D volumetric line-of-sight check: any overhang, sky-bridge, tunnel roof,
   * Swiss-cheese wall, mountain peak, Laser Tower, or Sanctum pylon blocks the Arbiter!
   */
  _checkLineOfSight(playerHeadPos) {
    const dir = this._tmpVec1.copy(playerHeadPos).sub(EYE_POS);
    const dist = dir.length();
    dir.divideScalar(dist);
    if (rockBetween(this.world.collision, EYE_POS, playerHeadPos, 260)) return false;

    // Also check nearby structures (Laser Towers & Sanctum obsidian pylons) for cover!
    const solids = this.world.getExtraSolidsNear(playerHeadPos.x, playerHeadPos.z, 45);
    if (solids.length > 0) {
      // Cast from player toward the Arbiter (short range covers any tower/pylon shading the player)
      const toEye = this._tmpVec2.copy(dir).negate();
      this._losRaycaster.set(playerHeadPos, toEye);
      this._losRaycaster.near = 0.25;
      this._losRaycaster.far = Math.min(dist - 10, 160);
      if (this._losRaycaster.intersectObjects(solids, false).length > 0) {
        return false;
      }
    }
    return true;
  }

  // Drawing the shadow maps costs over a third of the GPU's time, and nothing that casts a shadow moves. So they are
  // drawn again only when the player has moved on or the terrain mesh was replaced.
  _updateSun(playerPos, eyeToPlayerDir, elapsed) {
    const { version } = this.world.gpuTerrain;
    if (elapsed - this._sunDrawn < SHADOW_MAX_AGE && this._shadowsOf === version && this._sunAt.distanceToSquared(playerPos) < SUN_STEP * SUN_STEP) return;
    this._sunDrawn = elapsed;
    this._shadowsOf = version;
    this._sunAt.copy(playerPos);
    this.sunTarget.position.copy(playerPos);
    this.sunDirLight.position.copy(playerPos).addScaledVector(eyeToPlayerDir, -SUN_DISTANCE);
    this.sunDirLight.shadow.needsUpdate = true;
  }

  _updateBeamShadow(playerPos, elapsed) {
    if (Math.hypot(this.focusPos.x - playerPos.x, this.focusPos.z - playerPos.z) > SHADOW_ROCK_REACH) return;
    const { version } = this.world.gpuTerrain;
    const turned = this._beamShadowDir.angleTo(this.currentDir);
    if (elapsed - this._beamDrawn < SHADOW_MAX_AGE && this._beamShadowOf === version && turned < BEAM_HALF_ANGLE * (BEAM_SHADOW_MARGIN - 1) * 0.9) return;
    this._beamDrawn = elapsed;
    this._beamShadowOf = version;
    this._beamShadowDir.copy(this.currentDir);
    this.focusLight.shadow.needsUpdate = true;
  }

  _raycastFocusBeam() {
    const maxRange = 6400;
    const hitDist = raymarchWorldDensity(EYE_POS, this.currentDir, 280, maxRange, this._terrainHitPt);
    if (hitDist > 0) {
      this._beamHitPt.copy(this._terrainHitPt);
      return { point: this._beamHitPt, distance: hitDist };
    }
    const fallbackDist = 4800;
    this._beamHitPt.copy(EYE_POS).addScaledVector(this.currentDir, fallbackDist);
    this._beamHitPt.y = findTopSurfaceY(this._beamHitPt.x, this._beamHitPt.z) + 0.5;
    return {
      point: this._beamHitPt,
      distance: EYE_POS.distanceTo(this._beamHitPt),
    };
  }

  _rotateTowardDesired(dt, maxTurnRadPerSec) {
    const dot = Math.max(-1, Math.min(1, this.currentDir.dot(this.desiredDir)));
    const angle = Math.acos(dot);
    if (angle < 0.0004) {
      this.currentDir.copy(this.desiredDir);
      return 0;
    }
    const maxStep = maxTurnRadPerSec * dt;
    const t = Math.min(1, maxStep / angle);
    const sinA = Math.sin(angle);
    if (sinA < 0.0001) {
      this.currentDir.lerp(this.desiredDir, t).normalize();
    } else {
      const w1 = Math.sin((1 - t) * angle) / sinA;
      const w2 = Math.sin(t * angle) / sinA;
      this.currentDir.multiplyScalar(w1).addScaledVector(this.desiredDir, w2).normalize();
    }
    return angle;
  }

  update(dt, elapsed, player, callbacks) {
    // Counter-rotating celestial gyroscopic rings
    this.outerRing.rotation.z = elapsed * 0.04;
    this.outerRing.rotation.y = elapsed * 0.025;
    this.midRing.rotation.x = Math.PI / 3 + elapsed * 0.065;
    this.midRing.rotation.z = -elapsed * 0.05;
    this.innerRing.rotation.y = -elapsed * 0.09;
    this.innerRing.rotation.x = elapsed * 0.045;
    this.coreMesh.rotation.y = elapsed * 0.08;
    this.coreMesh.rotation.x = Math.sin(elapsed * 0.25) * 0.15;

    const eyeToPlayerDir = this._tmpVec2.copy(player.position).sub(EYE_POS);
    const horizDistToEye = Math.hypot(eyeToPlayerDir.x, eyeToPlayerDir.z);
    eyeToPlayerDir.normalize();
    this._updateSun(player.position, eyeToPlayerDir, elapsed);
    this.sunDirLight.intensity = Math.max(0.35, Math.min(1.65, 1.65 - (horizDistToEye / 20000) * 1.25));

    const focusNearEnough = horizDistToEye < 10500;
    this.focusLight.castShadow = focusNearEnough;
    this.focusLight.visible = focusNearEnough;

    const playerTarget = player.getVisibilityPoint();
    const dirToPlayer = this._tmpVec3.copy(playerTarget).sub(EYE_POS);
    const distToPlayer = dirToPlayer.length();
    dirToPlayer.divideScalar(distToPlayer);

    this.inReach = horizDistToEye <= WATCHER_REACH;
    this.isExposed = this.inReach && this._checkLineOfSight(playerTarget);
    this.angleToPlayer = Math.acos(Math.max(-1, Math.min(1, this.currentDir.dot(dirToPlayer))));

    const inDirectBeam = this.isExposed && this.angleToPlayer < BEAM_CATCH_ANGLE;

    if (inDirectBeam) {
      this.state = 'LOCKED';
      this.exposure = 1;
      this.lockProgress = Math.min(1, this.lockProgress + dt * 1.8);
      this.lastKnownPos.copy(playerTarget);
      if (this.lockProgress >= 1 && callbacks?.onCaught) callbacks.onCaught();
    } else {
      this.lockProgress = Math.max(0, this.lockProgress - dt * 2.5);
      if (this.isExposed) {
        const stanceMult = player.isCrouching
          ? player.isMoving ? 0.55 : 0.34
          : player.isSprinting ? 1.4
          : player.isMoving ? 1.0 : 0.72;
        const flashlightMult = player.flashlightOn ? 1.38 : 1.0;
        const angleFactor = 1.0 + 1.5 * Math.exp(-this.angleToPlayer * 2.5);
        const distFactor = 0.78 + 0.52 * Math.max(0, 1 - distToPlayer / 3200);
        this.exposure = Math.min(1, this.exposure + dt * 0.145 * stanceMult * flashlightMult * angleFactor * distFactor);

        if (this.exposure >= 1) {
          const wasPatrol = this.state === 'PATROL';
          this.state = 'TURNING';
          this.lastKnownPos.copy(playerTarget);
          this.searchTimer = 5.0;
          if (wasPatrol && callbacks?.onAlert) callbacks.onAlert();
        } else if (this.state === 'TURNING' || this.state === 'SEARCHING') {
          this.state = 'TURNING';
          this.lastKnownPos.copy(playerTarget);
          this.searchTimer = 5.0;
        }
      } else {
        this.exposure = Math.max(0, this.exposure - dt * 0.4);
      }
    }

    if (this.state === 'LOCKED') {
      this.desiredDir.copy(dirToPlayer);
      this._rotateTowardDesired(dt, 0.24);
      if (!inDirectBeam) {
        this.state = 'TURNING';
        this.searchTimer = 5.0;
      }
    } else if (this.state === 'TURNING') {
      this.desiredDir.copy(this.lastKnownPos).sub(EYE_POS).normalize();
      const rem = this._rotateTowardDesired(dt, 0.15);
      if (rem < 0.025) {
        this.state = 'SEARCHING';
        this.searchCenter.copy(this.lastKnownPos);
      }
    } else if (this.state === 'SEARCHING') {
      this.searchTimer -= dt;
      const target = this._tmpVec1.set(
        this.searchCenter.x + Math.cos(elapsed * 0.8) * 85,
        this.searchCenter.y,
        this.searchCenter.z + Math.sin(elapsed * 1.2) * 85
      );
      this.desiredDir.copy(target).sub(EYE_POS).normalize();
      this._rotateTowardDesired(dt, 0.12);
      if (this.searchTimer <= 0) this.state = 'PATROL';
    } else {
      const wp = this.patrolPoints[this.patrolIndex];
      this.desiredDir.copy(wp).sub(EYE_POS).normalize();
      const rem = this._rotateTowardDesired(dt, 0.075);
      if (rem < 0.025) {
        this.patrolWait += dt;
        if (this.patrolWait > 1.4) {
          this.patrolWait = 0;
          this.patrolIndex = (this.patrolIndex + 1) % this.patrolPoints.length;
        }
      }
    }

    // Throttle far-horizon Arbiter beam raymarch (> 9 km away) to every 4th frame for smoother FPS
    this._beamRayFrame++;
    let beamHit = this._cachedBeamHit;
    if (horizDistToEye < 9000 || this._beamRayFrame % 4 === 0) {
      beamHit = this._raycastFocusBeam();
      this._cachedBeamHit.point.copy(beamHit.point);
      this._cachedBeamHit.distance = beamHit.distance;
    }
    this.focusPos.copy(beamHit.point);
    this.beamDistToPlayer = Math.hypot(beamHit.point.x - player.position.x, beamHit.point.z - player.position.z);

    const lookTargetWorld = this._tmpVec1.copy(EYE_POS).addScaledVector(this.currentDir, 500);
    this.apertureGroup.lookAt(lookTargetWorld);

    this.smoothBeamDist += (beamHit.distance - this.smoothBeamDist) * Math.min(1, dt * 10);
    const beamScale = Math.max(1.0, (this.smoothBeamDist + 8) / 100);
    this.beamMesh.scale.set(beamScale, beamScale, beamScale);
    this.focusTargetObj.position.copy(beamHit.point);
    this._updateBeamShadow(player.position, elapsed);

    const isDanger = this.state === 'TURNING' || this.state === 'LOCKED';
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * (isDanger ? 9 : 2.2));

    if (this.state === 'LOCKED') {
      this.beamUniforms.uColor.value.setHex(0xff3311);
      this.beamUniforms.uOpacity.value = 0.14;
      this.focusLight.color.setHex(0xff5522);
      this.focusLight.intensity = 210000;
      this.coreMat.color.setHex(0xff4422);
      this.lensMat.color.setHex(0xffaa88);
    } else if (this.state === 'TURNING') {
      this.beamUniforms.uColor.value.setHex(0xff5a22);
      this.beamUniforms.uOpacity.value = 0.08 + pulse * 0.03;
      this.focusLight.color.setHex(0xff9248);
      this.focusLight.intensity = 170000 + pulse * 20000;
      this.coreMat.color.setHex(0xff7733);
      this.lensMat.color.setHex(0xffd2a0);
    } else if (this.state === 'SEARCHING') {
      this.beamUniforms.uColor.value.setHex(0xff9442);
      this.beamUniforms.uOpacity.value = 0.065;
      this.focusLight.color.setHex(0xffc270);
      this.focusLight.intensity = 160000;
      this.coreMat.color.setHex(0xff9c48);
      this.lensMat.color.setHex(0xffe6b8);
    } else {
      this.beamUniforms.uColor.value.setHex(0xffb866);
      this.beamUniforms.uOpacity.value = 0.055;
      this.focusLight.color.setHex(0xffe0a3);
      this.focusLight.intensity = 155000;
      this.coreMat.color.setHex(0xffb35c);
      this.lensMat.color.setHex(0xfff0c2);
    }
  }
}
