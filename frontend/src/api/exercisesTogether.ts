// Exercises by slug, in as few requests as possible. A plan names about 20 exercises, and each row
// asks for its own; what is asked for in the same moment goes to the server as one request.
import { api } from "./client";
import type { components } from "./schema";

type ExerciseSummary = components["schemas"]["ExerciseSummary"];

/** The most the server takes at once (`MAX_SLUGS` in exercises/routes.py). */
const MAX_SLUGS = 100;

interface Round {
  slugs: Set<string>;
  found: Promise<Map<string, ExerciseSummary>>;
}

/** The request that is still being put together, if any. */
let gathering: Round | null = null;

function startRound(): Round {
  const slugs = new Set<string>();
  // Sent once the code that asks has run to its end: a screen asks for all of its rows in one go.
  const found = Promise.resolve().then(async () => {
    if (gathering?.slugs === slugs) gathering = null;
    const params = new URLSearchParams([...slugs].map((slug) => ["slug", slug]));
    const exercises = await api<ExerciseSummary[]>(`/api/v1/exercises?${params}`);
    return new Map(exercises.map((exercise) => [exercise.slug, exercise]));
  });
  return { slugs, found };
}

/** The exercise as a list shows it, or null if it is not there (someone deleted their own one). */
export async function exerciseTogether(slug: string): Promise<ExerciseSummary | null> {
  if (!gathering || gathering.slugs.size >= MAX_SLUGS) gathering = startRound();
  const round = gathering;
  round.slugs.add(slug);
  return (await round.found).get(slug) ?? null;
}
