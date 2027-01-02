# GymTracker redesign: plates, blocks and a native look

Date: 16 December 2026. Status: look approved by the owner (91 screens, logo and icon); this text awaits their approval.
It extends `2026-12-10-gymtracker-design.md`. Where the two differ on looks, Today, the workout, Progress or achievements, this document wins. Everything belongs to stage 1 and comes before the agent stage.

- Pictures of every screen: `docs/design/redesign/screens/`. Their source: `docs/design/redesign/source/` (throwaway drawing code, not app code). Logo and icon: `docs/design/redesign/brand/`.
- Achievement rules with worked examples: `docs/adr/0005-achievement-rules.md`.
- Build plans: `docs/superpowers/plans/2026-12-16-redesign-1-…` to `…-5-…`.

## 1. Why

The app works but reads as plain: text lists, flat pills, phone screens stretched on a desktop. The owner wants to come back and log, and to enjoy studying their training.

| Idea | Its job |
|---|---|
| **Plates** (round) | Goals and achievements: what you won, what is next |
| **Blocks** (square) | History: every working set you ever did |
| **Last time** | The number to beat on each lift |

Goals: one job per screen at the gym; all the statistics you want in Progress; the look of a native iPhone and Mac app with two real materials, iron and brass.

Not goals: streaks, sharing, choosing a new day for a workout, choosing your own main lifts, arrangeable panels, a page per past workout (a sheet is enough), pain and body charts, Apple Watch, advice on which plates to load on the bar, a dark theme outside the workout.

Failures even if everything works: the word "missed" anywhere; an empty slot, dash or zero for something not planned or not yet known; an animation that delays a tap; logging a set that takes more taps than before; two places that show a different "to go".

## 2. Look

### 2.1 Colour

| Token | Light | Dark (workout) | Use |
|---|---|---|---|
| `--bg` | `#F6F6F7` | `#111315` | The whole screen, menu included |
| `--raised` | `#FFFFFF` | `#1D2023` | Sheets, menus, grouped settings, selected segment |
| `--fill` | `#E3E4E7` | `#2B2F33` | Secondary buttons, segment track, selected row |
| `--fill-press` | `#D6D8DB` | `#3A3F44` | Pressed `--fill` |
| `--ink` | `#1A1C1E` | `#F4F5F6` | Text, primary button, chart lines |
| `--ink-2` | `#5B6065` | `#A9AEB4` | Secondary text |
| `--mark-2` | `#868B91` | `#6F757C` | Not text: secondary marks, switch-off track |
| `--separator` | `rgb(26 28 30 / 18%)` | `rgb(255 255 255 / 16%)` | Hairlines |
| `--on-ink` | `#FFFFFF` | `#111315` | Text on a primary button |
| `--brass` | `#E0BE52` | `#E0BE52` | Earned: plate ring, record block, record point |
| `--brass-text` | `#7A5412` | `#E0BE52` | The words "Personal best" only |
| `--danger` | `#AF2B20` | `#FF8F85` | Remove, delete, error text |
| `--focus` | `#1A1C1E` | `#FFFFFF` | Focus ring, 3 px with a 2 px gap |

Brass means "earned" and nothing else. It never appears on a button. On the light background it has a contrast of only 1.67, so it always sits on graphite or has an ink outline. Every text colour meets 4.5:1 on `--bg`, `--raised` and `--fill`. `--mark-2` meets 3:1 on `--bg` and `--raised` only, so it is never the sole sign of something on `--fill`.

The app is light. The workout (Lift, Rest, All sets, Finish) is dark, full screen, with no menu: a clear change of mode, easy to read from the floor, and no flashing between two backgrounds forty times a workout. Rest is recognised by the large clock and the missing plus and minus buttons.

### 2.2 Type

The interface uses the device's own font: `-apple-system, system-ui, "Segoe UI", Roboto, sans-serif`. Golos Text 600 is used only for the lettering on plates. Tabular figures everywhere, sizes in `rem`, weights 400, 500 and 600.

