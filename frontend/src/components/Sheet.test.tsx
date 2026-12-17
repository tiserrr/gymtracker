import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Sheet } from "./Sheet";

function Harness({ side, onClose }: { side?: boolean; onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Other day
      </button>
      {open && (
        <Sheet
          title="Pick a day"
          side={side}
          onClose={() => {
            setOpen(false);
            onClose?.();
          }}
        >
          <button type="button">Day B</button>
          <button type="button">Day C</button>
        </Sheet>
      )}
    </>
  );
}

/** Pretends the window is `width` pixels wide for `(min-width: …px)` queries. */
function stubWidth(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

async function open() {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Other day" }));
  return user;
}

test("is a modal dialog named by its title, with focus inside", async () => {
  await open();
  const sheet = screen.getByRole("dialog", { name: "Pick a day" });
  expect(sheet).toHaveAttribute("aria-modal", "true");
  expect(sheet).toContainElement(document.activeElement as HTMLElement);
});

test("Tab stays inside the sheet", async () => {
  const user = await open();
  expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  await user.tab();
  await user.tab();
  expect(screen.getByRole("button", { name: "Day C" })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  await user.tab({ shift: true });
  expect(screen.getByRole("button", { name: "Day C" })).toHaveFocus();
});

test("Escape closes it and gives the focus back", async () => {
  const user = await open();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Other day" })).toHaveFocus();
});

test("Close closes it and gives the focus back", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Other day" })).toHaveFocus();
});

test("dragging the grabber down 120 px closes it; less springs back", async () => {
  await open();
  const grabber = document.querySelector(".modal__grabber")!;
  const panel = screen.getByRole("dialog").querySelector(".modal__panel") as HTMLElement;

  fireEvent.pointerDown(grabber, { clientY: 300, pointerId: 1 });
  fireEvent.pointerMove(grabber, { clientY: 419, pointerId: 1 });
  expect(panel.style.transform).toBe("translateY(119px)");
  fireEvent.pointerUp(grabber, { clientY: 419, pointerId: 1 });
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(panel.style.transform).toBe("");

  // Dragging up does not lift the sheet.
  fireEvent.pointerDown(grabber, { clientY: 300, pointerId: 1 });
  fireEvent.pointerMove(grabber, { clientY: 200, pointerId: 1 });
  expect(panel.style.transform).toBe("translateY(0px)");
  fireEvent.pointerCancel(grabber, { pointerId: 1 });

  // A move without a press first does nothing.
  fireEvent.pointerMove(grabber, { clientY: 900, pointerId: 1 });
  expect(panel.style.transform).toBe("");

  fireEvent.pointerDown(grabber, { clientY: 300, pointerId: 1 });
  fireEvent.pointerMove(grabber, { clientY: 420, pointerId: 1 });
  fireEvent.pointerUp(grabber, { clientY: 420, pointerId: 1 });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Other day" })).toHaveFocus();
});

test("from 900 px it is a centred dialog without a grabber", async () => {
  stubWidth(1000);
  await open();
  const sheet = screen.getByRole("dialog");
  expect(sheet).toHaveClass("modal--dialog");
  expect(document.querySelector(".modal__grabber")).toBeNull();
});

test("under 900 px it is a sheet from the bottom", async () => {
  stubWidth(390);
  await open();
  expect(screen.getByRole("dialog")).toHaveClass("modal--sheet");
});

test("side: a panel on the right on the desktop, still a sheet on the phone", async () => {
  stubWidth(1440);
  const user = userEvent.setup();
  const { unmount } = render(<Harness side />);
  await user.click(screen.getByRole("button", { name: "Other day" }));
  expect(screen.getByRole("dialog")).toHaveClass("modal--side");
  unmount();

  stubWidth(390);
  render(<Harness side />);
  await user.click(screen.getByRole("button", { name: "Other day" }));
  expect(screen.getByRole("dialog")).toHaveClass("modal--sheet");
});
