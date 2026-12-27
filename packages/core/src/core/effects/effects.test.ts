import { expect, it } from "vitest";
import { LevelPath } from "../shared";
import { hasRequestOut, NO_EFFECTS, type GridEffect } from "./effects";

it("finds a request among many without looking through them all", () => {
  let lookedAtEffectCount = 0;
  const counted = <Effect extends GridEffect>(effect: Effect): Effect =>
    new Proxy(effect, {
      get(target, field, receiver) {
        if (field === "kind") lookedAtEffectCount++;
        return Reflect.get(target, field, receiver);
      },
    });
  const listening = NO_EFFECTS.set("outsideChanges", counted({ kind: "outsideChanges" }));
  expect(hasRequestOut(listening)).toBe(false);

  const path = LevelPath.root("orders");
  let effects = listening;
  for (let stamp = 1; stamp <= 1_000; stamp++)
    effects = effects.set(`fetch:${stamp}`, counted({ kind: "fetch", path, stamp }));
  lookedAtEffectCount = 0;
  expect(hasRequestOut(effects)).toBe(true);
  expect(lookedAtEffectCount).toBeLessThanOrEqual(2);
});
