import { afterEach, describe, expect, it, vi } from "vitest";
import { createListenerSet, reportListenerError } from "./listener-set";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ListenerSet", () => {
  it("reports each failure and continues in registration order", () => {
    const reported: unknown[] = [];
    const calls: string[] = [];
    const firstError = new Error("first listener");
    const secondError = new Error("second listener");
    const listeners = createListenerSet<[value: string]>((error) => {
      reported.push(error);
    });

    listeners.subscribe((value) => calls.push(`first:${value}`));
    listeners.subscribe(() => {
      calls.push("throw:first");
      throw firstError;
    });
    listeners.subscribe(() => {
      calls.push("throw:second");
      throw secondError;
    });
    listeners.subscribe((value) => calls.push(`last:${value}`));

    expect(() => listeners.notify("value")).not.toThrow();
    expect(calls).toEqual([
      "first:value",
      "throw:first",
      "throw:second",
      "last:value",
    ]);
    expect(reported).toEqual([firstError, secondError]);
  });

  it("keeps duplicate callbacks as independent registrations", () => {
    const listeners = createListenerSet<[]>();
    const callback = vi.fn();
    const unsubscribeFirst = listeners.subscribe(callback);
    const unsubscribeSecond = listeners.subscribe(callback);

    listeners.notify();
    expect(callback).toHaveBeenCalledTimes(2);

    unsubscribeFirst();
    unsubscribeFirst();
    listeners.notify();
    expect(callback).toHaveBeenCalledTimes(3);

    unsubscribeSecond();
    listeners.notify();
    expect(callback).toHaveBeenCalledTimes(3);
  });

  it("calls a listener added during a notification from the next one on", () => {
    const listeners = createListenerSet<[]>();
    const calls: string[] = [];
    let added = false;
    listeners.subscribe(() => {
      calls.push("first");
      if (added) return;
      added = true;
      listeners.subscribe(() => calls.push("added"));
    });

    listeners.notify();
    expect(calls).toEqual(["first"]);

    listeners.notify();
    expect(calls).toEqual(["first", "first", "added"]);
  });

  it("skips a listener removed by an earlier one in the same notification", () => {
    const listeners = createListenerSet<[]>();
    const calls: string[] = [];
    let unsubscribeLater = () => {};
    listeners.subscribe(() => {
      calls.push("first");
      unsubscribeLater();
    });
    unsubscribeLater = listeners.subscribe(() => calls.push("later"));

    listeners.notify();
    expect(calls).toEqual(["first"]);
  });

  it("falls back to globalThis.reportError when the app reporter throws", () => {
    const listenerError = new Error("listener");
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);

    reportListenerError(listenerError, () => {
      throw new Error("app reporter");
    });

    expect(reportError).toHaveBeenCalledOnce();
    expect(reportError).toHaveBeenCalledWith(listenerError);
  });

  it("guards global and console fallback failures", () => {
    const listenerError = new Error("listener");
    vi.stubGlobal(
      "reportError",
      vi.fn(() => {
        throw new Error("global reporter");
      }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("console reporter");
    });

    expect(() => reportListenerError(listenerError)).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(listenerError);
  });

  it("clear is idempotent and deactivates retained unsubscribe functions", () => {
    const listeners = createListenerSet<[]>();
    const callback = vi.fn();
    const unsubscribe = listeners.subscribe(callback);

    listeners.clear();
    listeners.clear();
    unsubscribe();
    unsubscribe();
    listeners.notify();

    expect(callback).not.toHaveBeenCalled();
    expect(listeners.size()).toBe(0);
  });
});
