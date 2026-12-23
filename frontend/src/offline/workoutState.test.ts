import { type Known, stateOf } from "./workoutState";

const going: Known = {
  here: "active",
  unsent: false,
  reopened: false,
  server: "active",
};

test.each<[string, Partial<Known>, string]>([
  ["started here, never sent", { unsent: true, server: null }, "active"],
  ["going on here and there", {}, "active"],
  ["finished on another device", { server: "finished" }, "finished"],
  ["the same, with a change here not sent yet", { server: "finished", unsent: true }, "finished"],
  ["finished here, not sent yet", { here: "finished", unsent: true }, "finished"],
  ["reopened here, not sent yet", { server: "finished", unsent: true, reopened: true }, "reopened"],
  ["deleted on another device", { server: "none" }, "deleted"],
  ["not on the server, with something to send", { server: "none", unsent: true }, "active"],
])("%s", (_, known, state) => {
  expect(stateOf({ ...going, ...known })).toBe(state);
});
