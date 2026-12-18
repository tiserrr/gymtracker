/// <reference types="node" />
// The page head: the new icon in every size a browser or phone asks for (spec §2.9), and every
// file it names exists in public/, so a typo cannot ship a missing icon.
import { existsSync, readFileSync } from "node:fs";

const FRONTEND = `${import.meta.dirname}/../`;
const head = new DOMParser().parseFromString(readFileSync(FRONTEND + "index.html", "utf8"), "text/html").head;

test("links the SVG favicon, the 32 px ICO and the touch icon", () => {
  expect(head.querySelector('link[rel="icon"][href="/favicon.svg"][type="image/svg+xml"]')).not.toBeNull();
  expect(head.querySelector('link[rel="icon"][href="/favicon.ico"][sizes="32x32"]')).not.toBeNull();
  expect(head.querySelector('link[rel="apple-touch-icon"][href="/icons/apple-touch-icon-180.png"]')).not.toBeNull();
});

test("every linked file and every app icon exists in public/", () => {
  const linked = [...head.querySelectorAll("link[href]")].map((link) => link.getAttribute("href")!);
  const icons = ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png"];
  for (const path of [...linked, ...icons]) expect(existsSync(FRONTEND + "public" + path), path).toBe(true);
});

test("the old drawn icons are gone", () => {
  expect(existsSync(FRONTEND + "public/icons/icon.svg")).toBe(false);
  expect(existsSync(FRONTEND + "public/icons/icon-maskable.svg")).toBe(false);
});

test("draws under the notch and colours the browser bar like the page", () => {
  expect(head.querySelector('meta[name="viewport"]')?.getAttribute("content")).toContain("viewport-fit=cover");
  expect(head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#F6F6F7");
});

test("opens as a home-screen app with the plain status bar, never the see-through one", () => {
  // black-translucent draws the page under the clock, where iOS 26 blurs the top buttons.
  expect(head.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute("content")).toBe("yes");
  expect(head.querySelector('meta[name="mobile-web-app-capable"]')?.getAttribute("content")).toBe("yes");
  expect(head.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')).toBeNull();
  // The built page is index.html plus what the PWA plugin adds from vite.config.ts.
  for (const file of ["index.html", "vite.config.ts"]) {
    expect(readFileSync(FRONTEND + file, "utf8"), file).not.toContain("black-translucent");
  }
});
