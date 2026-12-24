// An iron plate (spec §2.5): a pre-rendered blank plate with live drawing on top, so any lift,
// language, unit and fraction works offline. On it a brass ring (radius 43.5% of the width,
// stroke 2.5%, clockwise from 12 o'clock) and lettering on two arcs. Drawing values from the
// approved design (docs/design/redesign/source/ui.js); styles in `styles/materials.css`.
import { type CSSProperties, useId } from "react";
import { useTranslation } from "react-i18next";

import plate264 from "../assets/plate-264.png?url";
import plate880 from "../assets/plate-880.png?url";
import { useMediaQuery } from "../lib/useMediaQuery";

export type PlateState = "next" | "won" | "far" | "plain" | "work";

interface PlateProps {
  /** Width and height in px. */
  size: number;
  state: PlateState;
  /**
   * Under the bottom, written by the caller: "80 kg" from 110 px, only the number ("80") under
   * 110 px (spec §2.5), "16 / 24" on the work plate. The plate adds no unit.
   */
  value?: string;
  /** The lift; over the top unless `top` is given. */
  name?: string;
  /** Over the top in place of the name: "Next plate", "Sets done". */
  top?: string;
  /** How far towards this plate, 0 to 1 (`next` and `work`). */
  fraction?: number;
  /** Lands the ring from this fraction to `fraction` (or the full ring when won). */
  from?: number;
  /** The text equivalent: "Romanian deadlift, 80 kg plate, 5 kg to go". Empty: decoration. */
  label: string;
  /** Leaves out the weight written under a plate far off: the caller says it itself. */
  bare?: boolean;
  /** Announce the text equivalent to screen readers whenever it changes. */
  live?: boolean;
}

/** The drawing is 1000 units wide: the ring's radius and stroke, the lettering's arcs. */
const RING = { radius: 435, stroke: 25 };
const RING_LENGTH = 2 * Math.PI * RING.radius;
const TOP = { radius: 301, size: 44, spacing: 14 };
/** A plate not won never looks complete. */
const MAX_FRACTION = 0.97;
/** Under this only the value is lettered: the name would be too small to read. */
const SMALL = 110;
/** A longer name does not fit over the top; it is written below the plate. */
const LONGEST_NAME = 18;
/** The small picture is 264 px, sharp up to 132 px on a 2x screen. */
const SMALL_PICTURE = 132;

/** How much of the ring is drawn, 0 to 1. */
function ringFraction(state: PlateState, fraction: number): number {
  if (state === "won") return 1;
  if (state === "far" || state === "plain") return 0;
  return Math.min(Math.max(fraction, 0), MAX_FRACTION);
}

/** The bottom lettering: large figures on a small plate, smaller for a long value. */
function bottomLettering(value: string, small: boolean) {
  const size = small ? 203 - (value.length > 3 ? 50 : 0) : 96 * (value.length > 8 ? 0.8 : 1);
  return { radius: TOP.radius + size * 0.35, size, spacing: small ? 16 : 10 };
}

/** A half circle through the plate's centre line: over the top, or under the bottom. */
function arc(radius: number, under: boolean) {
  return `M${500 - radius} 500A${radius} ${radius} 0 0 ${under ? 0 : 1} ${500 + radius} 500`;
}

/** The ring's starting length for the landing animation (styles/materials.css). */
function ringLanding(from: number): CSSProperties {
  return { "--ring-from": RING_LENGTH * from, "--ring-length": RING_LENGTH } as CSSProperties;
}

export function Plate({ size, state, value, name, top, fraction = 0, from, label, bare = false, live = false }: PlateProps) {
  const { i18n } = useTranslation();
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // An id usable inside `href` on any browser: letters and digits only.
  const id = `plate${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const capitals = (text: string) => text.toLocaleUpperCase(i18n.language);

  const small = size < SMALL;
  const longName = name !== undefined && [...name].length > LONGEST_NAME;
  const topText = small ? undefined : (top ?? (longName ? undefined : name));
  const nameBelow = !small && top === undefined && longName ? name : undefined;
  const valueBelow = state === "far" && !bare ? value : undefined;

  const drawn = ringFraction(state, fraction);
  const landingFrom = from === undefined ? undefined : ringFraction("next", from);
  const landing = drawn > 0 && landingFrom !== undefined && landingFrom !== drawn && !reduceMotion;
  const bottom = value ? bottomLettering(value, small) : undefined;

  const decorative = label === "";
  const named = !decorative && !live;
  const classes = ["plate", size < 200 && "plate--small", state === "far" && "plate--far"];

  return (
    <span
      className={classes.filter(Boolean).join(" ")}
      style={{ "--plate-size": `${size}px` } as CSSProperties}
      aria-hidden={decorative || undefined}
    >
      <svg
        className="plate__drawing"
        viewBox="0 0 1000 1000"
        width={size}
        height={size}
        role={named ? "img" : undefined}
        aria-label={named ? label : undefined}
        aria-hidden={named ? undefined : true}
      >
        <image href={size > SMALL_PICTURE ? plate880 : plate264} width="1000" height="1000" />
        {drawn > 0 && (
          <circle
            className={[
              "plate__ring",
              state === "work" && "plate__ring--work",
              landing && "plate__ring--landing",
            ]
              .filter(Boolean)
              .join(" ")}
            cx="500"
            cy="500"
            r={RING.radius}
            fill="none"
            strokeWidth={RING.stroke}
            strokeDasharray={`${RING_LENGTH * drawn} ${RING_LENGTH}`}
            transform="rotate(-90 500 500)"
            style={landing ? ringLanding(landingFrom!) : undefined}
          />
        )}
        <g className={state === "far" ? "plate__letters plate__letters--unpainted" : "plate__letters"}>
          {topText && (
            <>
              <path id={`${id}top`} d={arc(TOP.radius, false)} fill="none" />
              <text fontSize={TOP.size} letterSpacing={TOP.spacing} strokeWidth={TOP.size * 0.035}>
                <textPath href={`#${id}top`} startOffset="50%">
                  {capitals(topText)}
                </textPath>
              </text>
            </>
          )}
          {value && bottom && (
            <>
              <path id={`${id}bottom`} d={arc(bottom.radius, true)} fill="none" />
              <text fontSize={bottom.size} letterSpacing={bottom.spacing} strokeWidth={bottom.size * 0.035}>
                <textPath href={`#${id}bottom`} startOffset="50%">
                  {capitals(value)}
                </textPath>
              </text>
            </>
          )}
        </g>
      </svg>
      {(nameBelow || valueBelow) && (
        <span className="plate__below" aria-hidden="true">
          {nameBelow && <span className="plate__name">{nameBelow}</span>}
          {valueBelow && <span className="plate__weight">{valueBelow}</span>}
        </span>
      )}
      {live && (
        <span className="visually-hidden" aria-live="polite">
          {label}
        </span>
      )}
    </span>
  );
}
