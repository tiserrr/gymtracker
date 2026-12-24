// First, so that whatever is loaded after it has the tests' day.
import "./test/clock";
import "@testing-library/jest-dom/vitest";
// An in-memory IndexedDB, so the offline queue runs in tests exactly as in the browser.
import "fake-indexeddb/auto";
import "./i18n";

import { getQueryClient } from "./api/client";
import { forgetPlanQueues } from "./api/planQueues";
import { clearOfflineData } from "./offline/db";
import { syncer } from "./offline/sync";
import { setMeta } from "./test/meta";
import { fakeMe } from "./test/render";

// jsdom has no layout, so no scrolling; the router's scroll restoration calls it.
window.scrollTo = () => {};
window.scrollBy = () => {};
Element.prototype.scrollIntoView = () => {};

// Every test starts on a phone that remembers who is signed in, as after any sign-in.
beforeEach(() => setMeta("me", { ...fakeMe, csrf_token: "" }));

afterEach(async () => {
  vi.unstubAllGlobals();
  // No change of a test before asks again.
  forgetPlanQueues(getQueryClient());
  // And with nothing else on it.
  syncer.reset();
  await clearOfflineData();
  localStorage.clear();
});
