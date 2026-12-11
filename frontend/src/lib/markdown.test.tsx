import { render, screen } from "@testing-library/react";

import { Markdown } from "./markdown";

test("renders headings, paragraphs, lists and emphasis", () => {
  const { container } = render(
    <Markdown
      source={"## Week\n\nTrain **three** days, *rest* the others.\nSecond line.\n\n- Monday\n- Friday\n\n1. Warm up\n2. Lift"}
      headingLevel={3}
    />,
  );
  expect(screen.getByRole("heading", { level: 3, name: "Week" })).toBeVisible();
  expect(container.querySelector("strong")).toHaveTextContent("three");
  expect(container.querySelector("em")).toHaveTextContent("rest");
  expect(container.querySelector("br")).not.toBeNull();
  expect(container.querySelectorAll("ul li")).toHaveLength(2);
  expect(container.querySelectorAll("ol li")).toHaveLength(2);
});

test("raw HTML is shown as text, never run", () => {
  const { container } = render(
    <Markdown source={'<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">'} />,
  );
  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByText("<script>alert(1)</script>")).toBeVisible();
  expect(screen.getByText('<img src=x onerror="alert(2)">')).toBeVisible();
});

test("links are text: no javascript: or other URLs become clickable", () => {
  const { container } = render(<Markdown source="[click](javascript:alert(1))" />);
  expect(container.querySelector("a")).toBeNull();
  expect(screen.getByText("[click](javascript:alert(1))")).toBeVisible();
});
