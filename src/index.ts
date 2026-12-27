export {
  createWater,
  type DetailArea,
  type FrameCallback,
  type Water,
  type WaterOptions,
} from './water';
export { WaterError, type WaterErrorCode } from './errors';
export type { InteractionOptions } from './interaction/pointer-controls';
export { rotateVector, rotationAround, type Quaternion } from './math/quaternion';
export type { Vec3 } from './math/vec3';
export type {
  LivePerformanceOptions,
  PerformanceOptions,
  PerformancePreset,
  ResolvedPerformance,
} from './performance';
export type { AppearanceOptions } from './rendering/appearance';
export type { CameraOptions, OrbitCamera } from './rendering/orbit-camera';
export type {
  BoatCollider,
  BoatModel,
  BoxCollider,
  Collider,
  SphereCollider,
} from './simulation/collider';
export type { Quality, TankSize } from './simulation/config';
export type { Emitter } from './simulation/emitter';
export type { Box } from './simulation/seeding';
export type { Swell } from './simulation/swell';
