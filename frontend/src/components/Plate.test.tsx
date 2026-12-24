import { render, screen } from "@testing-library/react";

import i18n from "../i18n";
import { Plate } from "./Plate";

/** The ring's full length in the 1000-unit drawing: a circle of radius 435. */
const FULL = 2 * Math.PI * 435;

/** The drawn part of the ring, or null when no ring is drawn. */
function ringLength(container: HTMLElement): number | null {
  const ring = container.querySelector(".plate__ring");
  if (!ring) return null;
  return Number(ring.getAttribute("stroke-dasharray")!.split(" ")[0]);
}

function letters(container: HTMLElement): string[] {
  return [...container.querySelectorAll("textPath")].map((path) => path.textContent ?? "");
}

/** Pretends the reader asked for less motion (or not). */
function stubReducedMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion: reduce"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

test("a next plate at 0 draws no ring", () => {
  const { container } = render(<Plate size={240} state="next" value="80 kg" fraction={0} label="x" />);
  expect(ringLength(container)).toBeNull();
});

test("a next plate draws its ring up to the fraction, from 12 o'clock", () => {
  const { container } = render(<Plate size={240} state="next" value="80 kg" fraction={0.5} label="x" />);
  expect(ringLength(container)).toBeCloseTo(FULL * 0.5);
  expect(container.querySelector(".plate__ring")).toHaveAttribute("transform", "rotate(-90 500 500)");
  // Brass is the ring's own colour (styles/materials.css).
  expect(container.querySelector(".plate__ring")).not.toHaveClass("plate__ring--work");
});

test("a plate not yet won never looks complete: 0.99 is drawn as 0.97", () => {
  const { container } = render(<Plate size={240} state="next" value="80 kg" fraction={0.99} label="x" />);
  expect(ringLength(container)).toBeCloseTo(FULL * 0.97);
});

test("a won plate has the full brass ring", () => {
  const { container } = render(<Plate size={240} state="won" value="80 kg" label="x" />);
  expect(ringLength(container)).toBeCloseTo(FULL);
});

test("far and plain plates have no ring; the work plate's ring is white", () => {
  const far = render(<Plate size={240} state="far" value="90 kg" fraction={0.5} label="x" />);
  expect(ringLength(far.container)).toBeNull();
  const plain = render(<Plate size={240} state="plain" fraction={0.5} label="x" />);
  expect(ringLength(plain.container)).toBeNull();
  const work = render(<Plate size={240} state="work" top="Sets done" value="16 / 24" fraction={16 / 24} label="x" />);
  expect(ringLength(work.container)).toBeCloseTo((FULL * 16) / 24);
  expect(work.container.querySelector(".plate__ring")).toHaveClass("plate__ring--work");
  expect(letters(work.container)).toEqual(["SETS DONE", "16 / 24"]);
});

test("is one image named by its text equivalent", () => {
  render(
    <Plate
      size={240}
      state="next"
      name="Romanian deadlift"
      value="80 kg"
      fraction={0.5}
      label="Romanian deadlift, 80 kg plate, 5 kg to go"
    />,
  );
  expect(screen.getAllByRole("img")).toHaveLength(1);
  expect(screen.getByRole("img", { name: "Romanian deadlift, 80 kg plate, 5 kg to go" })).toBeInTheDocument();
});

test("an empty label is decoration, hidden from screen readers", () => {
  const { container } = render(<Plate size={200} state="plain" top="One thing at a time" value="20 kg" label="" />);
  expect(screen.queryByRole("img")).toBeNull();
  expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
});

test("the lettering is in capitals: the name over the top, the value under the bottom", () => {
  const { container } = render(<Plate size={240} state="next" name="Romanian deadlift" value="80 kg" label="x" />);
  expect(letters(container)).toEqual(["ROMANIAN DEADLIFT", "80 KG"]);
});

test("`top` takes the name's place on the arc", () => {
  const { container } = render(
    <Plate size={240} state="next" name="Romanian deadlift" top="Next plate" value="80 kg" label="x" />,
  );
  expect(letters(container)).toEqual(["NEXT PLATE", "80 KG"]);
});

test("under 110 px only the value is shown", () => {
  const { container } = render(<Plate size={96} state="next" name="Dumbbell row" value="25" fraction={0.8} label="x" />);
  expect(letters(container)).toEqual(["25"]);
  expect(container).not.toHaveTextContent("Dumbbell row");
});

