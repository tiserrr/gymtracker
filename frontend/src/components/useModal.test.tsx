import { render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";

import { Dialog } from "./Dialog";

/** Opens the dialog from a timer: like an answer from the server, not inside a click. */
function OpensLater() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(timer);
  }, []);
  return open ? (
    <Dialog labelledBy="question" onClose={() => {}}>
      <p id="question">Sure?</p>
      <button type="button">Keep</button>
    </Dialog>
  ) : null;
}

test("the focus is inside as soon as the modal is on the page", async () => {
  let focused: Element | null = null;
  const observer = new MutationObserver(() => {
    if (screen.queryByRole("dialog")) focused ??= document.activeElement;
  });
  observer.observe(document.body, { childList: true, subtree: true });

  render(<OpensLater />);
  const keep = await screen.findByRole("button", { name: "Keep" });
  observer.disconnect();
  expect(focused).toBe(keep);
});
