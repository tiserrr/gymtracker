import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { fakeMe, renderScreen, stubFetch } from "../../test/render";
import { DeleteAccount } from "./DeleteAccount";

async function openSheet() {
  const user = userEvent.setup();
  const result = renderScreen(<DeleteAccount email={fakeMe.email} />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  await user.click(await screen.findByRole("button", { name: "Delete my account" }));
  const sheet = screen.getByRole("dialog", { name: "Delete my account" });
  return { ...result, user, sheet };
}

test("the button stays disabled until the email matches", async () => {
  const { user, sheet } = await openSheet();
  const button = within(sheet).getByRole("button", { name: "Delete my account" });
  const input = within(sheet).getByLabelText("Type your email address to confirm");
  expect(button).toBeDisabled();
  await user.type(input, "sam@example.tes");
  expect(button).toBeDisabled();
  await user.type(input, "t");
  expect(button).toBeEnabled();
  // Red words on the fill: destructive, but not the filled red of a confirm dialog.
  expect(button).toHaveClass("button--danger");
});

test("deletes the account and goes to sign-in", async () => {
  const fetchMock = stubFetch({ "DELETE /api/v1/me": () => new Response(null, { status: 204 }) });
  const { user, sheet, router } = await openSheet();
  // Case and surrounding spaces do not matter.
  await user.type(
    within(sheet).getByLabelText("Type your email address to confirm"),
    " Sam@Example.test ",
  );
  await user.click(within(sheet).getByRole("button", { name: "Delete my account" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
  const [, init] = fetchMock.mock.calls[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({ confirm_email: "sam@example.test" });
});
