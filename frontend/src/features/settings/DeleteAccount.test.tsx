import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { fakeMe, renderScreen, stubFetch } from "../../test/render";
import { DeleteAccount } from "./DeleteAccount";

function renderSection() {
  const result = renderScreen(<DeleteAccount email={fakeMe.email} />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return result;
}

test("the button stays disabled until the email matches", async () => {
  const user = userEvent.setup();
  renderSection();
  const button = await screen.findByRole("button", { name: "Delete my account" });
  const input = screen.getByLabelText("Type your email address to confirm");
  expect(button).toBeDisabled();
  await user.type(input, "sam@example.tes");
  expect(button).toBeDisabled();
  await user.type(input, "t");
  expect(button).toBeEnabled();
});

test("deletes the account and goes to sign-in", async () => {
  const user = userEvent.setup();
  const fetchMock = stubFetch({ "DELETE /api/v1/me": () => new Response(null, { status: 204 }) });
  const { router } = renderSection();
  // Case and surrounding spaces do not matter.
  await user.type(
    await screen.findByLabelText("Type your email address to confirm"),
    " Sam@Example.test ",
  );
  await user.click(screen.getByRole("button", { name: "Delete my account" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
  const [, init] = fetchMock.mock.calls[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({ confirm_email: "sam@example.test" });
});
