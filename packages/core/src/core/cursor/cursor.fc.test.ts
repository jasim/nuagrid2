import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LevelPath, RowId } from "../shared";
import { Cursor, type NextCursorRow } from "./index";

// Where the cursor goes when its row leaves the list (arc-4 ruling 5), judged
// by a model written from the ruling's words over a plain array: Acme's orders
// as they were before a refresh, each marked as still listed after it and as
// able to hold the cursor, and the order the cursor was on.
//
// "The next row after it in the order the rows had before that is still
// listed and can hold a cursor, else the nearest one before, ... else its
// master row."

const acmeOrders = LevelPath.child(LevelPath.root("customers"), "acme", "orders");
const orderId = (rowIndex: number) => RowId.createForEntity(acmeOrders, `order-${rowIndex}`);

type OrderBefore = { readonly isStillListed: boolean; readonly canHoldCursor: boolean };

function modelNextRow(orders: readonly OrderBefore[], cursorIndex: number): NextCursorRow {
  const candidates = orders.flatMap((order, rowIndex) =>
    order.isStillListed && order.canHoldCursor ? [rowIndex] : [],
  );
  const after = candidates.find((rowIndex) => rowIndex > cursorIndex);
  if (after !== undefined) return { kind: "row", rowId: orderId(after) };
  const before = candidates.filter((rowIndex) => rowIndex < cursorIndex).reverse()[0];
  if (before !== undefined) return { kind: "row", rowId: orderId(before) };
  return { kind: "masterRow" };
}

const ordersAndCursor = fc
  .array(fc.record({ isStillListed: fc.boolean(), canHoldCursor: fc.boolean() }), { minLength: 1, maxLength: 12 })
  .chain((orders) => fc.tuple(fc.constant(orders), fc.nat({ max: orders.length - 1 })));

describe("Cursor.nextRowAfterRemoval", () => {
  it("lands where ruling 5 says, asking only about rows of the list other than the cursor's", () => {
    fc.assert(
      fc.property(ordersAndCursor, ([orders, cursorIndex]) => {
        const askedIndexes: number[] = [];
        const next = Cursor.nextRowAfterRemoval({
          rowCount: orders.length,
          removedRowIndex: cursorIndex,
          remainingRowIdAt(rowIndex) {
            askedIndexes.push(rowIndex);
            const order = orders[rowIndex];
            return order.isStillListed && order.canHoldCursor ? orderId(rowIndex) : undefined;
          },
        });

        expect(next).toEqual(modelNextRow(orders, cursorIndex));
        expect(
          askedIndexes.every((rowIndex) => rowIndex >= 0 && rowIndex < orders.length && rowIndex !== cursorIndex),
        ).toBe(true);
      }),
    );
  });
});
