import cases from "../../../fixtures/plate-cases.json";
import { addSession, recordIds, withLive, type Marks, type SetFact } from "./bests";

interface Row {
  id: string;
  kg: string | null;
  reps: number | null;
  side: "left" | "right" | null;
  seconds: number | null;
  meters: number | null;
}

function facts(rows: Row[]): SetFact[] {
  return rows.map((row) => ({ ...row }));
}

function set(id: string, kg: string | null, reps: number | null, more: Partial<SetFact> = {}): SetFact {
  return { id, side: null, kg, reps, seconds: null, meters: null, ...more };
}

describe("personal bests, the shared cases", () => {
  test.each(cases.bests)("$name", (testCase) => {
    let marks: Marks | null = null;
    const records = new Set<string>();
    for (const session of testCase.sessions) {
      const sets = facts(session as Row[]);
      for (const id of recordIds(marks, sets)) records.add(id);
      marks = addSession(marks, sets);
    }
    expect(records).toEqual(new Set(testCase.records));
  });
});

describe("addSession", () => {
  test("a first session without sets only counts the session", () => {
    expect(addSession(null, [])).toEqual({
      start_kg: null, left_kg: null, right_kg: null, reps: null, seconds: null, meters: null, sessions: 1,
    });
  });

  test("the start is the best after the first session in which both sides have a weight", () => {
    const first = addSession(null, [set("a", "20", 8, { side: "right" })]);
    expect([first.start_kg, first.right_kg, first.left_kg]).toEqual([null, "20.000", null]);
    const second = addSession(first, [set("b", "17.5", 8, { side: "left" })]);
    expect([second.start_kg, second.left_kg, second.right_kg]).toEqual(["17.500", "17.500", "20.000"]);
    const third = addSession(second, [set("c", "30", 8)]);
    expect([third.start_kg, third.left_kg, third.right_kg, third.sessions]).toEqual(["17.500", "30.000", "30.000", 3]);
  });

  test("sets that do not count for the weight leave it alone, the other bests still count", () => {
    const m = addSession(null, [
      set("a", "0", 5), set("b", "60", 0), set("c", null, 5), set("d", "60", null),
      set("e", null, null, { seconds: 45, meters: 600 }),
      set("f", null, 12, { seconds: 0, meters: 0 }),
    ]);
    expect([m.start_kg, m.left_kg, m.right_kg]).toEqual([null, null, null]);
    expect([m.reps, m.seconds, m.meters]).toEqual([12, 45, 600]);
    const next = addSession(m, [set("g", null, 9, { seconds: 30, meters: 700 })]);
    expect([next.reps, next.seconds, next.meters]).toEqual([12, 45, 700]);
  });

  test("a lower weight keeps the higher one", () => {
    const m = addSession(addSession(null, [set("a", "80", 5)]), [set("b", "70", 5)]);
    expect([m.left_kg, m.right_kg, m.start_kg]).toEqual(["80.000", "80.000", "80.000"]);
  });
});

describe("withLive", () => {
  test("bests include today's sets, start and sessions stay", () => {
    const before = addSession(null, [set("a", "60", 5)]);
    const live = withLive(before, [set("b", "70", 5)]);
    expect(live).toEqual({ ...before, left_kg: "70.000", right_kg: "70.000" });
  });

  test("without marks nothing is the start", () => {
    const live = withLive(null, [set("a", "70", 5)]);
    expect([live.start_kg, live.sessions, live.left_kg]).toEqual([null, 0, "70.000"]);
  });
});

describe("recordIds", () => {
  const weighted = addSession(null, [set("a", "60", 5)]);

  test("the first set that reaches the session's best, and only if it beats the lift's best", () => {
    expect(recordIds(weighted, [set("b", "65", 5), set("c", "70", 5), set("d", "70", 5)])).toEqual(new Set(["c"]));
    expect(recordIds(weighted, [set("b", "60", 5)])).toEqual(new Set());
    expect(recordIds(weighted, [set("b", "70", 5), set("c", "50", 5)])).toEqual(new Set(["b"]));
  });

  test("a first weighted session, or no marks at all, sets no record", () => {
    expect(recordIds(null, [set("a", "60", 5)])).toEqual(new Set());
    expect(recordIds(addSession(null, [set("a", null, 12)]), [set("b", "60", 5)])).toEqual(new Set());
  });

  test("a session without weight after weighted ones sets no record", () => {
    expect(recordIds(weighted, [set("b", null, 30)])).toEqual(new Set());
  });

  test("a one-sided lift needs both sides above the old best", () => {
    const sided = addSession(addSession(null, [set("a", "20", 8, { side: "right" })]), [set("b", "20", 8, { side: "left" })]);
    expect(recordIds(sided, [set("c", "25", 8, { side: "right" })])).toEqual(new Set());
    expect(recordIds(sided, [set("c", "25", 8, { side: "right" }), set("d", "22", 8, { side: "left" })])).toEqual(new Set(["d"]));
    const half = addSession(null, [set("a", "20", 8, { side: "right" })]);
    expect(recordIds(half, [set("b", "30", 8, { side: "left" })])).toEqual(new Set());
  });

  test("without weight: most reps, then longest time, then longest distance", () => {
    const m = addSession(null, [set("a", null, 10, { seconds: 40, meters: 500 })]);
    expect(recordIds(m, [set("b", null, 12), set("c", null, 12)])).toEqual(new Set(["b"]));
    expect(recordIds(m, [set("b", null, 9, { seconds: 50 })])).toEqual(new Set(["b"]));
    expect(recordIds(m, [set("b", null, 9, { meters: 600 })])).toEqual(new Set(["b"]));
    expect(recordIds(m, [set("b", null, 9, { seconds: 40, meters: 500 })])).toEqual(new Set());
    expect(recordIds(m, [set("b", null, null)])).toEqual(new Set());
  });

  test("a best that did not exist before is no record", () => {
    const m = addSession(null, [set("a", null, 10)]);
    expect(recordIds(m, [set("b", null, 10, { seconds: 90 })])).toEqual(new Set());
  });
});
