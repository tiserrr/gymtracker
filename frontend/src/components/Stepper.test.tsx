import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Stepper } from "./Stepper";

function Harness({
  start = 135,
  min,
  max,
  onChange,
}: {
  start?: number | null;
  min?: number;
  max?: number;
  onChange?: (value: number | null) => void;
}) {
  const [value, setValue] = useState<number | null>(start);
  return (
    <Stepper
      label="weight"
      unit="lb"
      value={value}
      step={5}
      min={min}
      max={max}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

afterEach(() => {
  vi.useRealTimers();
});

test("the buttons move by one step and the typed value is kept exactly", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const input = screen.getByLabelText("weight");

  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(input).toHaveValue("140");
  await user.click(screen.getByRole("button", { name: "Less weight" }));
  await user.click(screen.getByRole("button", { name: "Less weight" }));
  expect(input).toHaveValue("130");

  await user.clear(input);
  await user.type(input, "137.5{Enter}");
  expect(input).toHaveValue("137.5");
});

test("the keyboard moves one step per press", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  screen.getByRole("button", { name: "More weight" }).focus();
  await user.keyboard("{Enter}");
  await user.keyboard(" ");
  expect(screen.getByLabelText("weight")).toHaveValue("145");
});

test("a typed comma is a decimal point: 62,5 is 62.5", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  const input = screen.getByLabelText("weight");
  await user.clear(input);
  await user.type(input, "62,5");
  await user.tab();
  expect(onChange).toHaveBeenLastCalledWith(62.5);
  expect(input).toHaveValue("62.5");
});

test("an emptied field is no value, and the figure opens the number keypad", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  const input = screen.getByLabelText("weight");
  expect(input).toHaveAttribute("inputmode", "decimal");
  await user.clear(input);
  await user.tab();
  expect(onChange).toHaveBeenLastCalledWith(null);
  expect(input).toHaveValue("");
});

test("something that is not a number is dropped and the value stays", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  const input = screen.getByLabelText("weight");
  await user.clear(input);
  await user.type(input, "abc{Enter}");
  expect(onChange).not.toHaveBeenCalled();
  expect(input).toHaveValue("135");
});

test("with no value yet, plus starts from the lowest value", async () => {
  const user = userEvent.setup();
  render(<Harness start={null} min={20} />);
  expect(screen.getByLabelText("weight")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(screen.getByLabelText("weight")).toHaveValue("25");
});

test("never goes below zero by default", async () => {
  const user = userEvent.setup();
  render(<Harness start={0} />);

  expect(screen.getByRole("button", { name: "Less weight" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(screen.getByLabelText("weight")).toHaveValue("5");
});

test("holding repeats after 400 ms, then every 90 ms, and stops on release", () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  render(<Harness start={100} onChange={onChange} />);
  const more = screen.getByRole("button", { name: "More weight" });

  fireEvent.pointerDown(more);
  expect(onChange).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(399));
  expect(onChange).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(1));
  expect(onChange).toHaveBeenCalledTimes(2);
  act(() => vi.advanceTimersByTime(90 * 3));
  expect(onChange).toHaveBeenCalledTimes(5);
  expect(screen.getByLabelText("weight")).toHaveValue("125");

  fireEvent.pointerUp(more);
  // The click that ends a press is not one more step.
  fireEvent.click(more);
  act(() => vi.advanceTimersByTime(1000));
  expect(onChange).toHaveBeenCalledTimes(5);
});

test("holding stops at the highest and at the lowest value", () => {
  vi.useFakeTimers();
  render(<Harness start={90} min={80} max={100} />);
  const input = screen.getByLabelText("weight");

  fireEvent.pointerDown(screen.getByRole("button", { name: "More weight" }));
  act(() => vi.advanceTimersByTime(2000));
  expect(input).toHaveValue("100");
  expect(screen.getByRole("button", { name: "More weight" })).toBeDisabled();

  fireEvent.pointerDown(screen.getByRole("button", { name: "Less weight" }));
  act(() => vi.advanceTimersByTime(2000));
  fireEvent.pointerLeave(screen.getByRole("button", { name: "Less weight" }));
  expect(input).toHaveValue("80");
});

test("names read well when given, and the list size is smaller", () => {
  render(
    <Stepper
      label="reps"
      value={8}
      step={1}
      size="list"
      lessLabel="Fewer reps"
      moreLabel="More reps"
      onChange={() => {}}
    />,
  );
  expect(screen.getByRole("button", { name: "Fewer reps" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "More reps" }).closest(".stepper")).toHaveClass(
    "stepper--list",
  );
});

test.each(["pointerLeave", "pointerCancel"] as const)(
  "a press that ends with %s does not swallow the next click",
  (end) => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(<Harness start={100} onChange={onChange} />);
    const more = screen.getByRole("button", { name: "More weight" });

    fireEvent.pointerDown(more);
    fireEvent[end](more);
    expect(onChange).toHaveBeenCalledTimes(1);
    // A click with no press before it (assistive technology) is one step.
    fireEvent.click(more);
    expect(onChange).toHaveBeenCalledTimes(2);
  },
);

test("in the workout the figure can come first, and Tab follows it: figure, minus, plus", () => {
  render(<Stepper label="weight" unit="kg" value={75} step={2.5} figureFirst onChange={() => {}} />);

  const figure = screen.getByLabelText("weight");
  const less = screen.getByRole("button", { name: "Less weight" });
  const more = screen.getByRole("button", { name: "More weight" });
  expect(figure.compareDocumentPosition(less) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(less.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a figure can have words of its own, read back the same way", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  render(
    <Stepper
      label="Rest"
      value={90}
      step={15}
      max={900}
      onChange={onChange}
      format={clock}
      read={(typed) => {
        const [minutes, seconds] = typed.split(":");
        return seconds === undefined ? Number(minutes) : Number(minutes) * 60 + Number(seconds);
      }}
    />,
  );
  const input = screen.getByLabelText("Rest");
  expect(input).toHaveValue("1:30");
  await user.clear(input);
  await user.type(input, "2:15{Enter}");
  expect(onChange).toHaveBeenLastCalledWith(135);
});

test("no value can have a word, and is then the least there is", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<Stepper label="weight" value={null} step={2.5} empty="None" onChange={onChange} />);
  expect(screen.getByLabelText("weight")).toHaveAttribute("placeholder", "None");
  expect(screen.getByRole("button", { name: "Less weight" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(onChange).toHaveBeenLastCalledWith(2.5);
});

test("on its grid, a step from the end goes back to the round figures", () => {
  const changes: (number | null)[] = [];
  function Metres() {
    const [value, setValue] = useState<number | null>(50);
    return (
      <Stepper
        label="metres"
        grid
        value={value}
        step={50}
        min={1}
        onChange={(next) => {
          setValue(next);
          changes.push(next);
        }}
      />
    );
  }
  render(<Metres />);
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  press("Less metres");
  press("More metres");
  press("More metres");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "120" } });
  fireEvent.blur(screen.getByRole("textbox"));
  press("Less metres");
  expect(changes).toEqual([1, 50, 100, 120, 100]);
});
