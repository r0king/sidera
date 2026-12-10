# Improvements

A scheduled run picks the first unchecked item in **Backlog**, builds it, and records it in **Log**.
Edit this list freely: reorder, delete, or add your own ideas at the top. Items marked *(ask)* need Royal's go-ahead first and are skipped.

## Backlog

- [ ] Quick capture from the phone home screen: an app shortcut (manifest `shortcuts`) that opens straight into Add
- [ ] "On this day": the Talk tab shows nodes and log entries from the same date in earlier weeks and months
- [ ] Stale things: a card listing open tasks and issues untouched for 14+ days, with Done / Snooze / Drop
- [ ] Search from anywhere: a `/` or Ctrl+K command palette for nodes and actions on desktop
- [ ] Graph health: a card that lists likely duplicate nodes (same or very similar titles) and offers to merge
- [ ] MCP: a `recent_changes` tool and a `get_source_excerpt` tool so other AI tools can see what changed and quote sources
- [ ] Export one area (or the whole graph) as Markdown or JSON from the node card
- [ ] Weekly "what moved" summary in the digest: nodes added, tasks closed, links made, per area
- [ ] Due dates on tasks, shown on the timeline, with a "due soon" card
- [ ] Hide "Sort into groups" until an area or group has 15+ direct nodes (less noise)
- [ ] Undo toast after accepting a proposal ("Added 12 things. Undo")
- [ ] Offline-friendly Add: if the server is unreachable, keep the text on the phone and send it when it is back
- [ ] Classic / Constellation map look switch *(ask)*
- [ ] Read-only share link for one area *(ask: this is the "sharing" phase)*

## Log

- 2026-12-10: Auto-start and watchdog. Sidera starts at Windows sign-in and comes back within about a minute if it stops (`scripts/autostart.ps1`, `scripts/keep-running.ps1`).
