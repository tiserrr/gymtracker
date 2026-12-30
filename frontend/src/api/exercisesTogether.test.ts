import { exerciseSummary } from "../test/workoutFixtures";
import { json } from "../test/render";
import { exerciseTogether } from "./exercisesTogether";

/** A server that knows every exercise but "gone"; `asked` lists the slugs of each request. */
function server() {
  const asked: string[][] = [];
  const answer = { broken: false };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const slugs = new URL(input, "http://localhost").searchParams.getAll("slug");
      asked.push(slugs);
      if (answer.broken) throw new TypeError("Failed to fetch");
      return json(slugs.filter((slug) => slug !== "gone").map((slug) => exerciseSummary(slug, slug.toUpperCase())));
    }),
  );
  return { asked, answer };
}

test("what is asked for in the same moment is one request, each exercise once", async () => {
  const { asked } = server();

  const found = await Promise.all(["squat", "row", "squat"].map(exerciseTogether));

  expect(found.map((exercise) => exercise?.name)).toEqual(["SQUAT", "ROW", "SQUAT"]);
  expect(asked).toEqual([["squat", "row"]]);
});

test("what is asked for later is a request of its own", async () => {
  const { asked } = server();

  await exerciseTogether("squat");
  await exerciseTogether("row");

  expect(asked).toEqual([["squat"], ["row"]]);
});

test("an exercise that is not there is null, and the others still come", async () => {
  server();

  const found = await Promise.all(["gone", "row"].map(exerciseTogether));

  expect(found.map((exercise) => exercise?.name)).toEqual([undefined, "ROW"]);
  expect(found[0]).toBeNull();
});

test("more than the server takes at once go in several requests", async () => {
  const { asked } = server();
  const slugs = Array.from({ length: 130 }, (_, n) => `move-${n}`);

  const found = await Promise.all(slugs.map(exerciseTogether));

  expect(found.map((exercise) => exercise?.slug)).toEqual(slugs);
  expect(asked.map((one) => one.length)).toEqual([100, 30]);
});

test("no answer fails all of that request, and the next one asks again", async () => {
  const { answer } = server();
  answer.broken = true;
  const failed = await Promise.allSettled(["squat", "row"].map(exerciseTogether));
  expect(failed.map((one) => one.status)).toEqual(["rejected", "rejected"]);

  answer.broken = false;
  expect((await exerciseTogether("squat"))?.name).toBe("SQUAT");
});
