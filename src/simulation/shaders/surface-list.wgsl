// The list of particles to draw. Close to the camera, a loose one is in it several times: once for each of
// the pieces that it is drawn as.
//
// The solver only knows particles of one size, and up close a splash of them would be made of balls. The
// pieces start out in the place of their particle and spread as the camera comes closer, so none of them pop
// up. They only exist in the picture.

const PIECES = 8u;
// An entry is the index of a particle, above that how loose it is, and above that the number of the piece
// plus 1, or 0 for all of it.
const LOOSENESS_SHIFT = 24u;
const PIECE_SHIFT = 28u;
const INDEX_MASK = (1u << LOOSENESS_SHIFT) - 1u;
const MOST_LOOSE = 15u;

fn pieceEntry(index: u32, piece: u32, looseness: f32) -> u32 {
  let level = u32(round(looseness * f32(MOST_LOOSE)));
  return index | (level << LOOSENESS_SHIFT) | ((piece + 1u) << PIECE_SHIFT);
}

fn loosenessOf(entry: u32) -> f32 {
  return f32((entry >> LOOSENESS_SHIFT) & MOST_LOOSE) / f32(MOST_LOOSE);
}

// How far a particle is on its way from one drop to pieces, 0 to 1. `reach` is the distance from the
// camera at which that starts.
fn splitShare(looseness: f32, distance: f32, reach: f32) -> f32 {
  if (distance >= reach) {
    return 0.0;
  }
  return looseness * (1.0 - smoothstep(0.7, 1.0, distance / reach));
}
