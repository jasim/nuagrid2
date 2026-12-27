// Whether an invalidation covers a topic, stated apart from the shell's store,
// so the tests can judge the store by it (law 6, and the prefix-rule property
// test of `SnapshotStore`). The product's own statement of the rule is the
// store's prefix walk over `topicPathOf`; this is the same rule written plainly:
// a topic or set covers a topic when its path begins the topic's path.

import { Invalidation, topicPathOf, type Topic } from "../src/selectors";

/** Whether `topic` may have changed: some topic or set in `invalidation` has a path that begins the topic's. */
export function isTopicCovered(invalidation: Invalidation, topic: Topic): boolean {
  const path = topicPathOf(topic);
  let isCovered = false;
  Invalidation.forEachTopicPath(invalidation, (prefix) => {
    isCovered ||= prefix.length <= path.length && prefix.every((part, index) => part === path[index]);
  });
  return isCovered;
}
