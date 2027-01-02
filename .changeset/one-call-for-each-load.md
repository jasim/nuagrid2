---
"@nuagrid2/core": patch
---

`ValueLookup.subscribeEntriesChanged` has to call its listener once for each
load or change, however many entries it brought. Every mounted cell of the
column reads its entry again at each call, so a lookup that reports 500 loaded
entries one by one can take over a second. Change such a lookup to report them
together.