| Style | Size/line px | Weight, tracking |
|---|---|---|
| Large title | 34/41 | 600, -0.02em |
| Title 1 | 28/34 | 600, -0.015em |
| Title 2 | 22/28 | 600, -0.01em |
| Title 3 | 20/26 | 600 |
| Body | 17/22 | 400, names 500 |
| Desktop body | 15/20 | 400, 500 |
| Footnote | 13/18 | 400 |
| Tab label | 11/14 | 500, selected 600 |
| Figure (weight, reps) | 56/64, unit 20 | 600 |
| Rest clock | 112/120 phone, 200/210 desktop | 500, -0.04em |

Sentence case everywhere. Capitals exist only on plate lettering and in the logo.

### 2.3 Layout

- Spacing 4, 8, 12, 16, 20, 24, 32, 40, 48. Phone side margin 20.
- Desktop: menu 220 wide, content from 260 to 1400; above 1600 wide the content grows to at most 1320. Toolbar controls at the top right, 20 from the top, 36 high with a 44 px hit area.
- The desktop layout starts at 1100 px. From 900 to 1099 the menu stays and content is one column. Under 900 px it is the phone layout, at most 600 wide and centred.
- Phone: large title in the content; a floating capsule tab bar (62 high, 20 from each side) with Today, Plan, Progress and Exercises; on Today the Start button floats above it. Rehab joins the menu when stage 3 ships. Agents (stage 2) joins the computer's menu; on the phone it is the first row in Settings.
- Radii: buttons and segments half their height; rows and photos 10; menus and toasts 14; settings groups 16; sheets 28.
- Two layers only: flat content, and controls that float above it. No panels or cards in content. Grouped white rows exist only in Settings, Sounds and sheets.
- Layout works with a top safe area of 0 and of 47 px, and at 375 × 667.

### 2.4 Controls

- **Button**: capsule, 600, no gradient, border or shadow. Primary is `--ink`; secondary is `--fill`; destructive is `--danger` text on `--fill`. Heights: workout 56, phone 52, toolbar 36. Press: scale .97 within 80 ms. One primary per screen; Rest has none. Busy keeps its width and shows a spinner.
- **Stepper**: two round 56 px buttons (44 px inside lists). Holding repeats after 400 ms, then every 90 ms. Tapping the figure opens the number keypad.
- **Segmented control** for 2 to 6 short choices; on the phone the six Progress views are a strip that scrolls sideways.
- **Switch**: 51 × 31 drawn, `--ink` when on; the whole row is the target.
- **Sheet** on the phone (grabber, Close, Escape, drag on the grabber); on the desktop a centred 480 px dialog, and All sets is a 480 px panel on the right. **Menu**: raised, rows of 44, arrow keys and Escape.
- **Toast with Undo**: 6 seconds, stays while focused.
- Icons: 24 grid, 1.75 stroke, filled when selected. Allowed only in the menu and for minus, plus, close, back, chevrons, search, sound, play and a tick.

### 2.5 Plates

