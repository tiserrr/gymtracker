import { screen } from "@testing-library/react";

import { renderScreen } from "../../test/render";
import { PrivacyPage } from "./PrivacyPage";

// The notice must stay true of the hosting (spec §11, §16) and match docs/privacy/dpia.md.

test("names every place a backup is kept, and how long a deleted account stays in it", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const retention = (await screen.findByRole("heading", { name: "How long it is kept" }))
    .nextElementSibling?.textContent;
  expect(retention).toMatch(/encrypted copies are kept on the server for 14 days/);
  expect(retention).toMatch(/on the owner's computer for 30 days/);
  // The provider's copy is a separate, whole-server backup: never called one of "the encrypted copies".
  expect(retention).toMatch(/hosting provider also backs up the whole server/);
});

test("says plan changes are recorded, and that the provider's backups are not ours to encrypt", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const audit = (await screen.findByRole("heading", { name: "Security log" })).nextElementSibling
    ?.textContent;
  expect(audit).toMatch(/plan changes that are undone or restored/);
  expect(audit).toMatch(/Every change to a plan is also kept in that plan's history/);
  const hosting = screen.getByRole("heading", { name: "Where it is hosted" }).nextElementSibling
    ?.textContent;
  expect(hosting).toMatch(/not encrypted by GymTracker/);
});

test("says what this browser keeps for a gym without signal", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const stored = (await screen.findByRole("heading", { name: "What is stored" })).nextElementSibling
    ?.textContent;
  expect(stored).toMatch(
    /until they reach the server and what Today and your next workouts need without signal\.$/,
  );
});

test("says where the consent for Pain and limits is withdrawn, also with agents switched off", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const said = async (heading: string) =>
    (await screen.findByRole("heading", { name: heading })).nextElementSibling?.textContent;
  const also = /on the About you page or, while agents are switched off, in Settings/;
  expect(await said("About you and AI agents")).toMatch(/turn it off on that page or, while agents are switched off, in Settings/);
  expect(await said("Lawful basis")).toMatch(also);
  expect(await said("Export or delete")).toMatch(also);
});
