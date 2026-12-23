// A workout the user deleted, with the server's answer already in: what another tab, or a delete
// a while ago, leaves on this phone.
import { rememberedUser } from "../offline/db";
import { endDelete, startDelete } from "../offline/queue";
import { setMeta } from "./meta";
import { fakeMe } from "./render";

/** Call it in turn where the test has saves under way, as the app does. */
export async function userDeleted(sessionId: string): Promise<void> {
  if (!(await rememberedUser())) await setMeta("me", fakeMe);
  const [id] = await startDelete(sessionId);
  await endDelete(id!, 0);
  await endDelete(id!, 0); // the second DELETE, if there had to be one
}
