// Renders the app icons (PNG) from the SVGs in public/icons with Playwright's Chromium, which
// the e2e tests already install. Run after changing an SVG: `node scripts/make-icons.mjs`.
// The PNGs are committed, so a build never needs a browser.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const dir = fileURLToPath(new URL("../public/icons/", import.meta.url));
const icons = [
  { svg: "icon.svg", png: "icon-192.png", size: 192 },
  { svg: "icon.svg", png: "icon-512.png", size: 512 },
  { svg: "icon.svg", png: "apple-touch-icon-180.png", size: 180 },
  { svg: "icon-maskable.svg", png: "icon-maskable-512.png", size: 512 },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const { svg, png, size } of icons) {
  const data = (await readFile(dir + svg)).toString("base64");
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0}img{display:block}</style>` +
      `<img src="data:image/svg+xml;base64,${data}" width="${size}" height="${size}">`,
  );
  await page.locator("img").screenshot({ path: dir + png });
  console.log(`${png} (${size}x${size})`);
}
await browser.close();
