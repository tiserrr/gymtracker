# Licences of bundled and imported content

| Source | Repository | Pinned commit | Licence | Checked | Used for |
|---|---|---|---|---|---|
| free-exercise-db | https://github.com/yuhonas/free-exercise-db | `1932bd844ae839ec2d9bcdc95be43f49636ee0d4` | Unlicense (public domain dedication) | 2026-12-10 | Exercise names, muscles, instructions and images, imported by `gymtracker.exercises.seed` |

## free-exercise-db

- The licence file in the repository (`LICENSE.md` at the pinned commit) is the Unlicense:
  "This is free and unencumbered software released into the public domain." GitHub's licence
  detection reports the same (`Unlicense`).
- The seed downloads `dist/exercises.json` and the images from that exact commit. The images
  are copied to the media directory and served by our own web container; they are never
  hot-linked and are not committed to this repository.
- `backend/tests/data/free-exercise-sample.json` holds a small subset of real records copied
  verbatim from the dataset at the same commit, so tests run offline.
- Before changing the pinned commit (`FREE_EXERCISE_DB_SHA` in `exercises/seed.py`), check the
  licence again and update this table.

## Our own exercise content

The rehab and mobility exercises in `backend/src/gymtracker/exercises/data/` are written for
this project and are covered by the repository's licence.
