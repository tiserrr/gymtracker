import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderScreen } from "../test/render";
import { Row } from "./Row";

test("a plain row shows its parts, with no role of its own", () => {
  render(<Row leading={<span>L</span>} title="Time zone" detail="Your clock" trailing="Berlin" />);
  expect(screen.getByText("Time zone")).toBeInTheDocument();
  expect(screen.getByText("Your clock")).toBeInTheDocument();
  expect(screen.getByText("Berlin")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("with onClick the whole row is one button", async () => {
  const user = userEvent.setup();
  const onClick = vi.fn();
  render(<Row title="Day C" detail="Friday, 44 minutes" onClick={onClick} />);
  await user.click(screen.getByText("Friday, 44 minutes"));
  expect(onClick).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: /Day C/ })).toBeInTheDocument();
});

test("with to the whole row is one link", async () => {
  const user = userEvent.setup();
  const { router } = renderScreen(<Row title="Home" to={{ to: "/" }} />);
  const link = await screen.findByRole("link", { name: "Home" });
  await user.click(link);
  expect(await screen.findByText("Home marker")).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/");
});

test("the chosen row of a list is current", () => {
  render(
    <>
      <Row title="Day B" onClick={() => {}} current />
      <Row title="Day C" onClick={() => {}} />
    </>,
  );
  expect(screen.getByRole("button", { name: "Day B" })).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("button", { name: "Day C" })).not.toHaveAttribute("aria-current");
});
