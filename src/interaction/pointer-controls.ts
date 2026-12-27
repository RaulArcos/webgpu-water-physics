import { hitsBox, pointAt, type Ray } from '../math/ray';
import { dot, scale, subtract, type Vec3 } from '../math/vec3';
import type { OrbitCamera } from '../rendering/orbit-camera';
import type { Stir } from '../simulation/fluid-simulation';

export interface InteractionOptions {
  /** Drag across the water to push it. */
  stir?: boolean;
  /** Drag outside the tank, or with the right button, to turn the camera. */
  orbit?: boolean;
}

/** Where the water is. */
export type Bounds = () => { readonly min: Vec3; readonly max: Vec3 };

const ORBIT_DEGREES_PER_PIXEL = 0.35;
/** Relative to the tank height. */
const STIR_RADIUS = 0.14;
/** m/s. Keeps a fast flick from throwing all the water out of view. */
const MAX_STIR_SPEED = 6;

interface Drag {
  readonly mode: 'stir' | 'orbit';
  readonly pointerId: number;
  x: number;
  y: number;
  /** Where the stir ray was last frame. */
  previousPoint: Vec3 | null;
}

/** Turns pointer drags into camera movement and stirring. */
export class PointerControls {
  readonly #canvas: HTMLCanvasElement;
  readonly #camera: OrbitCamera;
  readonly #bounds: Bounds;
  readonly #options: Required<InteractionOptions>;
  readonly #listeners = new AbortController();
  #drag: Drag | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    camera: OrbitCamera,
    bounds: Bounds,
    options: Required<InteractionOptions>,
  ) {
    this.#canvas = canvas;
    this.#camera = camera;
    this.#bounds = bounds;
    this.#options = options;
    if (!options.stir && !options.orbit) return;

    // Vertical swipes still scroll the page on touch screens.
    canvas.style.touchAction = 'pan-y';
    const { signal } = this.#listeners;
    canvas.addEventListener('pointerdown', (event) => this.#start(event), { signal });
    canvas.addEventListener('pointermove', (event) => this.#move(event), { signal });
    canvas.addEventListener('pointerup', (event) => this.#end(event), { signal });
    canvas.addEventListener('pointercancel', (event) => this.#end(event), { signal });
    if (options.orbit) {
      canvas.addEventListener('contextmenu', (event) => event.preventDefault(), { signal });
    }
  }

  /** The push to apply this frame, or null. Call once per frame. */
  stir(elapsed: number): Stir | null {
    const drag = this.#drag;
    if (drag?.mode !== 'stir' || elapsed <= 0) return null;

    const ray = this.#rayAt(drag.x, drag.y);
    const { target, position, forward } = this.#cameraPlane();
    // Follow the pointer on the plane that faces the camera through the middle of the tank.
    const distance = dot(subtract(target, position), forward) / dot(ray.direction, forward);
    const point = pointAt(ray, distance);
    const velocity = scale(subtract(point, drag.previousPoint ?? point), 1 / elapsed);
    drag.previousPoint = point;

    const speed = Math.sqrt(dot(velocity, velocity));
    const { min, max } = this.#bounds();
    return {
      ...ray,
      velocity: speed > MAX_STIR_SPEED ? scale(velocity, MAX_STIR_SPEED / speed) : velocity,
      radius: (max[1] - min[1]) * STIR_RADIUS,
    };
  }

  destroy(): void {
    this.#listeners.abort();
    this.#drag = null;
  }

  #start(event: PointerEvent): void {
    if (this.#drag) return;
    const { min, max } = this.#bounds();
    const onTank = hitsBox(this.#rayAt(event.clientX, event.clientY), min, max);
    const mode = this.#options.stir && onTank && event.button === 0 ? 'stir' : 'orbit';
    if (mode === 'orbit' && !this.#options.orbit) return;

    this.#drag = {
      mode,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      previousPoint: null,
    };
    this.#canvas.setPointerCapture(event.pointerId);
  }

  #move(event: PointerEvent): void {
    const drag = this.#drag;
    if (drag?.pointerId !== event.pointerId) return;
    if (drag.mode === 'orbit') {
      this.#camera.azimuth -= (event.clientX - drag.x) * ORBIT_DEGREES_PER_PIXEL;
      this.#camera.elevation += (event.clientY - drag.y) * ORBIT_DEGREES_PER_PIXEL;
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
  }

  #end(event: PointerEvent): void {
    if (this.#drag?.pointerId === event.pointerId) this.#drag = null;
  }

  #cameraPlane() {
    const { position, forward } = this.#camera.frame(this.#aspect());
    return { position, forward, target: this.#camera.target };
  }

  #rayAt(clientX: number, clientY: number): Ray {
    const bounds = this.#canvas.getBoundingClientRect();
    const x = ((clientX - bounds.left) / bounds.width) * 2 - 1;
    const y = 1 - ((clientY - bounds.top) / bounds.height) * 2;
    return this.#camera.ray(x, y, this.#aspect());
  }

  #aspect(): number {
    return this.#canvas.clientWidth / this.#canvas.clientHeight;
  }
}
