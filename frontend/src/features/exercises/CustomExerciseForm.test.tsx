import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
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

test("reads as its picture: Cancel, title, the fields, one side, Create exercise", async () => {
  stubFetch({
    "GET /api/v1/equipment": () => json(["barbell"]),
    "GET /api/v1/muscles": () => json(["shoulders"]),
  });
  const onClose = vi.fn();
  const { queryClient } = renderScreen(
    <CustomExerciseForm initialName="Landmine press" onClose={onClose} onCreated={() => {}} />,
  );
  queryClient.setQueryData(ME_KEY, fakeMe);

  const sheet = await screen.findByRole("dialog", { name: "Create an exercise" });
  const create = within(sheet).getByRole("button", { name: "Create exercise" });
  expectInOrder(
    within(sheet).getByRole("button", { name: "Cancel" }),
    within(sheet).getByRole("heading", { name: "Create an exercise" }),
    within(sheet).getByText("Only you can see exercises you create."),
    within(sheet).getByLabelText("Name"),
    within(sheet).getByLabelText("Equipment"),
    within(sheet).getByLabelText("Main muscle"),
    within(sheet).getByLabelText("Measured in"),
    within(sheet).getByRole("switch", { name: "Done one side at a time" }),
    create,
  );
  expect(within(sheet).getByLabelText("Name")).toHaveValue("Landmine press");
  expect(create).toHaveClass("button--primary");
  await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalled();
});
