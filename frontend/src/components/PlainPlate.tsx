// The plain iron plate of the sign-in screens (spec §2.5, state `plain`): the pre-rendered blank
// plate with white lettering drawn on two arcs, so it works offline in any language. It only
// decorates (the headline beside it says the same), so it is hidden from screen readers.
// Plan 2 replaces it with the full `Plate`.
import { type CSSProperties, useId } from "react";
import { useTranslation } from "react-i18next";

import plate from "../assets/plates/plate-880.png";

/** The drawing is 1000 units wide; the lettering sizes come from the approved picture. */
const TOP = { radius: 301, size: 44, spacing: 14 };
const BOTTOM = { size: 96, spacing: 10 };
const BOTTOM_RADIUS = 301 + BOTTOM.size * 0.35;

/** A half circle through the plate's centre line: over the top, or under the bottom. */
function arc(radius: number, under: boolean) {
  return `M${500 - radius} 500A${radius} ${radius} 0 0 ${under ? 0 : 1} ${500 + radius} 500`;
}

export function PlainPlate({ size }: { size: number }) {
  const { t, i18n } = useTranslation();
  // An id usable inside `href` on any browser: letters and digits only.
  const id = `plate-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const letter = (text: string) => text.toLocaleUpperCase(i18n.language);

  return (
    <span className="plain-plate" style={{ "--plate-size": `${size}px` } as CSSProperties} aria-hidden="true">
      <img className="plain-plate__iron" src={plate} alt="" width={size} height={size} />
      <svg className="plain-plate__letters" viewBox="0 0 1000 1000" width={size} height={size}>
        <path id={`${id}-top`} d={arc(TOP.radius, false)} fill="none" />
        <path id={`${id}-bottom`} d={arc(BOTTOM_RADIUS, true)} fill="none" />
        <text fontSize={TOP.size} letterSpacing={TOP.spacing} strokeWidth={TOP.size * 0.035}>
          <textPath href={`#${id}-top`} startOffset="50%">
            {letter(t("sign_in.plate_top"))}
          </textPath>
        </text>
        <text fontSize={BOTTOM.size} letterSpacing={BOTTOM.spacing} strokeWidth={BOTTOM.size * 0.035}>
          <textPath href={`#${id}-bottom`} startOffset="50%">
            {letter(t("sign_in.plate_bottom"))}
          </textPath>
        </text>
      </svg>
    </span>
  );
}