A pre-rendered blank iron plate (`source/tex/plate-264.png`, `plate-880.png`) with live drawing on top, so any lift, language, unit and fraction works offline: a brass ring (radius 43.5% of the width, stroke 2.5%, clockwise from 12 o'clock) and lettering on an arc.

| State | Lettering | Ring |
|---|---|---|
| `next` | White | Brass up to the fraction, at most 0.97; none at 0 |
| `won` | White | Full brass |
| `far` | Unpainted, weight repeated in text below | None |
| `plain` | White or none | None |
| `work` | "SETS DONE" and "16 / 24" | White |

Under 110 px only the number is shown. Names over 18 characters go below the plate. Every plate has a text equivalent, for example "Romanian deadlift, 80 kg plate, 5 kg to go". On the lift screen the arc says "NEXT PLATE", so nobody loads that weight by mistake.

### 2.6 Blocks

One block is one working set. Graphite on light (`b-rub`), light grey on dark (`b-lit`), brass when the set was a personal best (`b-bra`). Blocks fill from the bottom. One stack is one finished workout, stacks stand side by side with no calendar gaps, and the workout's short label stands below ("Day B" gives "B"; any other name its first word, at most five letters). Each stack is read as one sentence: "Day B, 9 December, 24 sets, 3 personal bests". Sizes: Today 14 px (5 per row), phone 12 (4 per row), full Wall 10 (4 per row), never under 9.

### 2.7 Photos

Black and white: `grayscale(1) contrast(.92) brightness(1.06)`, square crop, radius 10, never over 160 px square. `CROP` in `source/ui.js` gives, per known exercise, which of its two photos to show, the focus point and the crop size; otherwise the first photo, centred, full height. With no photo, or when it cannot load, a small metal disc with the exercise's initials.

### 2.8 Motion and sound

- Sheets 500 ms, menus and segments 360 ms, a plate or block landing 800 ms with a small overshoot. No confetti, parallax, looping motion or entrance animation.
- With reduced motion everything is instant and shows its final value.
- Sounds are in §4.5.

### 2.9 Logo and icon

The logo is a tall "GYM" with "TRACKER" running through it like a bar (`brand/logo.svg`; `logo-small.svg` under 60 px high). It takes the text colour. The menu and phone sign-in show icon 38 px and logo 44 px high; desktop sign-in shows the logo 84 px high. The icon is the small plate with a brass ring: favicon, home screen and app icon. Letter shapes come from Anton and Barlow Condensed (both SIL Open Font License, texts in `brand/`); only the outlines ship, not the fonts.

## 3. Today

Screens: `today-*`, `new-account-*`.

**Content.** Phone, top to bottom: title, short line, week line, plate, exercises, nearly yours, last two weeks, plates won. Desktop, left column: title with the week line at its right, short line, exercises, last two weeks; right column: plate, nearly yours; plates won across both. The pieces: the workout's name; a short line "Back of the legs and shoulders, about 58 minutes" (the first line of the workout's notes if it has one, else its first three exercises); the week line; the exercises with photo, last time and today; the plate; nearly yours; last two weeks; plates won. Start is always visible without scrolling.

- **Last time** is the best working set of the latest finished session. **Today** is the best of today's suggested working sets. Best is always by §5.5. For a workout shown ahead of its day the Today column is called "To beat it". A superset is marked by "superset with …". A warm-up section is one row with its number of moves and minutes.
- **The plate** is today's lift with the highest fraction that has a goal and is not held (§5.3). If no lift of today qualifies, it is the next "workouts done" plate.
- **Nearly yours**: the next three lifts by fraction, at least half way, without the one above and without held lifts. Fewer than one: the section is left out.
- **Last two weeks**: the last six workouts (five on the phone). **Plates won**: newest first; "See all" opens Progress, Plates.
- **Week line**: what is done and what comes next, for example "Day A done. Day C is Friday." A part with nothing to say is left out. For a plan without weekdays: "2 workouts this week", or nothing.

**A waiting workout** (plans with weekdays):
1. A workout waits from the day after its weekday until it is done or Sunday ends, in the user's time zone.
2. Today's own workout comes first. Otherwise the oldest waiting one is offered, with "Ready when you are." The others are under Other day. The word "missed" is never used.
3. Doing a workout earlier in the week counts as done, so it is not offered again on its day.
4. Only weekdays from the day you started following the plan count. The start day itself counts, because Today offered that workout.
5. "Done" means a finished session of this plan and workout that started in this Monday-to-Sunday week.
6. Plans without weekdays offer the next workout, as before.

**Nothing planned today:** "Next is Day C", its day, content and plate; the button says "Start it now" and is secondary.

**Other day** lists every workout of the plan with its state ("Today", "Friday", "Waiting", "Done on Monday. Do it again"). **A workout in progress:** the button says "Resume", and the title is that workout.

Adjusting a workout for the day, before and during it: `2026-12-29-adjust-today-design.md` §4.

