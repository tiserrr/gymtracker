import "@testing-library/jest-dom/vitest";
import "./i18n";

// jsdom has no layout, so no scrolling; the router's scroll restoration calls it.
window.scrollTo = () => {};

afterEach(() => {
  vi.unstubAllGlobals();
});
