import * as THREE from 'three';
import { sampleDensity, WORLD_MIN_Y, WORLD_MAX_Y } from './density.js';

// 12 edges of a unit voxel cube (pairs of corner indices 0..7)
// Corner index bit layout: x = bit 0, y = bit 1, z = bit 2
const CUBE_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7], // X edges
  [0, 2], [1, 3], [4, 6], [5, 7], // Y edges
  [0, 4], [1, 5], [2, 6], [3, 7], // Z edges
];

const CORNER_OFFSETS = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];

/**
 * Builds a single seamless 3D volumetric terrain chunk using Naive Surface Nets.
 * Produces clean, crisp flat-shaded polygonal quads with elevation & slope vertex coloring!
 */
export function buildSurfaceNetsChunk(cx, cz, cellsXZ, cellsY, voxelSize, cfg) {
  const sx = cellsXZ + 2; // +1 boundary pad on far side so neighbor quads stitch seamlessly
  const sy = cellsY + 2;
  const sz = cellsXZ + 2;

  const originX = cx * cellsXZ * voxelSize;
  const originY = WORLD_MIN_Y;
  const originZ = cz * cellsXZ * voxelSize;

  // 1. Sample 3D density grid for this chunk
  const grid = new Float32Array(sx * sy * sz);
  const strideZ = sx * sy;
  const strideY = sx;

  for (let iz = 0; iz < sz; iz++) {
    const wz = originZ + (iz - 1) * voxelSize;
    const zOff = iz * strideZ;
    for (let iy = 0; iy < sy; iy++) {
      const wy = originY + (iy - 1) * voxelSize;
      const yzOff = zOff + iy * strideY;
      for (let ix = 0; ix < sx; ix++) {
        const wx = originX + (ix - 1) * voxelSize;
        grid[yzOff + ix] = sampleDensity(wx, wy, wz, cfg);
      }
    }
  }

  // 2. Compute one vertex inside every sign-changing cell (dual of the voxel grid)
  const cellCountX = sx - 1;
  const cellCountY = sy - 1;
  const cellCountZ = sz - 1;
  const vertIndex = new Int32Array(cellCountX * cellCountY * cellCountZ).fill(-1);
  const cStrideZ = cellCountX * cellCountY;
  const cStrideY = cellCountX;

  const verts = []; // flat [x, y, z, ...]
  const cornerVals = new Float32Array(8);

  for (let iz = 0; iz < cellCountZ; iz++) {
    const zOff = iz * strideZ;
    const czOff = iz * cStrideZ;
    for (let iy = 0; iy < cellCountY; iy++) {
      const yzOff = zOff + iy * strideY;
      const cyzOff = czOff + iy * cStrideY;
      for (let ix = 0; ix < cellCountX; ix++) {
        const idx = yzOff + ix;
        const v0 = grid[idx];
        const v1 = grid[idx + 1];
        const v2 = grid[idx + strideY];
        const v3 = grid[idx + strideY + 1];
        const v4 = grid[idx + strideZ];
        const v5 = grid[idx + strideZ + 1];
        const v6 = grid[idx + strideZ + strideY];
        const v7 = grid[idx + strideZ + strideY + 1];

        let mask = 0;
        if (v0 > 0) mask |= 1;
        if (v1 > 0) mask |= 2;
        if (v2 > 0) mask |= 4;
        if (v3 > 0) mask |= 8;
        if (v4 > 0) mask |= 16;
        if (v5 > 0) mask |= 32;
        if (v6 > 0) mask |= 64;
        if (v7 > 0) mask |= 128;

        if (mask === 0 || mask === 255) continue;

        cornerVals[0] = v0; cornerVals[1] = v1; cornerVals[2] = v2; cornerVals[3] = v3;
        cornerVals[4] = v4; cornerVals[5] = v5; cornerVals[6] = v6; cornerVals[7] = v7;

        let sumX = 0, sumY = 0, sumZ = 0, crossings = 0;
        for (let e = 0; e < 12; e++) {
          const a = CUBE_EDGES[e][0];
          const b = CUBE_EDGES[e][1];
          const va = cornerVals[a];
          const vb = cornerVals[b];
          if ((va > 0) === (vb > 0)) continue;

          const t = va / (va - vb);
          const ca = CORNER_OFFSETS[a];
          const cb = CORNER_OFFSETS[b];
          sumX += ca[0] + (cb[0] - ca[0]) * t;
          sumY += ca[1] + (cb[1] - ca[1]) * t;
          sumZ += ca[2] + (cb[2] - ca[2]) * t;
          crossings++;
        }

        if (crossings > 0) {
          const invC = 1 / crossings;
          vertIndex[cyzOff + ix] = verts.length / 3;
          verts.push(
            originX + (ix - 1 + sumX * invC) * voxelSize,
            originY + (iy - 1 + sumY * invC) * voxelSize,
            originZ + (iz - 1 + sumZ * invC) * voxelSize
          );
        }
      }
    }
  }

  if (verts.length === 0) return null;

  // 3. Emit quads across every interior sign-changing voxel edge (1..cellsXZ)
  const positions = [];
  const colors = [];

  const cFloor = new THREE.Color(0x9ea8b8);  // Walkable flat ledges / platforms (crisp light slate)
  const cWall = new THREE.Color(0x525a6b);   // Vertical cliff walls
  const cUnder = new THREE.Color(0x282d3a);  // Overhanging cave ceilings
  const cWarm = new THREE.Color(0xb88664);   // High altitude sunlit sandstone/ochre tint
  const cDeep = new THREE.Color(0x2b3c46);   // Deep underground labyrinth tint
  const tmpCol = new THREE.Color();

  const emitTri = (i0, i1, i2) => {
    const ax = verts[i0 * 3], ay = verts[i0 * 3 + 1], az = verts[i0 * 3 + 2];
    const bx = verts[i1 * 3], by = verts[i1 * 3 + 1], bz = verts[i1 * 3 + 2];
    const cxP = verts[i2 * 3], cyP = verts[i2 * 3 + 1], czP = verts[i2 * 3 + 2];

    // Flat face normal for crisp slope-based coloring (makes walkable ledges & overhangs pop!)
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cxP - ax, e2y = cyP - ay, e2z = czP - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    const nY = ny / len;

    const avgY = (ay + by + cyP) / 3;
    const yNorm = Math.max(0, Math.min(1, avgY / WORLD_MAX_Y));

    if (nY > 0.55) {
      // Walkable top surface!
      tmpCol.lerpColors(cDeep, cFloor, Math.min(1, yNorm * 1.4 + 0.25));
      tmpCol.lerp(cWarm, yNorm * 0.45);
    } else if (nY < -0.35) {
      // Overhanging cave ceiling
      tmpCol.copy(cUnder);
    } else {
      // Sheer vertical cliff wall with subtle height strata
      const strata = 0.88 + 0.14 * Math.sin(avgY * 0.22);
      tmpCol.lerpColors(cDeep, cWall, yNorm).multiplyScalar(strata);
    }

    positions.push(ax, ay, az, bx, by, bz, cxP, cyP, czP);
    colors.push(
      tmpCol.r, tmpCol.g, tmpCol.b,
      tmpCol.r, tmpCol.g, tmpCol.b,
      tmpCol.r, tmpCol.g, tmpCol.b
    );
  };

  const emitQuad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (!flip) {
      emitTri(a, b, c);
      emitTri(a, c, d);
    } else {
      emitTri(a, c, b);
      emitTri(a, d, c);
    }
  };

  for (let iz = 1; iz <= cellsXZ; iz++) {
    for (let iy = 1; iy <= cellsY; iy++) {
      for (let ix = 1; ix <= cellsXZ; ix++) {
        const gIdx = iz * strideZ + iy * strideY + ix;
        const solid0 = grid[gIdx] > 0;

        // X-axis edge: (ix, iy, iz) -> (ix+1, iy, iz)
        const solidX = grid[gIdx + 1] > 0;
        if (solid0 !== solidX) {
          const v00 = vertIndex[(iz - 1) * cStrideZ + (iy - 1) * cStrideY + ix];
          const v10 = vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + ix];
          const v11 = vertIndex[iz * cStrideZ + iy * cStrideY + ix];
          const v01 = vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + ix];
          emitQuad(v00, v10, v11, v01, !solid0);
        }

        // Y-axis edge: (ix, iy, iz) -> (ix, iy+1, iz)
        const solidY = grid[gIdx + strideY] > 0;
        if (solid0 !== solidY) {
          const v00 = vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + (ix - 1)];
          const v01 = vertIndex[iz * cStrideZ + iy * cStrideY + (ix - 1)];
          const v11 = vertIndex[iz * cStrideZ + iy * cStrideY + ix];
          const v10 = vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + ix];
          emitQuad(v00, v01, v11, v10, !solid0);
        }

        // Z-axis edge: (ix, iy, iz) -> (ix, iy, iz+1)
        const solidZ = grid[gIdx + strideZ] > 0;
        if (solid0 !== solidZ) {
          const v00 = vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + (ix - 1)];
          const v10 = vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + ix];
          const v11 = vertIndex[iz * cStrideZ + iy * cStrideY + ix];
          const v01 = vertIndex[iz * cStrideZ + iy * cStrideY + (ix - 1)];
          emitQuad(v00, v10, v11, v01, !solid0);
        }
      }
    }
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}
