import type { SimulationConfig } from './config';

/** Where the grid is in the tank. Usually it covers all of it. */
export interface GridWindow {
  /** The lowest cell of the tank that is inside. */
  readonly origin: readonly [x: number, y: number, z: number];
  /** 1 where there is sea behind a side of the window, or 0 for a wall. In order -x, -z, +x, +z. */
  readonly openSides: readonly [number, number, number, number];
}

/** Puts the middle of the grid as close as possible to a point, in metres from the middle of the tank. */
export function placeWindow(
  { gridSize, worldSize, tankOrigin, cellSize, sea }: SimulationConfig,
  center: readonly [x: number, z: number],
): GridWindow {
  const place = (axis: 0 | 2, position: number) => {
    const low = Math.round((position - tankOrigin[axis]) / cellSize - gridSize[axis] / 2);
    return Math.min(Math.max(low, 0), worldSize[axis] - gridSize[axis]);
  };
  const x = place(0, center[0]);
  const z = place(2, center[1]);
  const isOpen = (condition: boolean) => (condition || sea?.isEndless ? 1 : 0);
  return {
    origin: [x, 0, z],
    openSides: [
      isOpen(x > 0),
      isOpen(z > 0),
      isOpen(x + gridSize[0] < worldSize[0]),
      isOpen(z + gridSize[2] < worldSize[2]),
    ],
  };
}
