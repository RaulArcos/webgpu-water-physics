import type { Vec3 } from './math/vec3';
import type { CameraFrame } from './rendering/orbit-camera';
import type { Collider } from './simulation/collider';
import type { TankSize } from './simulation/config';
import type { Stir } from './simulation/fluid-simulation';

/**
 * Another simulation that shares the tank with the water, such as the sand of
 * webgpu-solids-physics. Pass it to `createWater` in `extensions`.
 */
export interface WaterExtension {
  /** Called once, before the first frame. */
  attach(host: WaterHost): AttachedExtension;
}

/** What the water shares. Buffers are in solver units: cells, substeps and water particles. */
export interface WaterHost {
  readonly device: GPUDevice;
  readonly tank: TankSize;
  /** World position of the tank corner with the lowest coordinates. */
  readonly tankOrigin: Vec3;
  /** Metres. */
  readonly cellSize: number;
  /** Seconds in one substep. */
  readonly timeStep: number;
  readonly gridSize: Vec3;
  readonly isLooped: boolean;
  /**
   * The grid is then a window that moves through an endless sea, see `ExtensionFrame.gridStart`. Its
   * size is a multiple of 4 cells, and it moves by multiples of 4. What is in the colliders' buffer
   * counts from a corner that moves too, see `driftCells`.
   */
  readonly isEndless: boolean;
  /** m/s² */
  readonly gravity: Vec3;
  /** One vec4f per cell: velocity in xyz and mass in w. Particles read it after each `substep`. */
  readonly gridBuffer: GPUBuffer;
  readonly colliderBuffer: GPUBuffer;
  /** Momentum for floating solids. Add to it during `substep`. */
  readonly reactionBuffer: GPUBuffer;
  /** WGSL for the colliders: `Collider`, `loadCollider`, `colliderSurface`, `MAX_COLLIDERS`. */
  readonly colliderWgsl: string;
  /** WGSL for `Reaction` and `REACTION_SCALE`. */
  readonly reactionWgsl: string;
  /** The land in an endless sea, for extensions that change it. Null without a `seabed`. */
  readonly seabed: SeabedPicture | null;
}

/** A picture of the land, seen from above. */
export interface SeabedPicture {
  /**
   * Height in metres above the floor in red, and share of the swell in green. `rg32float`, and can be
   * written to by shaders.
   */
  readonly texture: GPUTexture;
  /** World position of the corner of the first pixel. */
  readonly corner: readonly [x: number, z: number];
  /** Metres that a pixel covers. */
  readonly pixel: number;
  /** Call it after writing to the texture, in the same `beginFrame`. */
  readonly changed: () => void;
}

export interface ExtensionFrame {
  /** Seconds since the last frame. */
  readonly elapsed: number;
  readonly substeps: number;
  readonly gravity: Vec3;
  readonly stir: Stir | null;
  readonly colliders: readonly Collider[];
  /** The collider in each slot of `colliderBuffer`. */
  readonly slots: readonly (Collider | null)[];
  /**
   * The lowest cell of the grid along x and z, counted from `tankOrigin`. A cell is stored at its
   * place modulo the size of the grid.
   */
  readonly gridStart: readonly [x: number, z: number];
  /** How many cells the corner of the tank has moved from `tankOrigin`. */
  readonly driftCells: readonly [x: number, z: number];
}

/** An image of solid things that the water lies on or in front of. */
export interface Backdrop {
  /** Linear colors. Alpha is 1 where there is something and 0 elsewhere. */
  readonly color: GPUTextureView;
  /** Metres from the camera along the ray of each pixel. */
  readonly distance: GPUTextureView;
}

/** All methods run inside the frame of the water, in the order they are listed here. */
export interface AttachedExtension {
  /** Until when the first frame has to wait, for example for shaders that are still compiling. */
  readonly ready?: Promise<unknown>;
  /** Before the substeps. Record copies and passes of its own here. */
  beginFrame(encoder: GPUCommandEncoder, frame: ExtensionFrame): void;
  /** Once per substep, after the forces on the water grid and before its particles move. */
  substep(pass: GPUComputePassEncoder): void;
  /**
   * Returns the same textures for as long as the size stays the same. `ahead` is how many substeps
   * after the last one the picture is for.
   */
  render(
    encoder: GPUCommandEncoder,
    camera: CameraFrame,
    size: { readonly width: number; readonly height: number },
    ahead: number,
  ): Backdrop;
  /** Whether water should leave this place free when it is poured into the tank. */
  occupies(x: number, y: number, z: number): boolean;
  /** Back to the start, together with the water. */
  reset(): void;
  destroy(): void;
}
