import { fromDisplay, kgString, stepFor, toDisplay } from "./units";

describe("pounds round trip (Review Focus 3)", () => {
  // Every value a lb user can reach with the stepper or by typing: 1, 1.5, 2, ... 500.
  const pounds = Array.from({ length: 999 }, (_, i) => 1 + i * 0.5);

  test.each(pounds)("%s lb survives a trip through kg", (lb) => {
    expect(toDisplay(fromDisplay(lb, "lb"), "lb")).toBe(lb);
  });

  test("135 lb is stored as 61.235 kg", () => {
    expect(fromDisplay(135, "lb")).toBe("61.235");
  });
});

describe("kilograms", () => {
  test("trailing zeros are trimmed", () => {
    expect(toDisplay("60.000", "kg")).toBe(60);
    expect(toDisplay("57.500", "kg")).toBe(57.5);
  });

  test("kg is kept to 3 decimals both ways", () => {
    expect(fromDisplay(57.5, "kg")).toBe("57.500");
    expect(toDisplay("61.235", "kg")).toBe(61.235);
  });
});

describe("stepFor", () => {
  test("kg steps are the user's increment", () => {
    expect(stepFor("kg", 2.5)).toBe(2.5);
    expect(stepFor("kg", 2)).toBe(2);
  });

  test("lb steps are 5 lb for plate-sized increments and 2.5 lb for smaller ones", () => {
    expect(stepFor("lb", 2.5)).toBe(5);
    expect(stepFor("lb", 5)).toBe(5);
    expect(stepFor("lb", 2)).toBe(2.5);
    expect(stepFor("lb", 1)).toBe(2.5);
  });
});

test("kg from the API is handled as a string whatever type it arrives as", () => {
  expect(kgString("61.235")).toBe("61.235");
  expect(kgString(57.5)).toBe("57.500");
});
