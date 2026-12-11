import "@testing-library/jest-dom/vitest";
// An in-memory IndexedDB, so the offline queue runs in tests exactly as in the browser.
import "fake-indexeddb/auto";
import "./i18n";

import { clearOfflineData } from "./offline/db";
import { syncer } from "./offline/sync";

// jsdom has no layout, so no scrolling; the router's scroll restoration calls it.
window.scrollTo = () => {};

afterEach(async () => {
  vi.unstubAllGlobals();
  // Every test starts with an empty device.
  syncer.reset();
  await clearOfflineData();
  localStorage.clear();
});
