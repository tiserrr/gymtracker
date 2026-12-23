// The server's side of one plan, small: revisions one after another, a change only on the newest
// one (409 otherwise), and the newest one undone. The full rules of undo are the backend's tests.
import { applyOps, type PlanDocument, type PlanOp } from "../features/plan/ops";
import { json } from "./render";

export class PlanStore {
  document: PlanDocument;
  revision = 1;
  /** The ops of every change that arrived, also of those refused. */
  sent: PlanOp[][] = [];
  #before = new Map<string, PlanDocument>();

  constructor(document: PlanDocument) {
    this.document = document;
  }

  get revisionId() {
    return `rev-${this.revision}`;
  }

  /** Make a new revision, as another device does too. */
  change(ops: PlanOp[]) {
    this.#save(applyOps(this.document, ops));
  }

  /** Answers PATCH; `plan` says how the plan is sent. */
  patch(body: string, plan: () => unknown): Response {
    const { ops, base_revision_id: base } = JSON.parse(body) as {
      ops: PlanOp[];
      base_revision_id: string;
    };
    this.sent.push(ops);
    if (base !== this.revisionId) return refused("plan_changed", 409);
    try {
      this.change(ops);
    } catch (error) {
      return refused((error as Error).message, 422);
    }
    return json(plan());
  }

  undo(revisionId: string, plan: () => unknown): Response {
    if (revisionId !== this.revisionId) throw new Error("Only the newest revision is undone here");
    this.#save(this.#before.get(revisionId)!);
    return json(plan());
  }

  #save(next: PlanDocument) {
    this.revision += 1;
    this.#before.set(this.revisionId, this.document);
    this.document = next;
  }
}

export const refused = (code: string, status: number) =>
  json({ error: { code, detail: null } }, status);
