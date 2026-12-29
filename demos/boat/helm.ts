import { onChoice } from './choice';
import type { Controls } from './machinery';

type Command = 'forward' | 'back' | 'left' | 'right';

const KEYS: Readonly<Record<string, Command>> = {
  ArrowUp: 'forward',
  KeyW: 'forward',
  ArrowDown: 'back',
  KeyS: 'back',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
};

/** Share of the boat's normal thrust. */
const SPEEDS: Readonly<Record<string, number>> = { slow: 0.45, normal: 1, fast: 1.9 };
/** Share of the thrust that is left in reverse. */
const REVERSE = 0.7;

/** Seconds the engine and rudder take to follow a command. */
const RESPONSE = 0.35;

/**
 * Drives a boat with the keyboard or with `[data-command]` buttons, at a `[data-speed]`.
 *
 * It only works the engine and the rudder. How the boat moves is up to the water.
 */
export class Helm {
  /** Everything that is held down, by key code or pointer. */
  readonly #held = new Map<string, Command>();
  #controls: Controls | null = null;
  #speed = SPEEDS.normal!;
  #throttle = 0;
  #rudder = 0;

  constructor(buttons: Iterable<HTMLElement>, speedButtons: Iterable<HTMLElement>) {
    onChoice(speedButtons, (button) => (this.#speed = SPEEDS[button.dataset.speed!]!));
    addEventListener('keydown', (event) => this.#press(event));
    addEventListener('keyup', (event) => this.#held.delete(event.code));
    // Keys let go in another window are never reported here.
    addEventListener('blur', () => this.#held.clear());

    for (const button of buttons) {
      const command = button.dataset.command as Command;
      button.addEventListener('pointerdown', (event) => {
        button.setPointerCapture(event.pointerId);
        this.#held.set(`pointer ${event.pointerId}`, command);
      });
      button.addEventListener('lostpointercapture', (event) => {
        this.#held.delete(`pointer ${event.pointerId}`);
      });
      button.addEventListener('contextmenu', (event) => event.preventDefault());
    }
  }

  takeOver(controls: Controls): void {
    this.#controls = controls;
    this.#throttle = 0;
    this.#rudder = 0;
  }

  update(elapsed: number): void {
    if (!this.#controls || elapsed <= 0) return;
    const follow = 1 - Math.exp(-elapsed / RESPONSE);
    this.#throttle += (this.#axis('forward', 'back') - this.#throttle) * follow;
    this.#rudder += (this.#axis('left', 'right') - this.#rudder) * follow;
    const power = this.#throttle * this.#speed * (this.#throttle < 0 ? REVERSE : 1);
    this.#controls.set(power, this.#rudder);
  }

  #press(event: KeyboardEvent): void {
    const command = KEYS[event.code];
    if (!command || event.ctrlKey || event.metaKey || event.altKey) return;
    // Arrow keys still move a slider that has focus.
    if (event.target instanceof HTMLInputElement && event.code.startsWith('Arrow')) return;
    event.preventDefault();
    this.#held.set(event.code, command);
  }

  #axis(positive: Command, negative: Command): number {
    const commands = [...this.#held.values()];
    return Number(commands.includes(positive)) - Number(commands.includes(negative));
  }
}
