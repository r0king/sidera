# Improvements

A scheduled run picks the first unchecked item in **Backlog**, builds it, and records it in **Log**.
Edit this list freely: reorder, delete, or add your own ideas at the top. Items marked *(ask)* need Royal's go-ahead first and are skipped.

## Backlog

- [x] Quick capture from the phone home screen: an app shortcut (manifest `shortcuts`) that opens straight into Add
- [x] "On this day": the Talk tab shows nodes and log entries from the same date in earlier weeks and months
- [x] Stale things: a card listing open tasks and issues untouched for 14+ days, with Done / Snooze / Drop
- [x] Search from anywhere: a `/` or Ctrl+K command palette for nodes and actions on desktop
- [x] Graph health: a card that lists likely duplicate nodes (same or very similar titles) and offers to merge
- [x] Graph health, next step: also spot duplicates by meaning (search similarity of notes), not only by name, and let a person with several copies merge them all in one tap
- [x] Graph health, tuning: check the meaning threshold (0.86) against the real graph, reuse the embeddings the database already stores instead of reading notes a second time, and let the card show why two notes matched
- [ ] Lower the "Similar notes" threshold from 0.86 to 0.80, so the closest pairs on the real graph are offered (2 on 2026-12-12; they may or may not be true duplicates) *(ask)*
- [x] MCP: a `recent_changes` tool and a `get_source_excerpt` tool so other AI tools can see what changed and quote sources
- [x] Export one area (or the whole graph) as Markdown or JSON from the node card
- [x] Weekly "what moved" summary in the digest: nodes added, tasks closed, links made, per area
- [x] Due dates on tasks, shown on the timeline, with a "due soon" card
- [x] Hide "Sort into groups" until an area or group has 15+ direct nodes (less noise)
- [x] Undo toast after accepting a proposal ("Added 12 things. Undo")
- [x] Offline-friendly Add: if the server is unreachable, keep the text on the phone and send it when it is back
- [x] Make the UI smoke test steady: `ingest-to-review` sometimes misses the short "Reading" card (the mock moves on after 3 polls), which also fails `accept-and-undo-in-feed`; `3d-click-node` fails now and then too
- [x] Timeline day groups pick up the styling of the schedule's day buttons (both use the class `day`), so they look boxed and cramped; give them their own class
- [ ] Classic / Constellation map look switch *(ask)*
- [ ] Read-only share link for one area *(ask: this is the "sharing" phase)*
- [x] History and Timeline at scale: "Load more" paging and filters (History: who made the change and text search; Timeline: area, kind and date range)
- [ ] Browse nodes by area, kind or status: a paginated list view (reachable from the Graph tab and command palette) using `GET /api/nodes`
- [ ] More ingest file formats via `registerReader`: support `.csv`/`.tsv` tables, `.json`/`.jsonl` notes and `.eml` saved emails
- [ ] Pluggable export formats (`registerExporter`) plus a CSV export of log entries and numbers for spreadsheets
- [ ] Pluggable embedding providers (`registerEmbedder`) with an OpenAI-compatible embeddings option alongside the local model and test hash embedder

## Log

