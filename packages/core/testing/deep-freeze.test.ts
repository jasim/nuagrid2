import { describe, expect, it } from "vitest";
import { deepFreeze } from "./deep-freeze";

describe("deepFreeze", () => {
  it("makes a write to a plain object or array at any depth throw", () => {
    const value = deepFreeze({ a: { list: [{ b: 1 }] } });
    expect(() => {
      (value.a.list[0] as { b: number }).b = 2;
    }).toThrow(TypeError);
    expect(() => {
      (value.a.list as unknown[]).push(1);
    }).toThrow(TypeError);
  });

  it("leaves class instances, maps, sets and functions as they were", () => {
    const map = new Map([["k", 1]]);
    const instance = new (class Holder {
      count = 1;
    })();
    const callback = () => 1;
    deepFreeze({ map, instance, set: new Set([1]), callback, nested: { map, instance } });
    map.set("k", 2);
    instance.count = 2;
    expect(map.get("k")).toBe(2);
    expect(instance.count).toBe(2);
    expect(Object.isFrozen(callback)).toBe(false);
  });
});
