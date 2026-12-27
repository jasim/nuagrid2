// What the source does while the user works: it answers a fetch, refuses one, or
// its rows change. The arguments name a fetch or a row of the store, so a
// replayed run does the same again.
import { actions, weighted } from "@antithesishq/bombadil/browser";
import type { RowsCommand, UnansweredFetch } from "../../src/orders-store.ts";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import { loading, type LoadingDigest } from "../extract/loading.ts";
import { customAction } from "./custom.ts";
import { click, KEY, keyboardActions, press, refetchClicks } from "./keyboard-actions.ts";

export const ANSWER_FETCH = "answerFetch";
export const FAIL_FETCH = "failFetch";
export const CHANGE_ROWS = "changeRows";

const answerFetch = customAction(ANSWER_FETCH, ({ fixture }, fetch: UnansweredFetch) =>
  fixture.store.answerFetch(fetch),
);
const failFetch = customAction(FAIL_FETCH, ({ fixture }, fetch: UnansweredFetch) => fixture.store.failFetch(fetch));
export const changeRows = customAction(CHANGE_ROWS, ({ fixture }, change: RowsCommand) =>
  fixture.store.changeRows(change),
);

/** So that the page stays about as high as the window, where everything can be clicked. */
const MAX_ROWS_IN_A_LEVEL = 4;

const page = () => keyboard.current as KeyboardDigest;
const source = () => (loading.current as LoadingDigest).source;

const answers = actions(() => source().unansweredFetches.map((fetch) => answerFetch(fetch)));
const failures = actions(() => source().unansweredFetches.map((fetch) => failFetch(fetch)));

const rowsChanges = actions(() =>
  Object.entries(source().rowsByLevel).flatMap(([levelLabel, rows]) => {
    const rowKeys = rows.map((row) => row.slice(0, row.indexOf(":")));
    const changes: RowsCommand[] = rowKeys.flatMap((rowKey) =>
      (["rewrite", "remove", "moveLast"] as const).map((change) => ({ do: change, levelLabel, rowKey })),
    );
    if (rows.length < MAX_ROWS_IN_A_LEVEL) changes.push({ do: "addFirst", levelLabel }, { do: "addFirst", levelLabel });
    return changes.map((change) => changeRows(change));
  }),
);

const retryClicks = actions(() => page().retries.map(click));
/** From the outermost box, Tab goes to the first Retry button. */
const tabToRetry = actions(() => (page().focus === "box" && page().retries.length > 0 ? [press(KEY.Tab)] : []));
const retryKeys = actions(() => (page().focus === "retry" ? [press(KEY.Enter), press(KEY.Space)] : []));
/** Rows are added to the level whose Retry has the focus, so that a refetch removes the button. */
const refetchesUnderRetry = actions(() => {
  const { focusedRetryLevelLabel } = loading.current as LoadingDigest;
  return focusedRetryLevelLabel !== null && focusedRetryLevelLabel in source().rowsByLevel
    ? [changeRows({ do: "addFirst", levelLabel: focusedRetryLevelLabel })]
    : [];
});

export const loadingActions = weighted([
  [40, keyboardActions],
  [16, answers],
  [8, failures],
  [10, rowsChanges],
  [4, retryClicks],
  [12, tabToRetry],
  [12, retryKeys],
  [12, refetchesUnderRetry],
  [2, refetchClicks],
]);
