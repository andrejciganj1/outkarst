import { SANCTUM_X, SANCTUM_Z } from './terrainMath.js';

// What the Arbiter can see, without three.js, so that the shadow map worker can use it too
export const EYE = { x: SANCTUM_X, y: 1920, z: SANCTUM_Z };

// How far away it can see the player, in metres along the ground, however high they stand: up to where the spires begin.
// That border wanders between 8.6 and 9.2 km.
export const REACH = 8850;
