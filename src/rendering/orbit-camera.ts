import { lookAt, perspective, type Mat4 } from '../math/mat4';
import type { Ray } from '../math/ray';
import { add, cross, dot, length, normalize, scale, subtract, type Vec3 } from '../math/vec3';

export interface CameraOptions {
  /** Angle around the tank in degrees. 0 looks at the front. */
  azimuth?: number;
  /** Angle above the floor in degrees. */
  elevation?: number;
  /** Multiplies the distance that fits the whole tank in view. */
  zoom?: number;
}

export interface CameraRange {
  /** Metres that can be seen beyond the target. Without it, just enough for the box. */
  readonly viewDistance?: number;
}

/** Everything the renderer needs to know about the camera for one frame. */
export interface CameraFrame {
  readonly position: Vec3;
  readonly view: Mat4;
  readonly projection: Mat4;
  readonly forward: Vec3;
  /** From the centre of the image to its right and top edges, one unit in front of the camera. */
  readonly right: Vec3;
  readonly up: Vec3;
}

const FIELD_OF_VIEW = (30 * Math.PI) / 180;
const MIN_ELEVATION = 2;
const MAX_ELEVATION = 88;
const RADIANS = Math.PI / 180;

/** Space left around the subject. */
const MARGIN = 1.06;

/** Circles around a box and keeps all of it in frame at any angle and aspect ratio. */
export class OrbitCamera {
  azimuth: number;
  zoom: number;
  #elevation: number;

  /** The point the camera looks at. Starts at the centre of the tank. Move it to follow something. */
  target: Vec3;
  readonly #center: Vec3;
  /** Half the size of the box. */
  readonly #extent: Vec3;
  readonly #viewDistance: number | undefined;

  constructor(min: Vec3, max: Vec3, options: CameraOptions = {}, range: CameraRange = {}) {
    this.#viewDistance = range.viewDistance;
    this.#center = scale(add(min, max), 0.5);
    this.target = this.#center;
    this.#extent = scale(subtract(max, min), 0.5);
    this.azimuth = options.azimuth ?? 28;
    this.zoom = options.zoom ?? 1;
    this.#elevation = 0;
    this.elevation = options.elevation ?? 22;
  }

  get elevation(): number {
    return this.#elevation;
  }

  set elevation(degrees: number) {
    this.#elevation = Math.min(Math.max(degrees, MIN_ELEVATION), MAX_ELEVATION);
  }

  /** Positions in the result count from `origin`. */
  frame(aspect: number, origin: Vec3 = [0, 0, 0]): CameraFrame {
    const halfHeight = Math.tan(FIELD_OF_VIEW / 2);
    const halfWidth = halfHeight * aspect;

    const azimuth = this.azimuth * RADIANS;
    const elevation = this.#elevation * RADIANS;
    const forward: Vec3 = [
      -Math.sin(azimuth) * Math.cos(elevation),
      -Math.sin(elevation),
      -Math.cos(azimuth) * Math.cos(elevation),
    ];
    const right = normalize(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);

    const fit = this.#fitDistance(forward, right, up, halfWidth, halfHeight);
    const distance = (fit * MARGIN) / this.zoom;
    const target = subtract(this.target, origin);
    const position = subtract(target, scale(forward, distance));
    const reach =
      this.#viewDistance ??
      length(this.#extent) * 1.5 + length(subtract(this.target, this.#center));
    const near = Math.max(distance - reach, distance * 0.01);

    return {
      position,
      forward,
      right: scale(right, halfWidth),
      up: scale(up, halfHeight),
      view: lookAt(position, target),
      projection: perspective(FIELD_OF_VIEW, aspect, near, distance + reach),
    };
  }

  /** Shortest distance at which every corner of the box is in view. */
  #fitDistance(
    forward: Vec3,
    right: Vec3,
    up: Vec3,
    halfWidth: number,
    halfHeight: number,
  ): number {
    const [ex, ey, ez] = this.#extent;
    let distance = 0;
    for (const x of [-ex, ex]) {
      for (const y of [-ey, ey]) {
        for (const z of [-ez, ez]) {
          const corner: Vec3 = [x, y, z];
          const sideways = Math.abs(dot(corner, right)) / halfWidth;
          const vertical = Math.abs(dot(corner, up)) / halfHeight;
          distance = Math.max(distance, Math.max(sideways, vertical) - dot(corner, forward));
        }
      }
    }
    return distance;
  }

  /** Ray through a point on screen. `x` and `y` go from -1 to 1, with y up. */
  ray(x: number, y: number, aspect: number): Ray {
    const { position, forward, right, up } = this.frame(aspect);
    return {
      origin: position,
      direction: normalize(add(forward, add(scale(right, x), scale(up, y)))),
    };
  }
}
