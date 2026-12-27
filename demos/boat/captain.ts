import type { BoatCollider, Vec3, Water } from 'webgpu-water-physics';
import { BOATS, createBoat } from './boats';
import { onChoice } from './choice';
import { Helm } from './helm';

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
  #density = 1;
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

  /** Puts the boat in the middle of new water. `density` multiplies that of every boat. */
  board(water: Water, waterDepth: number, density = 1): void {
    this.#water = water;
    this.#density = density;
    this.#waterDepth = waterDepth;
    this.#boat = this.#build([0, waterDepth, 0]);
    water.colliders.push(this.#boat);
    this.#helm.takeOver(this.#boat, this.#type);
  }

  /** Call every frame. */
  update(elapsed: number): void {
    this.#helm.update(elapsed);
    const [x, , z] = this.#boat.position;
    if (this.#water) this.#water.detailCenter = [x, z];
  }

  /** Moves the camera after the boat. */
  follow({ camera }: Water, elapsed: number): void {
    const [boatX, , boatZ] = this.#boat.position;
    const [x, y, z] = camera.target;
    const isFar = Math.hypot(boatX - x, boatZ - z) > LONGEST_PAN;
    const share = isFar ? 1 : 1 - Math.exp(-elapsed / CAMERA_LAG);
    camera.target = [
      x + (boatX - x) * share,
      y, // Steady, so the waves are easy to see.
      z + (boatZ - z) * share,
    ];
  }

  #build(position: Vec3, heading = 0): BoatCollider {
    const { density } = this.#type;
    return createBoat({ ...this.#type, density: density * this.#density }, position, heading);
  }

  /** Swaps the boat in the running simulation. */
  #swapBoat(): void {
    if (!this.#water) return;
    const { colliders } = this.#water;
    const [x, , z] = this.#boat.position;
    const position: Vec3 = [x, this.#waterDepth, z];
    const next = this.#build(position, this.#helm.heading);
    colliders.splice(colliders.indexOf(this.#boat), 1, next);
    this.#boat = next;
    this.#helm.takeOver(next, this.#type);
  }
}
