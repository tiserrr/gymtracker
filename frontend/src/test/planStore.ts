// The server's side of one plan, small: revisions one after another, a change only on the newest
// one (409 otherwise), one sent again made once, and the newest one undone. The full rules of undo
// are the backend's tests.
import { applyOps, type PlanDocument, type PlanOp } from "../features/plan/ops";
import { json } from "./render";

export class PlanStore {
  document: PlanDocument;
  revision = 1;
  revisionId = "rev-1";
  /** The ops of every change that arrived, also of those refused. */
  sent: PlanOp[][] = [];
  #before = new Map<string, PlanDocument>();

  /** Every revision made here, oldest first. */
  get made() {
    return [...this.#before.keys()];
  }

  constructor(document: PlanDocument) {
    this.document = document;
  }

  /** Make a new revision, as another device does too. */
  change(ops: PlanOp[], revisionId?: string) {
    this.#save(applyOps(this.document, ops), revisionId);
  }

  /** Answers PATCH; `plan` says how the plan is sent. */
  patch(body: string, plan: () => unknown): Response {
    const { ops, base_revision_id: base, revision_id: id } = JSON.parse(body) as {
      ops: PlanOp[];
      base_revision_id: string;
      revision_id: string;
    };
    this.sent.push(ops);
    if (this.#before.has(id)) return json(plan()); // sent again: made once
    if (base !== this.revisionId) return refused("plan_changed", 409);
    try {
      this.change(ops, id);
    } catch (error) {
      return refused((error as Error).message, 422);
    }
    return json(plan());
  }

  undo(revisionId: string, plan: () => unknown, body = "{}"): Response {
    const { revision_id: id } = JSON.parse(body) as { revision_id?: string };
    if (id && this.#before.has(id)) return json(plan());
    if (revisionId !== this.revisionId) throw new Error("Only the newest revision is undone here");
    this.#save(this.#before.get(revisionId)!, id);
    return json(plan());
  }

  #save(next: PlanDocument, id?: string) {
    this.revision += 1;
    this.revisionId = id ?? `rev-${this.revision}`;
    this.#before.set(this.revisionId, this.document);
    this.document = next;
  }
}

export const refused = (code: string, status: number) =>
  json({ error: { code, detail: null } }, status);
