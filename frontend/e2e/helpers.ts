// Shared e2e helpers: axe scans, sign-in links from Mailpit, a fresh signed-in user, invented
// plans and exercises made through the API, and a count of the taps a workout takes.
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

const MAILPIT = `http://localhost:${process.env.GT_E2E_MAILPIT_PORT ?? 8025}`;

export async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

/** The newest sign-in link sent to `to`, polling Mailpit's HTTP API until it arrives. */
export async function readSignInLink(page: Page, to: string): Promise<string> {
  let link = "";
  await expect
    .poll(
      async () => {
        const search = await page.request.get(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
        );
        const { messages } = (await search.json()) as { messages: { ID: string }[] };
        if (messages.length === 0) return "";
        const message = await page.request.get(`${MAILPIT}/api/v1/message/${messages[0]!.ID}`);
        const { Text } = (await message.json()) as { Text: string };
        link = /https?:\/\/\S+\/auth\/verify#token=\S+/.exec(Text)?.[0] ?? "";
        return link;
      },
      { timeout: 15_000 },
    )
    .not.toBe("");
  return link;
}

/** A brand-new user, signed in by email link, with the terms accepted: lands on Today. */
export async function signUp(page: Page, prefix: string): Promise<string> {
  // A fresh address every run: the dev database keeps users between runs, and tests that share
  // a prefix may start in the same millisecond.
  const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  // The link names the dev server; open its path on this test's own server (the cookie is the
  // same for every localhost port).
  const link = new URL(await readSignInLink(page, email));
  await page.goto(link.pathname + link.search + link.hash);
  // Signing in also opens the device's storage, which the built app's service worker may be
  // busy filling on its first visit: allow it more than the usual 5 s.
  await expect(page).toHaveURL(/\/onboarding$/, { timeout: 15_000 });
  await page.getByRole("switch", { name: /I accept the terms/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/$/);
  return email;
}

/**
 * Start a workout of the plan by name, whatever day the test runs on: Other day lists the whole
 * week (a row's name is the workout's name and its state), and choosing a row starts it.
 */
export async function startFromOtherDay(page: Page, workout: string) {
  await page.getByRole("button", { name: "Other day" }).click();
  const sheet = page.getByRole("dialog", { name: "Other day" });
  await sheet.getByRole("button", { name: new RegExp(`^${workout}`) }).click();
  await expect(page).toHaveURL(/\/workout\/[0-9a-f-]{36}$/);
}

/** The Lift screen is showing: its one main button. */
export async function expectLift(page: Page) {
  await expect(page.getByRole("button", { name: "Set done" })).toBeVisible();
}

/** Skips the exercise on screen `count` times through All sets, then closes it. */
export async function skipExercises(page: Page, count: number) {
  await page.getByRole("button", { name: "All sets" }).click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  for (let i = 0; i < count; i++) {
    await sheet.getByRole("button", { name: "Skip exercise" }).click();
  }
  await sheet.getByRole("button", { name: "Close" }).click();
}

// ---- Invented plans and exercises, made through the API as the app would ---------------------

/** A POST as the app sends it: the session cookie and the CSRF token from `Me`. */
export async function apiPost<T>(page: Page, path: string, json: unknown): Promise<T> {
  const response = await page.request.post(path, { data: json, headers: await csrf(page) });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function csrf(page: Page) {
  const me = (await (await page.request.get("/api/v1/auth/me")).json()) as { csrf_token: string };
  return { "X-CSRF-Token": me.csrf_token };
}

export async function apiDelete(page: Page, path: string) {
  const response = await page.request.delete(path, { headers: await csrf(page) });
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
}

export async function apiPatch(page: Page, path: string, json: unknown) {
  const response = await page.request.patch(path, { data: json, headers: await csrf(page) });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
}

/** A custom exercise of this user; returns its slug. */
export async function createExercise(
  page: Page,
  exercise: { name: string; equipment: string; unilateral?: boolean },
): Promise<string> {
  const created = await apiPost<{ slug: string }>(page, "/api/v1/exercises", {
    name: exercise.name,
    equipment: exercise.equipment,
    body_region: "lower",
    measure: "weight_reps",
    is_unilateral: exercise.unilateral ?? false,
    primary_muscles: ["hamstrings"],
  });
  return created.slug;
}

type Range = [number, number];

/** One exercise of a plan: its sets alike, reps or seconds, a weight or none. */
export interface PlanExercise {
  exercise: string;
  sets: number;
  reps?: Range;
  seconds?: Range;
  kg?: string;
  rest: number;
  side?: "each";
  /** One warm-up set at 50% of the working weight. */
  warmup?: boolean;
}

/** A superset of exercises done back to back, with a rest after each round. */
export interface PlanSuperset {
  superset: { exercise: string; reps: Range; kg?: string; side?: "each" }[];
  rounds: number;
  rest: number;
}

const target = (item: { reps?: Range; seconds?: Range }) =>
  item.seconds
    ? { kind: "time", min_s: item.seconds[0], max_s: item.seconds[1] }
    : { kind: "reps", min: item.reps![0], max: item.reps![1] };

/** A rotation plan of one workout, so Today always offers it with Start workout. */
export function planOf(workout: string, items: (PlanExercise | PlanSuperset)[]) {
  return {
    name: "Invented plan",
    schedule: "rotation",
    workouts: [
      {
        id: randomUUID(),
        name: workout,
        sections: [
          {
            id: randomUUID(),
            items: items.map((item) =>
              "superset" in item
                ? {
                    type: "group",
                    id: randomUUID(),
                    kind: "superset",
                    rounds: item.rounds,
                    rest_after_round_s: item.rest,
                    members: item.superset.map((m) => ({
                      id: randomUUID(),
                      exercise: m.exercise,
                      target: target(m),
                      weight_kg: m.kg ?? null,
                      side: m.side ?? null,
                    })),
                  }
                : {
                    type: "exercise",
                    id: randomUUID(),
                    exercise: item.exercise,
                    sets: Array.from({ length: item.sets }, () => ({
                      id: randomUUID(),
                      target: target(item),
                      weight_kg: item.kg ?? null,
                      rest_s: item.rest,
                      side: item.side ?? null,
                    })),
                    warmup: { enabled: item.warmup ?? false, sets: [{ percent: 50, reps: 5 }] },
                  },
            ),
          },
        ],
      },
    ],
  };
}

// ---- Finished workouts made through sync, as a phone would send them

export interface DoneWorkout {
  /** Days back from now. */
  ago: number;
  /** Done as planned: every set at the top of its range and at the planned weight. */
  plan: ReturnType<typeof planOf>["workouts"][number];
  /** Other reps for a set, by its place among its exercise's sets. */
  reps?: (set: number) => number;
  /** Pain noted after an exercise's first set, by its slug. Needs the consent. */
  pain?: Record<string, number>;
  predicted_s?: number;
}

/** Each workout took an hour; a set starts every 90 s. */
export async function syncDone(page: Page, workouts: DoneWorkout[]) {
  const sessions = [];
  const sets = [];
  for (const { ago, plan, reps, pain, predicted_s } of workouts) {
    const id = randomUUID();
    const at = Date.now() - ago * 86_400_000;
    const iso = (after: number) => new Date(at + after * 1000).toISOString();
    sessions.push({
      id,
      workout_id: plan.id,
      workout_name: plan.name,
      snapshot: plan,
      status: "finished",
      started_at: iso(0),
      ended_at: iso(3600),
      predicted_s: predicted_s ?? null,
      client_updated_at: iso(3600),
    });
    let done = 0;
    for (const item of plan.sections.flatMap((section) => section.items)) {
      const exercises =
        item.type === "group"
          ? item.members!.map((m) => ({ ...m, sets: Array.from({ length: item.rounds! }, () => m) }))
          : [item as Required<Pick<typeof item, "id" | "exercise">> & { sets: typeof item.sets }];
      for (const { id: itemId, exercise, sets: planned } of exercises) {
        for (const [n, set] of planned!.entries()) {
          const { target, weight_kg, side } = set as {
            target: { max?: number; max_s?: number };
            weight_kg: string | null;
            side: string | null;
          };
          for (const one of side === "each" ? ["right", "left"] : [null]) {
            sets.push({
              id: randomUUID(),
              session_id: id,
              item_id: itemId,
              exercise_slug: exercise,
              set_index: n,
              kind: "working",
              side: one,
              weight_kg,
              reps: target.max === undefined ? null : (reps?.(n) ?? target.max),
              duration_s: target.max_s ?? null,
              pain: n === 0 ? (pain?.[exercise!] ?? null) : null,
              started_at: iso(done * 90),
              completed_at: iso(done * 90 + 40),
              client_updated_at: iso(done * 90 + 40),
            });
            done += 1;
          }
        }
      }
    }
  }
  const result = await apiPost<{ rejected: unknown[] }>(page, "/api/v1/sync", { sessions, sets });
  expect(result.rejected).toEqual([]);
}

/** Make the plan the active one and open Today, which offers its workout. */
export async function followPlan(page: Page, plan: ReturnType<typeof planOf>) {
  const created = await apiPost<{ id: string }>(page, "/api/v1/plans/import", { document: plan });
  await apiPost(page, `/api/v1/plans/${created.id}/activate`, {});
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start workout" })).toBeVisible();
}

/**
 * Counts every real click on the page from now on (a person's, not a script's): the taps a
 * workout costs. Read it with `taps(page)`. The app is one page, so the count survives moving
 * between screens.
 */
export async function countTaps(page: Page) {
  await page.evaluate(() => {
    const counted = window as unknown as { gtTaps: number };
    counted.gtTaps = 0;
    document.addEventListener(
      "click",
      (event) => {
        if (event.isTrusted) counted.gtTaps += 1;
      },
      true,
    );
  });
}

export function taps(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { gtTaps: number }).gtTaps);
}

