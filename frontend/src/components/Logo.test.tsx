import { render, screen } from "@testing-library/react";

import { Logo } from "./Logo";

test.each(["menu", "small", "large"] as const)("the %s logo is one image named GymTracker", (size) => {
  const { container } = render(<Logo size={size} />);
  expect(screen.getAllByRole("img")).toHaveLength(1);
  expect(screen.getByRole("img", { name: "GymTracker" })).toBeInTheDocument();
  // The drawings inside are decoration of that one image.
  for (const svg of container.querySelectorAll("svg")) expect(svg).toHaveAttribute("aria-hidden", "true");
});

test("only the menu logo carries the plate icon", () => {
  const { container, rerender } = render(<Logo size="menu" />);
  expect(container.querySelectorAll("svg")).toHaveLength(2);
  rerender(<Logo size="large" />);
  expect(container.querySelectorAll("svg")).toHaveLength(1);
});

test("two logos on one page keep their clip paths apart", () => {
  const { container } = render(
    <>
      <Logo size="menu" />
      <Logo size="large" />
    </>,
  );
  const ids = [...container.querySelectorAll("clipPath")].map((clip) => clip.id);
  expect(new Set(ids).size).toBe(ids.length);
});
