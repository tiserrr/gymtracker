import { screen } from "@testing-library/react";

import { ME_KEY } from "../../api/client";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { CustomExerciseForm } from "./CustomExerciseForm";

test("equipment is named from the catalogue, not from the stored value", async () => {
  stubFetch({
    "GET /api/v1/equipment": () => json(["body only", "e-z curl bar", "barbell", "sled"]),
    "GET /api/v1/muscles": () => json(["quadriceps"]),
  });
  const { queryClient } = renderScreen(
    <CustomExerciseForm onClose={() => {}} onCreated={() => {}} />,
  );
  queryClient.setQueryData(ME_KEY, fakeMe);
  const select = await screen.findByLabelText("Equipment");
  expect(await screen.findByRole("option", { name: "Body only" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "EZ curl bar" })).toBeInTheDocument();
  // A value the catalogue does not know yet is shown as stored.
  expect(screen.getByRole("option", { name: "sled" })).toBeInTheDocument();
  expect(select).toHaveValue("body only");
});