/** The id of the workout open on screen, once it is open. */
export async function sessionIdOf(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/workout\/[0-9a-f-]{36}$/);
  return page.url().split("/").pop()!;
}

export interface SessionSet {
  exercise_slug: string;
  set_index: number;
  kind: string;
  side: string | null;
  weight_kg: string | null;
  reps: number | null;
  duration_s: number | null;
  rest_taken_s: number | null;
}

export interface ServerSession {
  status: string;
  sets: SessionSet[];
}

/** Types a figure as a person does: into the field, then away from it, which commits it. */
export async function typeWeight(scope: Page | Locator, kg: string) {
  const field = scope.getByLabel("weight", { exact: true });
  await field.fill(kg);
  await field.blur();
  await expect(field).toHaveValue(kg);
}

/** The workout as the server has it now (sets removed left out), or null before it has it. */
export async function readSession(page: Page, sessionId: string): Promise<ServerSession | null> {
  const response = await page.request.get(`/api/v1/sessions/${sessionId}`);
  return response.ok() ? ((await response.json()) as ServerSession) : null;
}

/** The workout as the server has it, once it holds `sets` sets (the queue sends them soon). */
export async function serverSession(
  page: Page,
  sessionId: string,
  sets: number,
): Promise<ServerSession> {
  let session: ServerSession | null = null;
  await expect
    .poll(async () => {
      session = await readSession(page, sessionId);
      return session?.sets.length ?? -1;
    })
    .toBe(sets);
  return session!;
}