**New account** (no plan and no finished workout): "Your first plate is waiting", with the sample plan as the main button. No plan but with history: the same layout, "Choose a plan to follow", with the next workouts plate.

**Offline:** the last answer is kept. On a later day without signal, Today lists the plan's workouts kept on the phone so that one can start. A small line says "Offline, saved here".

## 4. The workout

Screens: `lift-*`, `rest-*`, `allsets-*`, `swap-phone`, `finish-*`. It wins over every other idea: one screen, one job. Sets on Lift, Skip, Swap, one side at a time and Rest's "One more set" are now as in `2026-12-29-adjust-today-design.md` §5 to §9, which wins where they differ.

### 4.1 Lift

Always: a button to leave the workout open and go to Today, "42 min left", exercise, set number, plate, the figures with minus and plus, last time, All sets, Set done. At most one line each, only when it applies: side, warm-up set, superset partner, why a weight was held, "Type your warm-up weight." (a warm-up with no weight yet, original spec §9.4), "Not synced yet", "This beats it" (the figures on screen are better than last time by §5.5). "First time for this lift" stands in for last time only when the lift has no history at all.

The plate is the lift's next plate. It is the `work` plate (sets done of the whole workout) for exercises without weight, for warm-up sets, and for a lift never finished before, which has no starting weight yet. It is `plain` when the lift is held.

