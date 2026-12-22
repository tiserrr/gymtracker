// The stand-in server and the phone's own expectation, over the server's table of what it keeps
// (`fixtures/session-status-cases.json`, also run by backend/tests/test_session_status.py).
import cases from "../../../fixtures/session-status-cases.json";
import { stateOf } from "../offline/workoutState";
import { type SessionRow, syncRows } from "./syncServer";

const START = Date.parse("2026-12-07T18:00:00Z");
const at = (minutes: number | null) =>
  minutes === null ? null : new Date(START + minutes * 60_000).toISOString();

interface Version {
  status: string;
  ended: number | null;
  changed: number;
  reopens?: boolean;
}
const row = (version: Version, workout_name: string) =>
  ({
    id: "s-1",
    workout_name,
    status: version.status,
    ended_at: at(version.ended),
    client_updated_at: at(version.changed)!,
    reopens: version.reopens,
  }) as SessionRow;

test.each(cases.cases)("the stand-in, as the server: $name", ({ stored, sent, kept }) => {
  const server = syncRows();
  server.sync({ sessions: [row(stored, "stored")], sets: [] });
  const answer = server.sync({ sessions: [row(sent, "sent")], sets: [] });

  const now = { id: "s-1", status: kept.status, ended_at: at(kept.ended) };
  expect(answer.sessions).toEqual([now]);
  expect(server.sessions.get("s-1")).toMatchObject({
    ...now,
    workout_name: kept.fields,
    client_updated_at: at(Math.max(stored.changed, sent.changed)),
  });
});

// Before it is sent the phone must already say what the server will keep: for a change made after
// what the server has, by this version of the app.
const foreseen = cases.cases.filter(
  ({ stored, sent }) =>
    sent.changed > stored.changed &&
    "reopens" in sent &&
    ![stored.status, sent.status].includes("abandoned"),
);
test.each(foreseen)("the phone foresees it: $name", ({ stored, sent, kept }) => {
  const state = stateOf({
    here: sent.status as "active" | "finished",
    unsent: true,
    reopened: sent.reopens === true,
    server: stored.status as "active" | "finished",
    deleting: false,
  });
  expect(state === "reopened" ? "active" : state).toBe(kept.status);
});
