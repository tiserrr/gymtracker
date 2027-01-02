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

test("says the server's request log holds IP addresses, and when its lines go", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const retention = (await screen.findByRole("heading", { name: "How long it is kept" }))
    .nextElementSibling?.textContent;
  // The size is set in deploy/docker-compose.yml (backend/tests/security/test_request_log.py).
  expect(retention).toMatch(/request log .* IP address/);
  expect(retention).toMatch(/fixed size: when it is full, the oldest lines are deleted/);
  expect(retention).toMatch(/provider's backups can hold older lines/);
  expect(retention).toMatch(/sign-in lasts 30 days from the last time you used it, 90 days at most/);
  const basis = screen.getByRole("heading", { name: "Lawful basis" }).nextElementSibling?.textContent;
  expect(basis).toMatch(/request log, which holds IP addresses, .* legitimate interest/);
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
  expect(await said("About you")).toMatch(/change or clear them there while agents are switched on/);
  expect(await said("About you")).toMatch(/turn it off on that page or, while agents are switched off, in Settings/);
  expect(await said("Lawful basis")).toMatch(also);
  expect(await said("Export or delete")).toMatch(also);
});

test("says what an agent receives, who holds it then, and how to stop it", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const agents = (await screen.findByRole("heading", { name: "AI agents you connect" }))
    .nextElementSibling?.textContent;
  // What the tools that read give (backend/tests/mcp/test_tools_read.py).
  for (const part of ["also drafts and old ones", "who made them, your workouts, your progress", "time zone", "About you"])
    expect(agents).toContain(part);
  expect(agents).toMatch(/Pain scores, and Pain and limits, only while your consent to each is on/);
  expect(agents).toMatch(/never gets your email address/);
  // Free text goes out as it was written, whatever is in it.
  expect(agents).toMatch(/notes .* also without those consents/);
  expect(agents).toMatch(/company behind the agent then holds what the agent received/);
  expect(agents).toMatch(/disconnect it on the Agents page/);
  expect(agents).toMatch(/does not delete what it already received/);
});

test("says what is kept about agents, and for how long", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const kept = (await screen.findByRole("heading", { name: "What is kept about your agents" }))
    .nextElementSibling?.textContent;
  expect(kept).toMatch(/until you delete your account/);
  expect(kept).toMatch(/at most 90 days/);
  expect(kept).toMatch(/never what was sent or received/);
  expect(kept).toMatch(/has not used its access for 30 days/);
});

test("the security log names what it holds about agents", async () => {
  renderScreen(<PrivacyPage />, "/privacy");

  const audit = (await screen.findByRole("heading", { name: "Security log" })).nextElementSibling
    ?.textContent;
  // One phrase for each kind of entry (backend/src/gymtracker/audit).
  for (const part of [
    "was connected",
    "given fewer permissions",
    "disconnected or signed itself out",
    "made, changed or chose a plan",
    "updated About you, never which answer",
    "used twice",
  ])
    expect(audit).toContain(part);
});
