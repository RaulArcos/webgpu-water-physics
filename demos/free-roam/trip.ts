import type { Vec3 } from 'webgpu-water-physics';
import { element } from '../shared/elements';

/** Seconds between updates. */
const INTERVAL = 0.5;

/** Shows how far and how fast the boat is going. */
export class Trip {
  readonly root = element('dl', { className: 'trip' });
  readonly #distance = this.#addRow('From the start');
  readonly #speed = this.#addRow('Speed');
  #seconds = 0;
  #last: Vec3 = [0, 0, 0];

  update([x, y, z]: Vec3, elapsed: number): void {
    this.#seconds += elapsed;
    if (this.#seconds < INTERVAL) return;
    const speed = Math.hypot(x - this.#last[0], z - this.#last[2]) / this.#seconds;
    this.#last = [x, y, z];
    this.#seconds = 0;
    const distance = Math.hypot(x, z);
    this.#distance.textContent =
      distance < 1000 ? `${Math.round(distance)} m` : `${(distance / 1000).toFixed(2)} km`;
    this.#speed.textContent = `${speed.toFixed(1)} m/s`;
  }

  #addRow(name: string): HTMLElement {
    const value = element('dd', { textContent: '…' });
    this.root.append(element('dt', { textContent: name }), value);
    return value;
  }
}
