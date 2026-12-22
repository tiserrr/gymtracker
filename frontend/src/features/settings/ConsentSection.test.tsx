import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { ConsentSection } from "./ConsentSection";

const consenting = { ...fakeMe, health_consent: true };

test("withdrawing asks first and says the pain scores will be deleted", async () => {
  const user = userEvent.setup();
  const fetchMock = stubFetch({
    "DELETE /api/v1/me/consent/health": () => new Response(null, { status: 204 }),
    "GET /api/v1/auth/me": () => json(fakeMe),
  });
  const { queryClient } = renderScreen(<ConsentSection me={consenting} />);
  queryClient.setQueryData(ME_KEY, consenting);

  await user.click(await screen.findByRole("switch", { name: "Pain scores", checked: true }));
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent(
    "Your pain scores will be deleted, here and on the server. This cannot be undone.",
  );
  expect(fetchMock).not.toHaveBeenCalled();
  // Keeping them is the safe default.
  expect(screen.getByRole("button", { name: "Keep pain scores" })).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Withdraw and delete" }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET")).toContain("DELETE"),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
});

test("keeping closes the question without a request", async () => {
  const user = userEvent.setup();
  const fetchMock = stubFetch({});
  renderScreen(<ConsentSection me={consenting} />);
  await user.click(await screen.findByRole("switch", { name: "Pain scores", checked: true }));
  await user.click(screen.getByRole("button", { name: "Keep pain scores" }));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("without consent, offers to give it", async () => {
  const user = userEvent.setup();
  const fetchMock = stubFetch({
    "POST /api/v1/me/consent/health": () => new Response(null, { status: 204 }),
    "GET /api/v1/auth/me": () => json(consenting),
  });
  const { queryClient } = renderScreen(<ConsentSection me={fakeMe} />);
  queryClient.setQueryData(ME_KEY, fakeMe);
  await user.click(await screen.findByRole("switch", { name: "Pain scores", checked: false }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  const calls = fetchMock.mock.calls.map(
    ([url, init]) => `${init?.method ?? "GET"} ${new URL(String(url), "http://localhost").pathname}`,
  );
  expect(calls).toEqual(["POST /api/v1/me/consent/health", "GET /api/v1/auth/me"]);
  // The CSRF token goes with the write, and the cached Me now says consent was given.
  expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("X-CSRF-Token")).toBe(
    fakeMe.csrf_token,
  );
  await waitFor(() =>
    expect(queryClient.getQueryData<typeof fakeMe>(ME_KEY)?.health_consent).toBe(true),
  );
});
