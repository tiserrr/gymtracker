// The "Try the reference plan" button ships a copy of the repository's invented reference plan.
// This guard fails if the two drift apart.
import original from "../../../../fixtures/reference-plan.json";
import bundled from "./reference-plan.json";

test("the bundled reference plan equals fixtures/reference-plan.json", () => {
  expect(bundled).toEqual(original);
});
