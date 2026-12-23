import "../i18n";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { ApiErrorClass, NETWORK_ERROR } from "../api/client";
import { ConfirmDelete } from "./ConfirmDelete";

function ask(remove: () => Promise<void>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmDelete
        question="Delete this?"
        body="It goes."
        confirmLabel="Delete it"
        remove={remove}
        onClose={() => {}}
        onDeleted={() => {}}
      />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

test("without an answer from the server, it says to check the connection", async () => {
  const user = ask(() => Promise.reject(new ApiErrorClass(NETWORK_ERROR, 0)));
  await user.click(screen.getByRole("button", { name: "Delete it" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Check your connection");
});

test.each([
  ["a plan", new ApiErrorClass("conflict", 409)],
  ["a workout", new Error("delete_refused")],
])("%s the server refuses is still there, and can be tried again", async (_, error) => {
  const remove = vi.fn(() => Promise.reject(error));
  const user = ask(remove);
  await user.click(screen.getByRole("button", { name: "Delete it" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("It could not be deleted. It is still here.");
  expect(alert.textContent).not.toContain("connection");
  await user.click(screen.getByRole("button", { name: "Delete it" }));
  expect(remove).toHaveBeenCalledTimes(2);
});
