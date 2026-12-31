export {
  createWater,
  type DetailArea,
  type FrameCallback,
  type Water,
  type WaterOptions,
} from './water';
export { WaterError, type WaterErrorCode } from './errors';
export type {
  AttachedExtension,
  Backdrop,
  ExtensionFrame,
  WaterExtension,
  WaterHost,
} from './extension';
export type { InteractionOptions } from './interaction/pointer-controls';
export { rotateVector, rotationAround, type Quaternion } from './math/quaternion';
export type { Vec3 } from './math/vec3';
export { resolvePerformance } from './performance';
export type {
  LivePerformanceOptions,
  PerformanceOptions,
  PerformancePreset,
  ResolvedPerformance,
} from './performance';
export type { AppearanceOptions } from './rendering/appearance';
export type { CameraFrame, CameraOptions, Eye, OrbitCamera } from './rendering/orbit-camera';
export type {
  BoatCollider,
  BoatModel,
  BoxCollider,
  BucketCollider,
  Collider,
  Fin,
  Propeller,
  SphereCollider,
} from './simulation/collider';
export type { Quality, TankSize } from './simulation/config';
export type { Emitter } from './simulation/emitter';
export type { Stir } from './simulation/fluid-simulation';
export type { Motion, Pose } from './simulation/pose';
export type { Box } from './simulation/seeding';
export type { Seabed } from './simulation/seabed';
export type { Swell } from './simulation/swell';
