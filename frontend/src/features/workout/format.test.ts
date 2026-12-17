// Names inside a sentence on Lift: "superset with lateral raise" (picture lift-superset-phone).
import { inSentence } from "./format";

test.each([
  ["Lateral raise", "lateral raise"],
  ["EZ-bar curl", "EZ-bar curl"],
  ["Жим лежачи", "жим лежачи"],
  ["", ""],
])("inSentence(%j) is %j", (name, expected) => {
  expect(inSentence(name)).toBe(expected);
});
