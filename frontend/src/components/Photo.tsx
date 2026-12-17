// An exercise photo (spec §2.7): black and white, a square cropped at the centre, radius 10,
// never over 160 px. With no photo, or one that cannot load, a small metal disc with the
// exercise's initials. A later plan adds the per-exercise crop.
import { useState } from "react";

/** The largest a photo is ever shown: the library pictures are small. */
export const MAX_PHOTO = 160;

/** "Romanian deadlift" -> "RD"; one word gives its first letter. */
export function initials(name: string): string {
  return name
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toLocaleUpperCase())
    .join("");
}

interface PhotoProps {
  /** The path under /media/, or none. */
  path?: string;
  name: string;
  size: number;
  /** Empty when the name is written beside it. */
  alt?: string;
}

export function Photo({ path, name, size, alt = "" }: PhotoProps) {
  const [failed, setFailed] = useState(false);
  const side = Math.min(size, MAX_PHOTO);
  if (!path || failed) {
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
        src={`/media/${path}`}
        alt={alt}
        width={side}
        height={side}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </span>
  );
}
