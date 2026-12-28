# Licences

What GymTracker ships, imports or runs that someone else wrote, and under which licence. Checked
on 2026-12-11 at the versions pinned in the repository. Nothing here has a licence that asks
GymTracker's own code to change its licence: the strongest is MPL-2.0 (file-level copyleft), and
only in build and test tools.

## Content we import or ship

| Source | Repository | Pinned | Licence | Checked | Used for |
|---|---|---|---|---|---|
| free-exercise-db | https://github.com/yuhonas/free-exercise-db | commit `1932bd844ae839ec2d9bcdc95be43f49636ee0d4` | Unlicense (public domain dedication) | 2026-12-10 | Exercise names, muscles, instructions and images, imported by `gymtracker.exercises.seed` |
| Anton, Barlow Condensed (fonts) | https://github.com/google/fonts (`ofl/anton`, `ofl/barlowcondensed`) | downloaded 2026-12-16 | SIL Open Font License 1.1 | 2026-12-16 | Letter shapes of the logo, as outlines in an SVG. The fonts are not shipped. Licence texts: `docs/design/redesign/brand/` |
| Golos Text (font) | https://github.com/googlefonts/golos-text, packaged as `@fontsource/golos-text` | `5.3.1` | SIL Open Font License 1.1 | 2026-12-11 | The lettering on plates, self-hosted from our own origin (redesign §2.2) |

### free-exercise-db

- The licence file in the repository (`LICENSE.md` at the pinned commit) is the Unlicense:
  "This is free and unencumbered software released into the public domain." GitHub's licence
  detection reports the same (`Unlicense`).
- The seed downloads `dist/exercises.json` and the images from that exact commit. The images
  are copied to the media directory and served by our own web container; they are never
  hot-linked. 32 of them are committed in `docs/design/redesign/source/ph/` for the design pictures;
  the app does not use those copies.
- `backend/tests/data/free-exercise-sample.json` holds a small subset of real records copied
  verbatim from the dataset at the same commit, so tests run offline.
- `backend/tests/data/dataset-names.txt` holds the slug and name of every exercise in the
  dataset at the same commit, so offline tests catch a mistyped slug or a duplicate name.
- Before changing the pinned commit (`FREE_EXERCISE_DB_SHA` in `exercises/seed.py`), check the
  licence again and update this table.

### Golos Text

- The font files come from the npm package `@fontsource/golos-text`, whose `LICENSE` is the SIL
  Open Font License 1.1 (`pnpm licenses list --prod` reports `OFL-1.1`). The OFL allows bundling
  and serving the font with software; it forbids selling the font on its own and reusing its
  reserved name for a modified version. We ship it unmodified, inside the built web app.

### Our own exercise content

The rehab, mobility and strength exercises in `backend/src/gymtracker/exercises/data/` are written for
this project. The repository has no licence file yet (an owner decision, logged in
`docs/superpowers/followups/2026-12-stage-1.md`); until one is added, all rights are reserved.

## Containers and tools

The production images are built on these, or run them as they are. "Runs in production" means
the code is on the server; "CI or the Mac only" means it is a tool we use, not something we
distribute.

| Piece | Pinned | Licence | Where |
|---|---|---|---|
| Python (`python:3.13-slim`) | digest in `deploy/api.Dockerfile` | PSF-2.0 (Debian base: mixed free licences) | Runs in production: the API image |
| uv (`ghcr.io/astral-sh/uv`) | `0.12.21`, digest in `deploy/api.Dockerfile` | MIT or Apache-2.0 | Build only: installs the API's packages; not in the final image |
| Node.js (`node:22-slim`) | digest in `deploy/web.Dockerfile` | MIT | Build only: builds the web app; not in the final image |
| Caddy (`caddy:2-alpine`, with the binary built from source: `deploy/caddy`) | digest in `deploy/web.Dockerfile`, versions in `deploy/caddy/go.mod` (2.11.9) | Apache-2.0 | Runs in production: the web image |
| PostgreSQL with pgvector (`pgvector/pgvector:pg17`) | digest in `deploy/docker-compose.yml` | PostgreSQL Licence (both PostgreSQL and the pgvector extension) | Runs in production: the database; also dev, CI and the restore drill |
| Mailpit (`axllent/mailpit`) | not pinned (follow-up) | MIT | Dev and CI only: catches sign-in emails |
| Trivy (`aquasec/trivy`) | `0.77.0`, digest in `deploy/scan-image.sh` | Apache-2.0 | CI and the weekly scan: scans our images |
| gitleaks (`ghcr.io/gitleaks/gitleaks`) | `v8.30.1`, digest in the workflows | MIT | CI and the weekly scan: secret scanning |
| Semgrep CLI | `1.189.0` (via `uvx`) | LGPL-2.1 (the engine); the registry rule packs are fetched at scan time under Semgrep's rules licence and not redistributed | CI only: static analysis |
| age | the system package (`apt-get install age`, `brew install age`) | BSD-3-Clause | Server and Mac: encrypts the nightly backups (`deploy/backup.sh`) and decrypts them for the restore drill |

