# 0004. Personal-record markers: sand fill with a dusk-blue ring

Date: 2026-12-11
Status: Accepted; colours changed on 2026-12-16 (see the end)

## Context

The spec fixes sand `#d9c8b0` as the single accent, used for main buttons and personal-record
markers (spec §10, §12). On the chart's paper background `#fbfcfd`, sand has a contrast of
about 1.6:1. WCAG 2.2 AA (spec §10) asks for 3:1 for graphical objects needed to understand
the content (success criterion 1.4.11, non-text contrast).

The chart already says which points are records in three other ways: a record dot is larger
(radius 6 instead of 4), the tooltip and the screen-reader label say "Personal record", and the
table view has a "Record" column. A note under the chart reads "Sand dots are personal records."

## Options considered

- **A. Keep the sand dot with a paper ring, and rely on the equivalent information.** 1.4.11
  does not apply when the same information is available another way. True here, but the dot is
  still hard to find for someone with low contrast sensitivity, and its size difference alone is
  small.
- **B. Darken the sand.** Breaks the spec's colour, which the owner approved.
- **C. Keep the sand fill, ring it in the chart's dusk blue `#4a6f92`.** The ring is 5.1:1 on
  paper and 3.2:1 against the sand inside it, so the marker's shape meets 3:1 on its own. The
  approved desktop mockup (`desktop-workspace.html`) already draws record dots this way.

## Decision

Option C: `.chart__point.record` in `frontend/src/styles/base.css` keeps `fill: var(--sand)` and
uses `stroke: var(--bar)`. Ordinary points keep their paper ring. The extra cues (size, label,
table column, note) stay as they are.

## Consequences

- The spec's colour is unchanged; the marker passes 1.4.11 without relying on the exceptions.
- A record dot loses the thin paper gap where it meets the line. It is larger than the line is
  wide, so it still reads as a separate mark.
- Any later chart (stage 4 dashboard) that marks records follows the same rule: sand fill, a
  ring of at least 3:1 against its background.

## Update, 2026-12-16

The redesign replaces sand by brass `#E0BE52` and dusk blue by ink `#1A1C1E`. Brass has a contrast of 1.67:1 on the new background `#F6F6F7`, so the same rule holds: the record point is a 10 px brass dot with a 2 px ink outline. Ink is 15.8:1 on the background and 9.5:1 against the brass inside it. The size, the words "Personal best" and the table column stay.
