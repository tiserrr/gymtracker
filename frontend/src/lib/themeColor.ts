// The browser and status bar take the page's colour (spec §2.1): light for the app, dark for the
// workout. index.html starts with the light one.
const PAGE = { light: "#F6F6F7", dark: "#111315" } as const;

export function setThemeColor(mode: "light" | "dark"): void {
  let meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
  }
  meta.content = PAGE[mode];
}
