// The EURion constellation: five small rings in a fixed arrangement (the anti-copy pattern on
// banknotes). The geometry is measured from the owner's reference image (447 x 447 px, green
// #00ff00 rings, outer radius 26.7 px, inner radius 13.7 px).
//
// At the owner's request the card shows it larger and only three times: each ring is about
// 1.6 mm across, so one constellation is about 11 mm wide. The three spots were chosen by a
// search over the card layout: every ring stays clear of the photo, the rank pill, the barcode
// and all text, even for the longest name, rank and dates. (At larger sizes no three such spots
// exist on the card.) Note: copiers look for ~1 mm
// rings repeated across a document, so at this size and count the pattern is mostly decorative.

/** Ring centres in the reference image, in pixels (y down), middle ring first. */
const REFERENCE_PX: ReadonlyArray<readonly [number, number]> = [
  [192, 184.5], // middle
  [218, 58.5], // top
  [68.5, 137.5], // left
  [385.5, 227], // right
  [213.5, 395.5], // bottom
];
const REF_OUTER_R = 26.7;
const REF_INNER_R = 13.7;

export const EURION_COLOR = "#00ff00";
/** Outer radius of one ring, in points (4.5 pt = 1.6 mm across). */
export const RING_OUTER_R = 2.25;
export const RING_INNER_R = (RING_OUTER_R * REF_INNER_R) / REF_OUTER_R;
/** Rings are drawn as a stroked circle through the middle of the ring. */
export const RING_STROKE_R = (RING_OUTER_R + RING_INNER_R) / 2;
export const RING_LINE_WIDTH = RING_OUTER_R - RING_INNER_R;

const SCALE = RING_OUTER_R / REF_OUTER_R; // points per reference pixel

/** Ring offsets from the middle ring, in points, y up (PDF orientation). */
export const CONSTELLATION: ReadonlyArray<readonly [number, number]> = REFERENCE_PX.map(([x, y]) => [
  (x - REFERENCE_PX[0]![0]) * SCALE,
  -(y - REFERENCE_PX[0]![1]) * SCALE,
]);

/** Where the middle ring of each of the three constellations sits on the card (points, y up). */
export const ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [82, 65], // left, under the access line beside the photo
  [153, 65], // centre, under the access line
  [221, 83], // right, past the end of the access line
];

/** Centres of all 15 rings on the card. */
export function eurionRings(): Array<[number, number]> {
  return ANCHORS.flatMap(([ax, ay]) => CONSTELLATION.map(([dx, dy]): [number, number] => [ax + dx, ay + dy]));
}
