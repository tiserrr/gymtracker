import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { fakeMe, json, onItsWay, renderScreen, stubFetch } from "../../test/render";
import { ExportSection } from "./ExportSection";

/** What the browser was told to save: jsdom has no files, so a click on a download is noted. */
interface Saved {
  name: string;
  blob: Blob;
}
let saved: Saved[];

beforeEach(() => {
  saved = [];
  let made: Blob;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    made = blob;
    return "blob:export";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.href).toBe("blob:export");
    saved.push({ name: this.download, blob: made });
  });
});

function renderExport(isDemo = false) {
  const { queryClient } = renderScreen(<ExportSection isDemo={isDemo} />);
  queryClient.setQueryData(ME_KEY, { ...fakeMe, is_demo: isDemo });
}

const download = () => screen.findByRole("button", { name: "Download my data" });

test("asks with the CSRF token, and saves the answer as it came", async () => {
  const text = '{"user": {"email": "sam@example.test"}, "sessions": [{"weight_kg": 40.0}]}';
  const fetchMock = stubFetch({ "POST /api/v1/me/export": () => new Response(text) });
  renderExport();

  await userEvent.click(await download());

  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.name).toBe("gymtracker-export.json");
  expect(await saved[0]!.blob.text()).toBe(text);
  const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers);
  expect(headers.get("X-CSRF-Token")).toBe("csrf-test-token");
});

test("a second tap while it is on its way does not ask again", async () => {
  const slow = onItsWay({});
  const fetchMock = stubFetch({ "POST /api/v1/me/export": slow.answer });
  renderExport();

  await userEvent.dblClick(await download());
  slow.arrive();

  await waitFor(() => expect(saved).toHaveLength(1));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("says so when it did not work, and works on the next try", async () => {
  let up = false;
  stubFetch({
    "POST /api/v1/me/export": () =>
      up ? json({}) : json({ error: { code: "internal_error", detail: null } }, 500),
  });
  renderExport();

  await userEvent.click(await download());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not download your data. Check your connection and try again.",
  );
  expect(saved).toHaveLength(0);

  up = true;
  await userEvent.click(await download());
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the demo has nothing to download", async () => {
  renderExport(true);

  expect(await screen.findByText("The demo has nothing of yours to download.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Download my data" })).toBeNull();
});
