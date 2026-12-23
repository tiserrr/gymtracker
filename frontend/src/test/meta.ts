import { db } from "../offline/db";

/** Put a value in this device's `meta` store as it is: what an earlier visit or another tab left. */
export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put("meta", value, key);
}
