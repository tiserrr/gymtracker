// What state a workout is in, from everything this phone knows about it: the one place that
// decides it (ADR 0007). Today, its figures, the prepared workouts, what can be resumed and the
// open workout all go by this.
//
// The server keeps a finished workout finished until a person reopens it. So a workout still going
// on here that was finished on another device is finished, whatever change of it waits to be sent:
// this is what the server will keep once it hears (`fixtures/session-status-cases.json` holds both
// to it).

export type Status = "active" | "finished";
/** "reopened": going on again, which the server has not heard yet. */
export type State = Status | "reopened" | "deleted";

export interface Known {
  /** As it was last saved on this phone; null: it is not here. */
  here: Status | null;
  /** Something of it has not reached the server. */
  unsent: boolean;
  /** A person reopened it on this phone, which the server has not heard yet. */
  reopened: boolean;
  /** What the server last said it has; null: it never said. */
  server: Status | "none" | null;
  /** The user deleted it here. */
  deleting: boolean;
}

export function stateOf({ here, unsent, reopened, server, deleting }: Known): State {
  if (deleting) return "deleted";
  if (here === "finished") return "finished";
  if (reopened) return "reopened";
  if (server === "none" && !unsent) return "deleted"; // on another device
  return server === "finished" ? "finished" : "active";
}