/** Until nothing moves: a sheet's rise or a plate's landing would be measured mid-way. */
export async function settle(page: Page) {
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
}

/** Axe once the screen is still. */
export async function expectStillAndAccessible(page: Page) {
  await settle(page);
  await expectNoAxeViolations(page);
}

/**
 * Pairs of text that overlap on screen, by their words ("Set done" over "Last time 60 × 5").
 * Text scrolled out of a list that scrolls is not on screen and does not count.
 * Each text node's boxes are cut to its line height, as the eye reads a line: a glyph box of
 * tall display type with a tight line height reaches past its line by design. The figures in
 * the steppers are text fields and count as text too. With `allowUnderStickyBar`, text that
 * scrolls under a bar stuck to the edge of the screen with its own background, or under a
 * floating button (Lift's buttons with large text and Start over the list, by design), is hidden
 * there, not overlapped: such a pair is left out. Without it every pair counts.
 */
export function overlappingText(
  page: Page,
  within: string,
  options: { allowUnderStickyBar?: boolean } = {},
): Promise<string[]> {
  return page.evaluate(([selector, allowUnderStickyBar]) => {
    type Box = {
      text: string;
      owner: Element;
      left: number;
      right: number;
      top: number;
      bottom: number;
    };
    const root = document.querySelector(selector);
    if (!root) return [`nothing matches ${selector}`];
    const boxes: Box[][] = [];
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
    };
    /** The part of a box that its scrolling or clipping ancestors let through, if any. */
    const clipped = (box: Box, from: Element): Box | null => {
      let { left, right, top, bottom } = box;
      for (let at: Element | null = from; at && at !== document.body; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const frame = at.getBoundingClientRect();
        left = Math.max(left, frame.left);
        right = Math.min(right, frame.right);
        top = Math.max(top, frame.top);
        bottom = Math.min(bottom, frame.bottom);
      }
      return right > left && bottom > top ? { ...box, left, right, top, bottom } : null;
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      const parent = node.parentElement;
      if (!text || !parent || !visible(parent)) continue;
      const lineHeight = parseFloat(getComputedStyle(parent).lineHeight);
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      const shown = rects.flatMap((r) => {
        const height = Number.isNaN(lineHeight) ? r.height : Math.min(r.height, lineHeight);
        const middle = r.top + r.height / 2;
        const box = {
          text,
          owner: parent,
          left: r.left,
          right: r.right,
          top: middle - height / 2,
          bottom: middle + height / 2,
        };
        return clipped(box, parent) ?? [];
      });
      if (shown.length > 0) boxes.push(shown);
    }
    for (const input of root.querySelectorAll("input")) {
      if (!input.value || !visible(input)) continue;
      const r = input.getBoundingClientRect();
      boxes.push([
        { text: input.value, owner: input, left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      ]);
    }
    const found: string[] = [];
    /**
     * A bar stuck to an edge with a background of its own, or a button or link with one that
     * floats in a bar without (as Start does), which content scrolls under.
     */
    const stuckBar = (el: Element | null): Element | null => {
      let floating = false;
      for (let at = el; at && at !== root; at = at.parentElement) {
        const style = getComputedStyle(at);
        const opaque = !/rgba\(.*,\s*0\)|transparent/.test(style.backgroundColor);
        floating ||= opaque && at.matches("button, a");
        const stuck = style.position === "sticky" || style.position === "fixed";
        if (stuck && (opaque || floating)) return at;
      }
      return null;
    };
    /** Whichever of the two is drawn on top there sits in a stuck bar the other is not in. */
    const hiddenUnder = (a: Box, b: Box, x: number, y: number) => {
      if (!allowUnderStickyBar) return false;
      const bar = stuckBar(document.elementFromPoint(x, y));
      return bar !== null && bar.contains(a.owner) !== bar.contains(b.owner);
    };
    // Half a pixel of slack for sub-pixel rounding.
    const meet = (a: Box, b: Box) => {
      const left = Math.max(a.left, b.left);
      const right = Math.min(a.right, b.right);
      const top = Math.max(a.top, b.top);
      const bottom = Math.min(a.bottom, b.bottom);
      return (
        right - left > 0.5 &&
        bottom - top > 0.5 &&
        !hiddenUnder(a, b, (left + right) / 2, (top + bottom) / 2)
      );
    };
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const hit = boxes[i]!.find((a) => boxes[j]!.some((b) => meet(a, b)));
        if (hit) found.push(`"${hit.text}" overlaps "${boxes[j]![0]!.text}"`);
      }
    }
    return found;
  }, [within, options.allowUnderStickyBar ?? false] as const);
}