**Prefill** (extends the original spec's §9.3 line; ADR 0006). A working set starts with, in this order: today's suggestion for it; else last time's set at the same position; else the previous set of the same exercise and side logged in this workout, as logged or as fixed later; else the plan's weight and the target's lower reps (or seconds, metres); else no weight. A suggestion, last time's figures and anything the user changed on the set itself are never overwritten, except when the exercise is swapped, where the sets not started yet start over for the new exercise. A set added during the workout starts from the previous set logged, else from the set before it (never from last time). Warm-ups keep their own figures and never fill a working set; sets logged before a swap do not fill the substitute.

The plate is 228 px on a phone and 170 px at 375 × 667; it shrinks first, down to 140 when names or lines need the room; figures and buttons never do. Keys on desktop: Enter is Set done, up and down change the weight, Shift with them the reps.

### 4.2 Rest

The leave button and minutes left as on Lift. The clock, a time bar, what comes next, the reward, the set just logged with "Set 8 of 24" and Edit, pain (only with consent), +30 sec and Skip rest, and the sound switch.

The reward plays here, about one second: the ring grows or the plate is won, and a block drops. It never delays a tap. Between superset exercises and between sides there is no rest: the click sounds at once and the visuals wait for the round's rest. After the last set they play on Finish.

### 4.3 All sets

Every exercise with its sets. A logged set opens in place: change the figures and Save, or Remove set (then a toast with Undo). A removed set becomes the next one to do. Below, under "Change" and the name of the exercise you are on (the sheet's group is named after it): Swap exercise, Skip exercise, Do this exercise later, Add a set, Remove the last set (only if it is not logged), Add a note to the last set. Then Finish workout now. After finishing only Add a set and Add a note to the last set are left, for the last exercise with a logged set. The two sides of one set share its number. The old list of upcoming exercises is dropped: All sets shows them.

### 4.4 Finish

Whatever leaves nothing to do finishes the workout: logging the last set, or skipping or removing what was left. If no set was logged at all, it does not finish, not even with Finish workout now: a screen says "Nothing logged yet" with "Bring back an exercise" (the skipped ones; if none was skipped, "Go on" to the first exercise) and "Delete this workout". The screen shows the time, sets and weight lifted; the highest plate won (others smaller beside it); the last six stacks with the new one landing; the lifts that beat last time; pain in the last set; "Fix a set"; and, if the workout changed, "Save these changes to your plan?". With no plate won the wall is the main picture (the last four stacks), then "17 blocks added" and "727 sets so far." Adding a set here reopens the workout. A finished workout stays finished until a person reopens it: a change made on another device that had it open is kept, but does not reopen it (ADR 0007). That device shows Finish once it hears of it, and Today counts the workout. Everything is worked out on the phone first, also offline; when the server has the workout its answer replaces the phone's.

### 4.5 Sounds

| Moment | When |
|---|---|
| Set done | On the tap |
| Last 3 seconds | Three soft ticks, at 3, 2 and 1 |
| Rest over | At zero |
| Plate won, workout done | With the reward, only for these |

Three styles: gym metal (default), soft bells, clean beeps; volume (70% at first); a switch per moment; a vibration switch; a play button for each moment. The sounds are made in the app and are exactly those the owner heard (parameters in build plan 2). Choices are kept per device. The switch on Rest mutes everything. A moment that passed while the phone slept is not replayed: a tick more than 0.4 s late and a rest end more than 2 s late stay silent. iPhones have no vibration for web apps and the settings row says so.

### 4.6 Fixing a logged set later

A stack on the Wall, or a row in a lift's recent sessions, opens the workout as a sheet (`past-workout-phone`) with the same editing and "Delete this workout". Works offline through the same queue; the newest edit wins. Plates, records and every figure follow because nothing is stored twice. A corrected session does not teach the pace again.

## 5. Rules

### 5.1 Plates

In `docs/adr/0005-achievement-rules.md`, with examples. In short: round weights above the first session's heaviest set, 10 kg apart (dumbbells and kettlebells 2 kg to 10, then 5), workouts done and total lifted. The server and the phone run the same cases (`fixtures/plate-cases.json`).

### 5.2 What counts

Only finished sessions and working sets that were not removed. A set done on each side is one set and one block; its two halves both add to the weight lifted. Weight lifted is weight × reps as typed, shown in tonnes, or tons of 2000 lb for pound users.

### 5.3 Held lifts

When the app holds a weight because of pain, or in a lighter week, that lift has no goal plate, no "to go" and no place in Nearly yours. Without health consent no pain is stored, so nothing is held for pain.

### 5.4 Personal best

A set that takes the lift to a new heaviest weight, at most one per lift per session: the first set that reached it. For a one-sided lift, both sides must reach it. Without weight: the most reps, the longest time or the longest distance. The first session of a lift sets no best.

### 5.5 Better than last time

Compare the best set of each session: the higher estimated one-rep max for weighted sets (Epley), else more reps, longer time or longer distance. The lift screen compares the same set number; Finish, Strength and the small bars compare the best sets. Compare (§6) is about the weight on the bar and uses the heaviest set, so a lift can be "better" in one and "same" in the other.

## 6. Progress

Screens: `progress-*`, `first-weeks-*`, `month-*`, `past-workout-phone`.

Six views: Strength (opens first), Wall, Plates, Compare, Time, Records. The lift and the period (4 weeks, 12 weeks, a year, all) stay when you switch and live in the address. A period starts on a Monday and includes the current week. One main picture, at most four smaller sections, and one plain sentence. Every chart has exact values on hover and keyboard, and a table.

| View | Headline | Also |
|---|---|---|
| **Strength** | "19% stronger", one line. With a lift picked: "Bench press, 45 to 55 kg" with estimated max, heaviest or total | Most improved, best weight for each rep count, recent sessions |
| **Wall** | "710 sets and 163 tonnes", the wall. With a lift picked its blocks stay and the others step back | Weight lifted each week, sets per muscle, balance |
| **Plates** | "Dumbbell row, 1 kg to the 25", the road | The lift against its plates, collection, plates by month, also coming |
| **Compare** | "12 of 12 lifts went up" | Workouts, sets, weight and personal bests; heaviest set of each lift |
| **Time** | "27 of 32 within 5 minutes of the plan" | Usual length, from one set to the next, where the minutes go |
| **Records** | The newest personal best | Hall of records, the latest full month, highlights, a page for each past month |

Desktop Strength, Wall and Plates have a list of lifts with six small bars: tall means better than the time before.

**Definitions**
- **Strength %**: the main lifts are the four weighted lifts with the most working sets in the period (all of them if fewer). For each, the average best estimated max of its last three sessions against its first three. The headline is the average change. It needs six sessions of every main lift in the period. Its line starts in the week every main lift has three. Until then Strength shows first against latest in kilos and reps, and says how many sessions are still needed. The line shows the same figure at the end of each week.
- **Most improved**: change in best estimated max from the first to the latest session in the period, lifts with two sessions or more, top six.
- **Best weight for each rep count**: the heaviest weight lifted for 1, 3, 5, 6, 8, 10, 12, 15 and 20 reps or more; a row is left out if a higher count has the same weight.
- **Pace to the next plate**: from the last eight sessions, at least four; hidden when level, falling or over 52 weeks. Always called an estimate.
- **Sets per muscle**: 1 for a main muscle, ½ for a helping one, as in the plan editor. **Balance**: push against pull sets, and front (quadriceps) against back (hamstrings, glutes) of the legs. Numbers only, no advice.
- **Compare**: this month to today against the same days of last month (to its last day if it is shorter); or 4 weeks, 12 weeks or a year against the same length before. Only lifts done in both periods are compared. Fewer is stated plainly, with no red.
- **Time**: real length against predicted. A workout left open (over 4 hours and over three times the prediction) is left out. "From one set to the next" is the median time between two Set done taps of the same exercise. Minutes by section come from each section's first and last set. "Rest taken" is not shown: the app ends the rest itself.
- **Highlights**: the workout with the most weight, the week with the most sets, and the weekday with the highest average weight (at least three workouts on it).
- **Month page**: every past month with a workout. Its "most improved" is the best estimated max in the month against the best before it. Today mentions last month's page during the first seven days of a month, until it is opened or closed.

**First weeks.** The page gets shorter, never emptier: a section with nothing to say is left out with its heading. A view with nothing yet says when it opens: Compare with two months that can be compared, Time after three workouts, Records after the first best. Weeks without training draw no zero.

**Moved or left out.** The old week table ("done of planned") goes away; the week line on Today says it better. The latest workouts with Delete become the Wall's sheets. Pain stays as a column in a lift's recent sessions, with consent.

## 7. Plans, exercises, account

Screens: `plans-*`, `week-*`, `edit-exercise-phone`, `plan-history-*`, `exercises-*`, `exercise-*`, `create-exercise-phone`, `sign-in-*`, `check-email-phone`, `link-expired-phone`, `setup-*`, `settings-*`, `sounds-*`, `delete-account-phone`, `no-connection-phone`.

Plan opens the active week; All plans shows the active plan with its days and the others below.

- "Week 12" counts Mondays since you started following the plan, this week included. "32 workouts done" are finished workouts of this plan. A day's state ("done", "today", "waiting") is Today's.
- The weight in a row is what the app will suggest next: the best of the next suggested sets; before the first workout, while it loads, or without signal and a kept copy, the planned weight; else none. The same holds for plans you do not follow.
- **Edit exercise**: Sets, reps (two steppers, fewest and most, each for all sets; raising fewest above most raises most with it, lowering most below fewest lowers fewest), starting weight and rest as steppers that change all sets of the exercise at once, saved at each step as today, with the Undo toast. "Starting weight" is the plan's own weight, used until the exercise has history; the line under the name tells where you are now. If the sets differ from each other, the steppers of the differing values are replaced by "Different in each set", which opens the rows per set. "Warm-up, increase, single sets" holds everything else the editor has now. On the desktop a row opens its stepper in place. Supersets keep their own editor in the new look. "Copy to…" (beside Remove, in both editors) lists the plan's workouts and puts a copy of the exercise or superset, with everything set on it, at the end of the one chosen, with the Undo toast ("Copied to Day B"). On the desktop, holding Option (Alt) while dragging copies instead of moving. (Added 2026-12-21.)
- **Supersets** can be made and split everywhere: "Make a superset with <name>" in an exercise joins it with the next exercise of its section, else the one before; "Split superset" turns the members back into exercises in the same place, one set per round. One change each, with the Undo toast. (Owner, 2026-12-18.) The button shows "Make a superset" on one line and, close under it, a quiet line "With <name>", which may wrap and is never cut; its accessible name is the whole "Make a superset with <name>". (2026-12-24.)
- **Order.** In the phone's Edit mode each row has an up and a down arrow (44 px). The moved row stays in view and is highlighted for a moment. There are no "Move up" and "Move down" buttons inside an exercise. A superset moves as one row. The desktop keeps dragging, and its selected row has the same arrows. (Owner, 2026-12-18.)
- "Start Day B" starts the workout Today offers; with none offered it is left out. "Edit" on the phone switches the week to moving, adding and removing exercises and to the plan's settings.
- History says who, what and when, and the assistant's reason if it gave one.

Behaviour of the plan editor, library, sign-in, setup, settings, export and deletion does not change, only the look and the order shown in the pictures. Settings gains Sounds.

## 8. States without a picture

Built from the same pieces, checked against this list:

| State | Composition |
|---|---|
| Loading | Title at once, content area empty with `role="status"` text after 400 ms. No grey skeletons |
| Error in a section | One sentence and "Try again" (secondary) where the section would be; the rest of the screen stays |
| Error or not found, whole screen | As `no-connection-phone` |
| Privacy text | One column, at most 680 wide, title and Title 3 headings |
| Plan settings | Sheet with grouped rows, as Settings |
| Undo conflict | Dialog: what changed since, "Undo anyway", "Restore the plan as it was", Cancel |
| "Signing you in" | Sign-in layout with the plate and one line |
| Demo banner | One line of text above the title and "Leave the demo", which signs out as today; no coloured bar |
| Rehab | Not in the menu until stage 3 ships |
| Agents | Pictures and wording: §8.1. Not in the menu until stage 2 is switched on |
| Change permissions of an agent, on desktop | The sheet of `agent-permissions-phone` in a 480 px dialog |
| Desktop dialogs for Other day, Swap, Pain, Create, Delete, Edit | The phone sheet's content in a 480 px dialog |
| Edit exercise on desktop | The right column of `week-desktop` |
| Skipped exercise | Its row in All sets in `--ink-2` with "Skipped" and "Bring back" |
| Confirm delete | Dialog; here only, a filled red button: white on `#AF2B20` |

### 8.1 Agents (approved on 2026-12-28)

Pictures in `docs/design/redesign/screens/`: `connect-*`, `agent-*`, `agents-*`, `settings-agents-phone`, `today-agent-change-*`, `week-agent-change-desktop`, `change-review-*`, `change-undone-*`, `plan-history-agent-*`, `past-workout-agent-*`.

- **Connect** follows `setup-*`. With a warning, neither button is the dark one, so nothing pushes towards Allow. The two warnings are separate; each can appear alone. It names the account, for people with more than one. No switch on: Allow is disabled, "Choose at least one."
- **An agent without a verified address** (owner's decisions, 2026-12-28). Its name stands in quotation marks, Connect "Training helper"?, and a quotation mark inside the name is shown as an apostrophe, so the name cannot seem to end early. If its answer goes to a website, a line under the first warning says where: "The answer goes to example.com." An app on this device keeps its own line. The host is the server's, in plain letters: a name in another alphabet shows as "xn--...". A verified agent is as before, unless its answer goes to another website than the one that vouches for it: then the same line says where (security review, 2026-12-30). An agent without a name is "Connect this app?".
- **Edit plans and Log workouts need Read history** (owner's decision). Turning Read history off turns the other two off, with the line "The other two need this." Turning one of them on turns Read history on. The same in Change permissions.
- **Read history** says "See your plans, workouts, progress and pain scores." only when the person keeps pain scores, otherwise "See your plans, workouts and progress."
- **Change permissions:** what was taken away shows as off and cannot be turned on here. All off: Save is disabled, "To remove everything, disconnect Claude."
- **Agents in the demo:** "Agents can't connect to the demo. Sign in with your own account to connect one."
- **The line on Today and Plan:** "Claude changed Friday"; "Claude changed Monday and Friday"; more, or the whole plan, "Claude changed your plan"; no weekdays, "Claude changed Day C"; several changes, "Claude made 3 changes"; several agents, "Your agents made 3 changes"; a new plan, "Claude made a new plan".
- **The review** stands beside the week on the computer, with the changed rows marked, and is a sheet on the phone. Close leaves the line there; Undo and Keep both answer it.
- Brass is not for agents. Another company's name is text only, never its logo.

**Couldn't connect** is one page. Its button is "Go to Today", or "Sign in" when signed out, unless the table says otherwise. An unknown code uses the `try_later` text.

| Case | Title | Text |
|---|---|---|
| `unknown_agent` | Couldn't connect | We could not check which app is asking. Go back to your agent and try again. If it happens again, the app may not work with GymTracker. |
| `redirect_not_allowed` | Couldn't connect | The app asked us to send you to an address it has not registered. We stopped, to keep your account safe. Nothing was shared. |
| `request_invalid` | Couldn't connect | The app sent a request we could not read. Go back to your agent and connect again. Nothing was shared. |
| `try_later` | Couldn't connect | This did not work just now. Wait a few minutes, then connect again from your agent. |
| Expired, or not there (404 `request_not_found`) | Couldn't connect | This request has expired or is no longer there. Go back to your agent and connect again. |
| Already answered (409 `request_decided`) | You already answered this | To see or change what an agent may do, open Agents. To connect again, start from your agent. Button: "Open Agents" |
| Demo account (403 `not_in_demo`) | The demo can't connect agents | Leave the demo and sign in with your own account. Then connect again from your agent. Button: "Leave the demo" |
| Email link opened in another browser | Go back to the first browser | You are signed in here, but your agent is waiting in the browser where you started. Go back there and ask for a new sign-in link. Copy the link from the email and open it in that browser. |

## 9. Quality

Every rule and screen is linked to a test in its build plan. New rule modules have 100% line and branch coverage; overall coverage never drops. WCAG 2.2 AA; axe at 1440 and 390; 44 px targets; text at 200% and names in Ukrainian do not overlap. Progress answers within 2 seconds with five years of workouts, with the same number of queries for one lift and for forty.

To try on a real iPhone (the owner, once each plan is live): status bar colour when the workout opens, sound with the silent switch and with music playing, waking the phone during a rest, the installed icon.

## 10. Approaches considered

- **Plates drawn by the browser from a blank picture (chosen)** against one picture per lift and fraction: hundreds of files, no offline guarantee and no other language; and against plates drawn only in SVG, which looked cartoonish and was rejected by the owner.
- **Achievements worked out from the log each time (chosen)** against storing them: stored plates would have to be repaired after every correction, deletion and late sync.
- **Phone and server both compute plates from shared cases (chosen)** against server only: the reward must play offline at the gym.

## 11. Calls made while writing (the owner may change any)

The pictures are right about look, order and copy. Their numbers are invented and their pace estimate is simpler than §6; compare layouts, not figures. One sentence differs on purpose: the pictures say "Days A and B done.", the app says "Day A and Day B done.", which also works for workouts with other names.

1. The day you start following a plan counts for the waiting workout (§3).
2. Total lifted for pound users is in tons of 2000 lb (§5.2).
3. The last set finishes the workout by itself; adding a set reopens it (§4.4).
4. Past workouts open from the Wall and from recent sessions (§4.6).
5. Compare keeps its own period, because "all" has nothing to compare with.
6. Rowing and other distance work shows metres: the app does not log its time.
7. "Add an exercise during a workout" (follow-up O9a) stays a follow-up.
8. A set with no suggestion and no last time takes the previous set of this workout, not 0 kg (§4.1 Prefill, owner's yes 2026-12-18).
