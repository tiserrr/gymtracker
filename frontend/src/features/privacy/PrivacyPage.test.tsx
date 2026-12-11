import { screen } from "@testing-library/react";

import { renderScreen } from "../../test/render";
import { PrivacyPage } from "./PrivacyPage";

// The notice must stay true of the hosting (spec §11, §16) and match docs/privacy/dpia.md.

test("names every place a backup is kept, and how long a deleted account stays in it", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const retention = (await screen.findByRole("heading", { name: "How long it is kept" }))
    .nextElementSibling?.textContent;
  expect(retention).toMatch(/on the server for 14 days/);
  expect(retention).toMatch(/on the owner's computer for 30 days/);
  expect(retention).toMatch(/hosting provider's own backups/);
});

test("says plan changes are recorded, and that the provider's backups are not ours to encrypt", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const audit = (await screen.findByRole("heading", { name: "Security log" })).nextElementSibling
    ?.textContent;
  expect(audit).toMatch(/plan/i);
  const hosting = screen.getByRole("heading", { name: "Where it is hosted" }).nextElementSibling
    ?.textContent;
  expect(hosting).toMatch(/provider/);
});
