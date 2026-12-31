---
"@nuagrid2/core": minor
---

Collapsing a row no longer cancels the fetches of the levels under it. They
finish, their rows are kept, and they are there when the row is expanded again.
Before, each was aborted and sent again on the next expand. `whenIdle` waits for
such a fetch, as for any other. One that fails while the level is hidden shows
its error and Retry when the row is expanded, and is not sent again by itself.

Breaking change: `LoadStatus`, and so `LevelView.status`, has no `"initialOwed"`
or `"refreshOwed"`. A hidden level whose rows are out of date keeps the status
it had, such as `"ready"`, until it is shown and fetched. One that was opened
hidden and never fetched is `"initialLoading"`.
