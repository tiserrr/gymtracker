import { act, render, screen } from "@testing-library/react";

import { SyncBadgeView } from "./SyncBadge";

const synced = { pending: 0, failed: 0, stalled: false, unsaved: false };

test("says nothing when everything is synced", () => {
  render(<SyncBadgeView status={synced} online />);
  expect(screen.getByRole("status")).toHaveTextContent(/^$/);
});

test("stays quiet while a set is merely on its way", () => {
  render(<SyncBadgeView status={{ ...synced, pending: 1 }} online />);
  expect(screen.getByRole("status")).toHaveTextContent(/^$/);
});

test("says the sets are on this phone when sending failed", () => {
  render(<SyncBadgeView status={{ ...synced, pending: 2, stalled: true }} online />);
  expect(screen.getByRole("status")).toHaveTextContent("Saved on this phone, will sync");
});

test("offline: says so, and that what was logged will sync", () => {
  const { rerender } = render(<SyncBadgeView status={synced} online={false} />);
  expect(screen.getByRole("status")).toHaveTextContent("Offline");

  act(() => rerender(<SyncBadgeView status={{ ...synced, pending: 1 }} online={false} />));
  expect(screen.getByRole("status")).toHaveTextContent("Offline · Saved on this phone, will sync");
});

test("says when something could not be synced at all", () => {
  render(<SyncBadgeView status={{ ...synced, failed: 1 }} online />);
  expect(screen.getByRole("status")).toHaveTextContent("Some changes could not be synced");
});

test("says when a change could not even be saved on this phone", () => {
  render(<SyncBadgeView status={{ ...synced, unsaved: true }} online />);
  expect(screen.getByRole("status")).toHaveTextContent("Could not save on this phone");
});
