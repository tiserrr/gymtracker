// Which part of an exercise's photo to show (spec §2.7). The library photos are 480 × 320
// pictures, two per exercise; a small square of one of them reads better than the whole scene.
// The values were picked by eye for the approved design (`CROP` in
// docs/design/redesign/source/ui.js), keyed here by our exercise slugs.

/** The library picture the crops are measured in. */
export const PICTURE = { width: 480, height: 320 };

/** A square of `size` from (`x`, `y`) of photo number `photo`, in picture pixels. */
export interface Crop {
  photo: number;
  x: number;
  y: number;
  size: number;
}

/** [photo, x, y, size] per known exercise. */
const CROPS: Record<string, [number, number, number, number]> = {
  band_pull_apart: [0, 130, 20, 200],
  romanian_deadlift: [0, 140, 70, 200],
  dumbbell_shoulder_press: [0, 165, 50, 190],
  face_pull: [1, 40, 0, 250],
  side_lateral_raise: [1, 120, 40, 210],
  plank: [1, 140, 85, 230],
  rowing_stationary: [0, 150, 10, 250],
  barbell_squat: [0, 190, 0, 230],
  leg_press: [0, 110, 10, 290],
  "wide-grip_lat_pulldown": [0, 270, 70, 180],
  bent_over_barbell_row: [0, 140, 10, 290],
  seated_cable_rows: [0, 40, 60, 220],
  triceps_pushdown: [0, 180, 30, 200],
  "one-arm_dumbbell_row": [0, 90, 30, 270],
  bicycling: [0, 150, 20, 240],
  "barbell_bench_press_-_medium_grip": [0, 80, 10, 290],
};

/** Any other exercise: the first photo, centred, at full height. */
const CENTRED: Crop = {
  photo: 0,
  x: (PICTURE.width - PICTURE.height) / 2,
  y: 0,
  size: PICTURE.height,
};

export function cropFor(slug: string | null): Crop {
  const known = slug === null ? undefined : CROPS[slug];
  if (!known) return CENTRED;
  const [photo, x, y, size] = known;
  return { photo, x, y, size };
}

/** A library image path ("free-exercise-db/Plank/0.jpg") as the address it is served at. */
export function mediaUrl(path: string): string {
  return `/media/${path}`;
}

/** The address of the photo to show for an exercise, or null when it has none. */
export function photoSrc(slug: string | null, images: readonly string[]): string | null {
  const path = images[cropFor(slug).photo] ?? images[0];
  return path === undefined ? null : mediaUrl(path);
}
