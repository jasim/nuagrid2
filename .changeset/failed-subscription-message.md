---
"@nuagrid2/core": patch
---

When a data source's `subscribeRowsChanged` throws something that is not an
`Error`, the `"error"` listeners get an error that says the changes to the rows
could not be listened to. Before, it said that the rows could not be fetched,
when no fetch had failed. What was thrown is its `cause`, as before.
