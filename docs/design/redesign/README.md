# The redesign, in pictures

- `screens/`: the 163 screens, 58 of them for agents (stage 2) and 14 for adjusting a workout (`source/adjust.js`, drawn on 2026-12-29). Those of connecting an agent were approved on 2026-12-28, the first ones of About you on 2026-12-29. Drawn after that and not yet seen by the owner: `about-limits-empty-*`, `about-new-*`, `about-save-failed-*`, `about-clash-*`, `about-no-connection-*`, `*-about-updated-*`, `agents-about-phone`, and the new words at the Pain and limits switch. Names ending in `-phone` are 390 px wide, `-desktop` 1440 px. All data is invented.
- `proposals/`: drawn on 2026-12-30, **not approved and not built**: `today-left-open-*` (a workout left open for 12 hours) and `settings-other-devices-*` (signing out other devices), by `source/open.js`. Once approved and built they move to `screens/` and to `LIST` in `source/list.mjs`.
- `source/`: the drawing code behind them. Open `source/m.html?s=tD` in a browser through a local web server; `list.mjs` has the address of each picture. `node shot.mjs` draws them again (needs `pnpm install` in `frontend/`). This is throwaway code: the app never imports it.
- `brand/`: logo, icons and the licence texts of the two fonts whose letter shapes the logo uses.

Words and rules: `docs/superpowers/specs/2026-12-16-redesign-design.md`.

The photos in `source/ph/` are public domain, from free-exercise-db at commit `1932bd844ae839ec2d9bcdc95be43f49636ee0d4`.
