/** How long a tap that leaves the workout waits: for the send (Done), or for the phone to save. */
const WAIT_MS = 1500;

/** What `work` answers; false if it fails or takes longer than that. */
export async function inTime(work: Promise<boolean>): Promise<boolean> {
  let timer = 0;
  const late = new Promise<boolean>((resolve) => {
    timer = window.setTimeout(() => resolve(false), WAIT_MS);
  });
  try {
    return await Promise.race([work.catch(() => false), late]);
  } finally {
    window.clearTimeout(timer);
  }
}
