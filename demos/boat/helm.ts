import type { BoatCollider } from 'webgpu-water-physics';
import { BOATS, type BoatType } from './boats';
import { onChoice } from './choice';
import { BoatMotion } from './motion';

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
const REVERSE = 0.5;

// These three are for the workboat. Other boats get more or less, depending on their weight.
/** Newton metres for every radian per second that the turn is off. */
const RUDDER = 160;
/** Newton metres for every radian per second, to make up for the drag of the water. */
const TURN_DRAG = 60;
/** Newtons for every m/s of sliding sideways. A keel, so the boat goes where it points. */
const KEEL = 250;

/** Seconds the engine and rudder take to follow a command. */
const RESPONSE = 0.35;

/** Drives a boat with the keyboard or with `[data-command]` buttons, at a `[data-speed]`. */
export class Helm {
  /** Everything that is held down, by key code or pointer. */
  readonly #held = new Map<string, Command>();
  #boat: BoatCollider | null = null;
  #motion = new BoatMotion();
  #type = BOATS.workboat!;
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

  /** Radians, seen from above. */
  get heading(): number {
    return this.#motion.heading;
  }

  takeOver(boat: BoatCollider, type: BoatType): void {
    this.#boat = boat;
    this.#type = type;
    this.#throttle = 0;
    this.#rudder = 0;
    this.#motion = new BoatMotion();
  }

  update(elapsed: number): void {
    if (!this.#boat || elapsed <= 0) return;
    const follow = 1 - Math.exp(-elapsed / RESPONSE);
    this.#throttle += (this.#axis('forward', 'back') - this.#throttle) * follow;
    this.#rudder += (this.#axis('left', 'right') - this.#rudder) * follow;

    this.#motion.update(this.#boat, elapsed);
    const { heading, turnRate, sideSpeed } = this.#motion;
    const isReversing = this.#throttle < -0.1;
    const thrust = this.#throttle * this.#speed * this.#type.thrust * (isReversing ? REVERSE : 1);
    const keel = -sideSpeed * KEEL * relativeMass(this.#type);
    const ahead = [Math.cos(heading), -Math.sin(heading)] as const;
    const left = [-Math.sin(heading), -Math.cos(heading)] as const;
    this.#boat.force = [ahead[0] * thrust + left[0] * keel, 0, ahead[1] * thrust + left[1] * keel];

    const wantedTurn = this.#rudder * this.#type.turnRate * (isReversing ? -1 : 1);
    const torque = wantedTurn * TURN_DRAG + (wantedTurn - turnRate) * RUDDER;
    this.#boat.torque = [0, torque * relativeInertia(this.#type), 0];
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

/** Compared with the workboat. */
function relativeMass(type: BoatType): number {
  const mass = ({ size: [x, y, z], density }: BoatType) => x * y * z * density;
  return mass(type) / mass(BOATS.workboat!);
}

/** How hard it is to turn, compared with the workboat. */
function relativeInertia(type: BoatType): number {
  const spread = ({ size: [x, , z] }: BoatType) => x * x + z * z;
  return (relativeMass(type) * spread(type)) / spread(BOATS.workboat!);
}
