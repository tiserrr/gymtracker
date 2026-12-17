import { act, fireEvent, render, screen } from "@testing-library/react";

import { Toast } from "./Toast";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("says its message politely and leaves after 6 seconds", () => {
  const onGone = vi.fn();
  render(<Toast message="Removed Bench press" onGone={onGone} />);
  expect(screen.getByRole("status")).toHaveTextContent("Removed Bench press");
  act(() => vi.advanceTimersByTime(5999));
  expect(onGone).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(onGone).toHaveBeenCalledOnce();
});

test("stays while focused, and gives 6 seconds again after", () => {
  const onGone = vi.fn();
  render(
    <Toast message="Removed Bench press" actionLabel="Undo" onAction={() => {}} onGone={onGone} />,
  );
  const undo = screen.getByRole("button", { name: "Undo" });
  act(() => vi.advanceTimersByTime(3000));
  act(() => undo.focus());
  act(() => vi.advanceTimersByTime(60_000));
  expect(onGone).not.toHaveBeenCalled();
  act(() => undo.blur());
  act(() => vi.advanceTimersByTime(5999));
  expect(onGone).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(onGone).toHaveBeenCalledOnce();
});

test("stays while the pointer is over it", () => {
  const onGone = vi.fn();
  render(<Toast message="Saved" onGone={onGone} />);
  const toast = screen.getByRole("status");
  fireEvent.mouseEnter(toast);
  act(() => vi.advanceTimersByTime(60_000));
  expect(onGone).not.toHaveBeenCalled();
  fireEvent.mouseLeave(toast);
  act(() => vi.advanceTimersByTime(6000));
  expect(onGone).toHaveBeenCalledOnce();
});

test("the action runs and the toast goes", () => {
  const onGone = vi.fn();
  const onAction = vi.fn();
  render(<Toast message="Removed" actionLabel="Undo" onAction={onAction} onGone={onGone} />);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(onAction).toHaveBeenCalledOnce();
  expect(onGone).toHaveBeenCalledOnce();
});
