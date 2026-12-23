import { fireEvent, render, screen } from "@testing-library/react";

import { initials, MAX_PHOTO, Photo } from "./Photo";
import { cropFor, photoSrc } from "./photoCrops";

test.each([
  ["Romanian deadlift", "RD"],
  ["Plank", "P"],
  ["Жим лежачи", "ЖЛ"],
  ["Band pull-apart", "BP"],
  ["Barbell bench press - medium grip", "BB"],
  // A bracket or a mark is not an initial.
  ["Hyperextensions (Back Extensions)", "HB"],
  ["Curl & press", "CP"],
  ["3/4 sit-up", "3S"],
  // With nothing else to show, the first character: the disc is never empty.
  ["???", "?"],
  [" +++ ", "+"],
  ["", ""],
])("initials(%j) is %j", (name, expected) => {
  expect(initials(name)).toBe(expected);
});

test("without a source: a metal disc with the initials", () => {
  const { container } = render(<Photo slug="plank" name="Plank" src={null} size={44} />);
  const disc = container.querySelector(".photo--disc")!;
  expect(disc).toHaveTextContent("P");
  expect(container.querySelector("img")).toBeNull();
});

test("a photo that cannot load turns into the disc", () => {
  const { container } = render(
    <Photo slug="romanian_deadlift" name="Romanian deadlift" src="/media/x/0.jpg" size={44} />,
  );
  fireEvent.error(container.querySelector("img")!);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector(".photo--disc")).toHaveTextContent("RD");
});

test("beside its name the photo is decoration: alt is empty", () => {
  const { container } = render(
    <Photo slug="romanian_deadlift" name="Romanian deadlift" src="/media/x/0.jpg" size={44} />,
  );
  expect(container.querySelector("img")).toHaveAttribute("alt", "");
  expect(screen.queryByRole("img")).toBeNull();
});

test("standing alone it can be named", () => {
  render(<Photo slug={null} name="Plank" src="/media/plank/0.jpg" size={160} alt="Plank, picture 1" />);
  expect(screen.getByRole("img", { name: "Plank, picture 1" })).toBeInTheDocument();
});

test("never over 160 px square", () => {
  const { container } = render(<Photo slug={null} name="Plank" src="/media/plank/0.jpg" size={400} />);
  const frame = container.querySelector<HTMLElement>(".photo")!;
  expect(MAX_PHOTO).toBe(160);
  expect(frame.style.width).toBe("160px");
  expect(frame.style.height).toBe("160px");
});

test("a known exercise is cropped to its focus point", () => {
  // Romanian deadlift: the first photo, a 200 px square from (140, 70) of the 480 × 320 picture.
  const { container } = render(
    <Photo slug="romanian_deadlift" name="Romanian deadlift" src="/media/x/0.jpg" size={100} />,
  );
  const img = container.querySelector<HTMLElement>("img")!;
  expect(img.style.width).toBe("240%");
  expect(img.style.height).toBe("160%");
  expect(img.style.left).toBe("-70%");
  expect(img.style.top).toBe("-35%");
});

test("any other exercise: the picture centred at full height", () => {
  expect(cropFor("leg_curl")).toEqual({ photo: 0, x: 80, y: 0, size: 320 });
  expect(cropFor(null)).toEqual({ photo: 0, x: 80, y: 0, size: 320 });
  expect(cropFor("face_pull")).toEqual({ photo: 1, x: 40, y: 0, size: 250 });
});

test("photoSrc picks the photo the crop is for", () => {
  const images = ["free-exercise-db/Face_Pull/0.jpg", "free-exercise-db/Face_Pull/1.jpg"];
  expect(photoSrc("face_pull", images)).toBe("/media/free-exercise-db/Face_Pull/1.jpg");
  expect(photoSrc("leg_curl", ["a/0.jpg", "a/1.jpg"])).toBe("/media/a/0.jpg");
  // A known exercise missing its second photo falls back to the first.
  expect(photoSrc("face_pull", ["b/0.jpg"])).toBe("/media/b/0.jpg");
  expect(photoSrc("plank", [])).toBeNull();
});
