import { setThemeColor } from "./themeColor";

afterEach(() => {
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.remove());
});

test("sets the browser bar to the page colour of each mode", () => {
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = "#1c2e46";
  document.head.append(meta);

  setThemeColor("dark");
  expect(meta.content).toBe("#111315");
  setThemeColor("light");
  expect(meta.content).toBe("#F6F6F7");
});

test("adds the tag when the page has none", () => {
  setThemeColor("dark");
  expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#111315");
});
