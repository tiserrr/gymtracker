// An exercise photo (spec §2.7): black and white, a square crop, radius 10, never over 160 px.
// Known exercises show the part of the picture picked for them (photoCrops.ts); any other, the
// picture centred at full height. With no photo, or one that cannot load, a small metal disc
// with the exercise's initials. Styles in `styles/materials.css`.
import { useState } from "react";

import { cropFor, PICTURE } from "./photoCrops";

/** The largest a photo is ever shown: the library pictures are small. */
export const MAX_PHOTO = 160;

/** "Romanian deadlift" -> "RD"; one word gives its first letter. Brackets and marks do not count,
 * unless there is nothing else: then the first of them, so the disc is never empty. */
export function initials(name: string): string {
  const letters = name
    .split(/[\s-]+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toLocaleUpperCase())
    .join("");
  return letters || (Array.from(name.trim())[0] ?? "");
}

interface PhotoProps {
  /** Picks the crop; null shows the picture centred. */
  slug: string | null;
  name: string;
  /** The picture's address (see `photoSrc`), or null when there is none. */
  src: string | null;
  size: number;
  /** Empty, the default, when the name is written beside it. */
  alt?: string;
}

/** Where the picture sits inside the square, as percentages of the square, so any size works. */
function placement(slug: string | null) {
  const crop = cropFor(slug);
  const percent = (value: number) => `${(value / crop.size) * 100}%`;
  return {
    width: percent(PICTURE.width),
    height: percent(PICTURE.height),
    left: percent(-crop.x),
    top: percent(-crop.y),
  };
}

export function Photo({ slug, name, src, size, alt = "" }: PhotoProps) {
  // Remembers which address failed, so a new address gets its own try.
  const [failed, setFailed] = useState<string | null>(null);
  const side = Math.min(size, MAX_PHOTO);
  if (src === null || failed === src) {
    return (
      <span
        className="photo photo--disc"
        style={{ width: side, height: side, fontSize: Math.round(side * 0.36) }}
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
      >
        {initials(name)}
      </span>
    );
  }
  return (
    <span className="photo" style={{ width: side, height: side }}>
      <img
        className="photo__img"
        src={src}
        alt={alt}
        style={placement(slug)}
        loading="lazy"
        onError={() => setFailed(src)}
      />
    </span>
  );
}