- 2026-12-10: Auto-start and watchdog. Sidera starts at Windows sign-in and comes back within about a minute if it stops (`scripts/autostart.ps1`, `scripts/keep-running.ps1`).
- 2026-12-10: Add shortcut. Long-press the home-screen icon, tap Add, and the Add sheet opens empty with the cursor in the box (`/?add=1`). Add and Share now open in Simple mode for that visit even when Full is saved.
- 2026-12-11: On this day. The empty Talk screen lists log entries and new nodes from the same date 1 to 3 weeks, 1 to 11 months and 1 to 10 years ago, with Talk about it per day (`GET /api/on-this-day`, `server/onthisday.ts`).
- 2026-12-11: Gone quiet. The Inbox lists open tasks and issues with no edit, log entry or link for 14 days, with Done, Snooze (14 days, not a graph change) and Drop, each with Undo (`GET /api/stale`, `server/stale.ts`).
- 2026-12-11: Command palette. Ctrl+K anywhere (or / in Simple, or the rail's Search button) opens one box that finds a node or runs an action (Add, go to a tab or view, New node, 2D/3D, focus, Undo, switch mode), with arrow keys, Enter and Esc (`web/src/CommandPalette.tsx`, matching in `web/src/paletteMatch.ts`).
- 2026-12-11: Maybe the same. The Inbox lists pairs of nodes that look like one thing saved twice (same name, same words in another order or plural, or one letter apart), with Keep this (a normal merge, undoable) and Not the same (hides the pair) (`GET /api/duplicates`, `server/duplicates.ts`). Only the first slice: it does not yet compare notes or meaning, and does not offer to merge more than two at once.
- 2026-12-12: Maybe the same, by meaning and in groups. The card now also offers nodes of one kind whose notes say much the same thing in other words ("Similar notes"; 30+ characters of notes each, local search model, nothing leaves this machine), read in slices of 300 with a "Still reading notes" line. Three or more look-alikes (ten copies of "Untitled") are one group: Keep this merges all the others into it as one change with one Undo, and Not the same hides the whole group (`GET /api/duplicates?meaning=1`, `POST /api/duplicates/not-same-group`, `server/duplicates-meaning.ts`).
- 2026-12-12: FAILED attempt, nothing built into the app. Tried "Graph health, tuning" (reuse the vectors the database stores via an optional `Storage.nodeVectors`, and show "88% alike, both mention ..." on each Similar notes match). Typecheck and build passed, and `npm test` passed except the timing test "the meaning check stays quick at its size limit" (7.4 s against its 5 s limit; the same test also fails at 6.5 s on the untouched code). `node scripts/ui-smoke.ts --mock` failed twice (12 steps, then a different set of timeouts), the Inbox duplicates step passing in the first run. The PC's CPU was at 95 to 100% the whole time from a running game ("larp"), so the timing-based checks could not settle. Reverted per the rules. Try again when the PC is quiet; the patch was kept outside the repo in the run's scratch folder and may be gone.
- 2026-12-12: Maybe the same, tuning (second try, PC quiet). "Similar notes" now reuses the meaning vectors the database already stores (new optional `Storage.nodeVectors`); only a node without one is read again. Each notes match says why ("88% alike. Both mention walk, morning."). Threshold checked on the real graph by counts only: 228 nodes with notes, the closest same-kind pair is 82% alike, none reach 84%, 2 reach 80%. Left at 0.86.
- 2026-12-12: MCP history and quotes. Other AI tools connected to Sidera can call `recent_changes` (what changed, newest first or since a date) and `get_source_excerpt` (the word-for-word passages a node came from, with a little surrounding text). Summaries and surrounding text are held back when anything private or since removed is involved (`server/mcp/history-tools.ts`).
- 2026-12-13: Export. Area and group cards have Export this area / group, and More (Full: Settings) has Export everything, as a Markdown document or JSON, with an option to leave out private things (`GET /api/export`, `server/export.ts`).
- 2026-12-13: What moved. The Digest lists, area by area, the nodes added, tasks and issues marked done, and links made that week, in place of the flat "What changed" list; the written summary is given the same facts without private things (`server/storage/moved.ts`, `GET /api/digest`).
- 2026-12-13: Due dates. A task or issue can have a due date, set on its card or panel, or suggested by Claude in the usual checklist. The Inbox has a Due soon card (overdue and next 7 days; Done, +1 week, Drop) and the Timeline starts with everything still to do by date (`GET /api/due`, `server/due.ts`). Dated things no longer show under Gone quiet.
- 2026-12-14: Less noise on area and group cards. "Sort into groups" now appears only when 15 or more things sit straight under the area or group (it was 6 or more).
- 2026-12-14: FAILED attempt, nothing built into the app. Tried "Undo toast after accepting a proposal" (toast after accepting in Inbox, Talk, or Review with an Undo action, dismissed if undone elsewhere, plus unit tests and smoke checks). Typecheck, build, and `server/proposalText.test.ts` passed, and `npm test` passed 261/263 except the two timing checks in `server/duplicates.test.ts` ("stays quick on a large graph" at 3.2 s vs 2 s and "the meaning check stays quick at its size limit" at 16.8 s vs 5 s). `node scripts/ui-smoke.ts --mock` failed 33 checks with screenshot and click timeouts plus `ingest-to-review` (while the new phone `proposal-accept-all` and Full `accept` Undo toast checks passed). The PC's CPU was around 94% from another running process (`vodka`), so the timing-based checks could not settle. Reverted per the rules and rebuilt `web/dist` from the untouched code; try again when the PC is quiet.
- 2026-12-15: Undo toast after accepting a proposal. Accepting in Inbox, Talk, or Review shows a toast with Undo (e.g. "Added 12 things. Undo", or "Moved ... into groups." when sorting), and undoing from the card, History, or Ctrl+Z dismisses it (`web/src/actions.ts`, `web/src/proposalText.ts`, `web/src/store.ts`).
- 2026-12-15: Offline-friendly Add. Adding text when the server is unreachable saves it on the device (and the service worker caches the boot files for offline opening), lists it in the Inbox under Waiting to send, and sends it automatically when Sidera is back (`web/src/outboxStore.ts`, `web/src/outbox.ts`, `web/src/simple/OutboxCard.tsx`, `web/public/sw.js`).
- 2026-12-15: Steady UI smoke test. Held the mock's "Reading" card until captured in `ingest-to-review` (keeping `accept-and-undo-in-feed` in sync), paused 3D idle orbit and auto-framing while a node is hovered, cleaned up 3D framing timers, and had `3d-click-node` wait for the reheated layout to settle and confirm the hover card before clicking (`scripts/ui-smoke.ts`, `web/src/Scene3D.tsx`).
- 2026-12-16: Timeline day groups. Gave Timeline day sections their own `.tl-day` class and scoped the schedule day buttons to `.days .day`, removing the boxed button styling (`web/src/views/Timeline.tsx`, `web/src/styles.css`).
- 2026-12-16: History and Timeline at scale. Added "Load more" paging and filters to History (who made the change and summary search via `GET /api/changes`) and Timeline (area, kind, and date range via `GET /api/timeline`), backed by `usePaged` (`server/storage/grafeo.ts`, `web/src/views/History.tsx`, `web/src/views/Timeline.tsx`).