test("a name over 18 characters goes below the plate instead of on the arc", () => {
  const { container } = render(
    <Plate size={240} state="won" name="Barbell bench press wide" value="60 kg" label="x" />,
  );
  expect(letters(container)).toEqual(["60 KG"]);
  expect(container.querySelector(".plate__below")).toHaveTextContent("Barbell bench press wide");
});

test("a far plate is unpainted and repeats its weight in text below", () => {
  const { container } = render(<Plate size={132} state="far" value="90 kg" label="x" />);
  expect(container.querySelector(".plate__letters")).toHaveClass("plate__letters--unpainted");
  expect(container.querySelector(".plate__below")).toHaveTextContent("90 kg");
});

test("the 264 picture up to 132 px, the 880 one above", () => {
  const picture = (size: number) =>
    render(<Plate size={size} state="plain" label="x" />).container.querySelector("image")!.getAttribute("href");
  expect(picture(72)).toMatch(/plate-264\.png/);
  expect(picture(132)).toMatch(/plate-264\.png/);
  expect(picture(133)).toMatch(/plate-880\.png/);
  expect(picture(400)).toMatch(/plate-880\.png/);
});

test("`from` lands the ring from there to the fraction", () => {
  stubReducedMotion(false);
  const { container } = render(
    <Plate size={240} state="next" value="80 kg" fraction={0.6} from={0.4} label="x" />,
  );
  const ring = container.querySelector(".plate__ring")!;
  expect(ring).toHaveClass("plate__ring--landing");
  expect(ring.getAttribute("style")).toContain(`--ring-from: ${FULL * 0.4}`);
  // The attribute is always the final value: the animation only plays up to it.
  expect(Number(ring.getAttribute("stroke-dasharray")!.split(" ")[0])).toBeCloseTo(FULL * 0.6);
});

test("with reduced motion the final ring shows at once", () => {
  stubReducedMotion(true);
  const { container } = render(
    <Plate size={240} state="won" value="80 kg" from={0.5} label="x" />,
  );
  const ring = container.querySelector(".plate__ring")!;
  expect(ring).not.toHaveClass("plate__ring--landing");
  expect(ringLength(container)).toBeCloseTo(FULL);
});

test("a live plate announces its text equivalent when it changes", () => {
  const { container, rerender } = render(<Plate size={240} state="next" value="80 kg" fraction={0.5} label="5 kg to go" live />);
  const region = container.querySelector("[aria-live='polite']")!;
  expect(region).toHaveTextContent("5 kg to go");
  // Read once: the drawing does not repeat it.
  expect(screen.queryByRole("img")).toBeNull();
  rerender(<Plate size={240} state="won" value="80 kg" label="80 kg is yours" live />);
  expect(region).toHaveTextContent("80 kg is yours");
});

test("two plates on one page keep their arcs apart", () => {
  const { container } = render(
    <>
      <Plate size={240} state="won" name="Squat" value="90 kg" label="a" />
      <Plate size={240} state="won" name="Squat" value="90 kg" label="b" />
    </>,
  );
  const ids = [...container.querySelectorAll("path")].map((path) => path.id);
  expect(new Set(ids).size).toBe(ids.length);
});

// The sizes the screens draw plates at (pictures lift-, rest-won-, finish-, today-, progress-).
test.each([72, 84, 96, 112, 132, 158, 200, 220, 236, 400])("at %i px a plate is one image, lettered", (size) => {
  const { container } = render(
    <Plate
      size={size}
      state="next"
      top={i18n.t("plate.next_plate")}
      // The caller writes the unit only from 110 px (spec §2.5: under that only the number).
      value={size < 110 ? "80" : "80 kg"}
      fraction={0.5}
      label="x"
    />,
  );
  expect(screen.getAllByRole("img")).toHaveLength(1);
  expect(container.querySelector("svg")).toHaveAttribute("width", String(size));
  expect(letters(container)).toEqual(size < 110 ? ["80"] : ["NEXT PLATE", "80 KG"]);
});

test("the text equivalents read as the spec writes them", () => {
  expect(i18n.t("plate.to_go_label", { name: "Romanian deadlift", weight: "80 kg", left: "5 kg" })).toBe(
    "Romanian deadlift, 80 kg plate, 5 kg to go",
  );
  expect(i18n.t("plate.sets_done_value", { done: 16, total: 24 })).toBe("16 / 24");
});
