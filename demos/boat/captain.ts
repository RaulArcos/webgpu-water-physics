import { rotateVector, type BoatCollider, type Vec3, type Water } from 'webgpu-water-physics';
import { BOATS, createBoat } from './boats';
import { onChoice } from './choice';
import { Helm } from './helm';
import { installMachinery } from './machinery';

/** Seconds the camera trails behind the boat. */
const CAMERA_LAG = 0.4;
/** Metres. From further away, the camera jumps to the boat. */
const LONGEST_PAN = 20;

/** The boat that the visitor picks and drives, with the buttons in controls.html. */
export class Captain {
  readonly #helm: Helm;
  #type = BOATS.workboat!;
  #water: Water | null = null;
  #waterDepth = 0;
  #lastTime = 0;
  #boat = createBoat(this.#type, [0, 0, 0]);

  constructor(root: ParentNode) {
    const buttons = (name: string) => root.querySelectorAll<HTMLElement>(`[data-${name}]`);
    this.#helm = new Helm(buttons('command'), buttons('speed'));
    onChoice(buttons('boat'), (button) => {
      this.#type = BOATS[button.dataset.boat!]!;
      this.#swapBoat();
    });
  }

  get boat(): BoatCollider {
    return this.#boat;
  }

  /** Puts the boat in the middle of new water. */
  board(water: Water, waterDepth: number): void {
    this.#water = water;
    this.#lastTime = water.time;
    this.#waterDepth = waterDepth;
    this.#boat = createBoat(this.#type, [0, waterDepth, 0]);
    water.colliders.push(this.#boat);
    this.#helm.takeOver(installMachinery(this.#boat, this.#type));
  }

  /** Call every frame. */
  update(): void {
    if (!this.#water) return;
    // On a slow device the water runs slower than the clock, and so should the engine.
    const { time } = this.#water;
    this.#helm.update(time - this.#lastTime);
    this.#lastTime = time;
    const [x, , z] = this.#water.poseOf(this.#boat).position;
    this.#water.detailCenter = [x, z];
  }

  /** Moves the camera after the boat. */
  follow(water: Water, elapsed: number): void {
    const { camera } = water;
    const [boatX, , boatZ] = water.poseOf(this.#boat).position;
    const [x, y, z] = camera.target;
    const isFar = Math.hypot(boatX - x, boatZ - z) > LONGEST_PAN;
    const share = isFar ? 1 : 1 - Math.exp(-elapsed / CAMERA_LAG);
    camera.target = [
      x + (boatX - x) * share,
      y, // Steady, so the waves are easy to see.
      z + (boatZ - z) * share,
    ];
  }

  /** Swaps the boat in the running simulation. */
  #swapBoat(): void {
    if (!this.#water) return;
    const { colliders } = this.#water;
    const [x, , z] = this.#boat.position;
    const position: Vec3 = [x, this.#waterDepth, z];
    const next = createBoat(this.#type, position, headingOf(this.#boat));
    colliders.splice(colliders.indexOf(this.#boat), 1, next);
    this.#boat = next;
    this.#helm.takeOver(installMachinery(next, this.#type));
  }
}

/** Radians, seen from above. 0 is +x, and growing turns left. */
function headingOf({ rotation = [0, 0, 0, 1] }: BoatCollider): number {
  const [x, , z] = rotateVector(rotation, [1, 0, 0]);
  return Math.atan2(-z, x);
}