// The app uses the device's own font. Linux in CI has none of a phone's and takes one much wider, so
// lines wrap that would not on a usual phone. Arial, or Liberation Sans in its place there, has the same
// widths everywhere, so what is measured here is the same on every machine.
export async function usualFont(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () =>
      document.documentElement.style.setProperty("--font", "Arial, sans-serif"),
    );
  });
}

/**
 * The browser's own text size, not the page's: it is what an `em` in a media query follows, so
 * only this shows what someone with large text sees.
 */
export async function textSize(page: Page, percent: number) {
  const client = await page.context().newCDPSession(page);
  await client.send("Page.enable");
  await client.send("Page.setFontSizes", { fontSizes: { standard: (16 * percent) / 100 } });
}

/** Fill the phone's storage, as far as the page can tell; `repairStorage` empties it again. */
export async function breakStorage(page: Page) {
  await page.evaluate(() => {
    const kept = window as unknown as { gtPut?: IDBObjectStore["put"] };
    kept.gtPut ??= IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
}

export async function repairStorage(page: Page) {
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = (window as unknown as { gtPut: IDBObjectStore["put"] }).gtPut;
  });
}

/**
 * The app is left and come back to, as the browser tells it: hidden, then visible again. Headless
 * Chromium keeps every tab "visible", so switching tabs alone says nothing.
 */
export async function comeBack(page: Page) {
  await page.evaluate(() => {
    for (const state of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    }
    window.dispatchEvent(new Event("focus"));
  });
}
