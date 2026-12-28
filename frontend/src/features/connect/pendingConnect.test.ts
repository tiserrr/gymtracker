import { forgetRequest, isRequestId, keepRequest, keptRequest } from "./pendingConnect";

const ID = "3f1c2b4a-0d5e-4f60-8a71-92b3c4d5e6f7";
const NOW = new Date("2026-12-28T10:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const minutesLater = (minutes: number) => vi.setSystemTime(NOW.getTime() + minutes * 60_000);

/** What is stored, whatever its name. */
const stored = () => Object.values({ ...localStorage }).join();

test("a request is kept until it is forgotten", () => {
  expect(keptRequest()).toBeNull();
  keepRequest(ID);
  expect(keptRequest()).toBe(ID);
  expect(keptRequest()).toBe(ID); // looking does not use it up
  forgetRequest();
  expect(keptRequest()).toBeNull();
  expect(localStorage).toHaveLength(0);
});

test("it is kept for 30 minutes, then it is gone from the browser too", () => {
  keepRequest(ID);
  minutesLater(29.99);
  expect(keptRequest()).toBe(ID);
  minutesLater(30);
  expect(keptRequest()).toBeNull();
  expect(localStorage).toHaveLength(0);
});

test("one from the future (the clock was set back) is not believed", () => {
  keepRequest(ID);
  minutesLater(-1);
  expect(keptRequest()).toBeNull();
});

test("a newer request takes the place of the one before", () => {
  keepRequest(ID);
  const newer = ID.replace("3f1c", "aaaa");
  keepRequest(newer);
  expect(keptRequest()).toBe(newer);
});

const NOT_IDS = [
  "",
  "https://evil.example/",
  "//evil.example",
  "javascript:alert(1)",
  "../auth/me",
  `${ID}/decision`,
  `${ID}?x=1`,
  ` ${ID}`,
  `${ID}\n`,
  ID.slice(1),
  ID.replaceAll("-", ""),
];

test.each(NOT_IDS)("only an id is ever kept, not %j", (value) => {
  expect(isRequestId(value)).toBe(false);
  keepRequest(value);
  expect(localStorage).toHaveLength(0);
});

test.each([undefined, null, 7, [ID], { id: ID }])("%j is no id", (value) => {
  expect(isRequestId(value)).toBe(false);
});

test.each(NOT_IDS)("nor believed when it is stored: %j", (value) => {
  keepRequest(ID);
  const [key, good] = Object.entries({ ...localStorage })[0]!;
  localStorage.setItem(key, String(good).replace(ID, value));
  expect(keptRequest()).toBeNull();
});

test.each(["", "x", ID, `${ID} `, `${ID} soon`, `${ID} NaN`])("nor without its time: %j", (value) => {
  keepRequest(ID);
  localStorage.setItem(Object.keys({ ...localStorage })[0]!, value);
  expect(keptRequest()).toBeNull();
});

test("only the id and the time are stored", () => {
  keepRequest(ID);
  expect(stored()).toBe(`${ID} ${NOW.getTime()}`);
});

test("a browser that stores nothing just does not remember", () => {
  const refuse = () => {
    throw new DOMException("no", "SecurityError");
  };
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(refuse);
  keepRequest(ID);
  expect(keptRequest()).toBeNull();
  forgetRequest();
});