## Python packages

Counted with `pip-licenses` (run once, not a project dependency:
`cd backend && uv run --with pip-licenses pip-licenses --from=mixed`), split into what the API
needs at run time (`uv export --no-dev`) and the development tools.

**Runtime (44 packages, all permissive; `mcp` and what it needs were added on 2026-12-24):**

| Licence | Packages |
|---|---|
| MIT (incl. MIT-0) | fastapi, pydantic, pydantic-core, pydantic-settings, sqlalchemy, alembic, mako, aiosmtplib, anyio, h11, pyyaml, annotated-doc, annotated-types, truststore, typing-inspection, cffi, mcp, mcp-types, pyjwt, jsonschema, jsonschema-specifications, referencing, rpds-py, attrs |
| BSD-3-Clause / BSD | starlette, uvicorn, httpx2, httpcore2, idna, click, markupsafe, python-dotenv, pycparser, authlib, joserfc, itsdangerous, sse-starlette |
| Apache-2.0 | asyncpg, opentelemetry-api, tzdata, python-multipart |
| Apache-2.0 or BSD-3-Clause | cryptography |
| PSF-2.0 | typing-extensions |
| MIT and PSF-2.0 | greenlet |

**Development and CI tools (41 packages):** MIT, Apache-2.0, BSD-2/3-Clause and PSF, plus
MPL-2.0 for `certifi`, `hypothesis` and `pathspec`. MPL-2.0 is copyleft per file: it would apply
only if we changed and shipped those files, which we do not.

## JavaScript packages

Counted with pnpm's built-in licence report (`cd frontend && pnpm licenses list --prod`, and
without `--prod` for everything); it reads the same package metadata as `license-checker`.

**Shipped in the web app (20 packages):**

| Licence | Packages |
|---|---|
| MIT | react, react-dom, scheduler, use-sync-external-store, @tanstack/react-query, @tanstack/query-core, @tanstack/react-router, @tanstack/router-core, @tanstack/history, @tanstack/react-store, @tanstack/store, i18next, react-i18next, html-parse-stringify, cookie-es, seroval, seroval-plugins |
| ISC | idb |
| Unlicense | isbot |
| OFL-1.1 | @fontsource/golos-text (the font, above) |

The service worker is generated at build time by `vite-plugin-pwa` and Workbox (both MIT), and
includes Workbox code.

**Development and test tools (546 packages in all):** mostly MIT (463), then Apache-2.0,
ISC, BSD-2/3-Clause and BlueOak-1.0.0 (all permissive). Worth naming:

- MPL-2.0: `axe-core` and `@axe-core/playwright` (accessibility checks in the e2e tests),
  `lightningcss` (CSS minifier in Vite). Used unchanged, not shipped as source.
- CC-BY-4.0: `caniuse-lite` (browser support data used by build tools). Attribution:
  data from caniuse.com.
- CC0-1.0 / Python-2.0: `language-subtag-registry`, `argparse`.

## Checking again

Run the two commands above after dependency updates that add packages, and update the tables
when a new licence family appears. Any licence outside MIT, BSD, Apache, ISC, PSF, Unlicense,
BlueOak, CC0, OFL or MPL (tools only) needs a look before it is merged.
