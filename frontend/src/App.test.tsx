import { render, screen } from "@testing-library/react";

import { App } from "./App";

test("renders root without crashing", () => {
  render(<App />);

  expect(screen.getByRole("main")).toBeInTheDocument();
});
