// jsdom lays nothing out, so a chart keeps its default width there. This gives every chart a
// width and a text size, the way the browser's ResizeObserver would.
export function stubChartSize(width: number, em = 13) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = target.classList.contains("chart__ruler") ? em : width;
        const entry = { target, contentRect: { width: size } } as unknown as ResizeObserverEntry;
        this.report([entry], this as unknown as ResizeObserver);
      }
      disconnect() {}
      unobserve() {}
    },
  );
}
