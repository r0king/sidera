# Sidera

A private app on your machine that holds your life as a graph. You feed it raw text, an AI proposes nodes and links, you approve them, and you can then ask questions that it answers by walking the graph.

**Status:** phases 0 to 4 are built. Phase 5 (sharing with other people) is not, and waits until you ask for it.

## Run it

Double-click `Sidera.cmd`, or from this folder:

```
node server/main.ts
```

Then open http://localhost:4680. The server listens on this machine only.

The page opens in **Simple** mode: one box to write, paste or ask, and a feed of what needs your attention. The **Simple | Full** switch at the top opens the full workspace with the map, the node panel and every view.

**Search and commands:** press **Ctrl+K** (Cmd+K on a Mac) on any screen, or **/** in Simple mode, or the **Search** button on the left rail. One box finds a node by name (Enter opens its card in Simple, or selects it on the map in Full) or runs an action such as Add something, Browse nodes, Open History, New node, Show the map in 3D or Undo last change. Arrow keys move, Enter opens, Esc clears the text and then closes. In Full mode **/** still jumps to the map's search box. In the Graph tab, **List** switches between the map and a paginated node list filtered by area, kind or status, or by **Unlinked** for nodes with no links yet (also **Nodes** on the rail in Full mode), with **Select** for batch actions (mark Done or Dropped, move to an area, or hide/show for the AI as one undoable change). Code: `web/src/CommandPalette.tsx`, `web/src/views/Nodes.tsx`, `web/src/batchOps.ts`.

## Keep it running

`powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 install` adds a Windows scheduled task, "Sidera", that starts the server when you sign in and restarts it within about a minute if it stops. `status` and `remove` do what they say. The watchdog writes to `data/keep-running.log`.

## Open it from your other devices

The server never listens on the network itself. Tailscale forwards port 4680 to it, for devices on your tailnet only:

```
tailscale serve --bg --tcp 4680 tcp://127.0.0.1:4680
```

Then open `http://<your-machine>.<your-tailnet>.ts.net:4680` (or `http://<your-machine>:4680`) on the other device. The names the page may be opened under are listed in `allowedHosts` in `settings.json`; any other name is refused. Sidera has no login of its own, so every device on the tailnet can read and change the graph. To turn it off: `tailscale serve --tcp=4680 off`.

## The four rules

1. **Ingest and asking come first.** The map is a way to look at the graph, not the main feature.
2. **The AI never writes on its own.** Every change it proposes goes through your review, and every change can be undone.
3. **Everything traces back.** Each node keeps the passage it came from.
4. **Your data is never locked in.** A daily plain-text export exists from day one.

## Where things are

| Path | What it is |
|---|---|
| `data/` | Your graph, the backups, and the local search model. Never share this folder |
| `settings.json` | Areas, AI profiles, limits, backup folder |
| `.env` | AI keys. Never share this file |
| `server/storage/` | The only code that talks to the database |
| `server/ai/` | Providers, tools, ingest, ask, talk |
| `server/schedule/`, `server/push/` | Check-in schedule and notifications (Web Push) |
| `server/ingest/` | One reader per file type (text, Markdown, PDF, Word, HTML, CSV/TSV, JSON/JSONL, `.eml` emails) |
| `server/api/` | The routes the page calls |
| `web/` | The page |
| `shared/` | The data and API contract both sides are written against |
| `plan/` | The design documents |

## The AI provider

Set up in Settings, or in `settings.json`. A profile is a provider, an API style, a model, and the name of the key variable in `.env`. The built-in providers cover Anthropic Messages, OpenAI Responses, OpenAI Chat Completions, and any OpenAI-compatible endpoint such as OpenRouter, Ollama or LM Studio. Each job (reading text, answering, quick capture, the weekly summary) can use a different profile.

Only the text needed for a request is sent to the provider you chose. With a local model server nothing leaves this machine. Meaning search runs locally by default, and can also use an OpenAI-compatible embeddings endpoint under Settings > Meaning search.

## Private things

Every node has a switch, "AI can see this". Turn it off and the node is hidden from the AI: Claude never sees its title, notes, log entries or source quotes, and it appears to Claude only as "Private person" (or whatever its kind is), with its id, so it can still be linked to. A padlock shows beside the name. Marking an area hides everything in it, with no per-node writes. The mark is a normal change, so it is in History and can be undone. What you type or paste yourself still goes to the AI as written. The same mechanism (`hiddenFrom`, one module: `server/privacy.ts`) is what a future "share the graph" feature will use, with the audience `share`.

## Groups (sub-categories)

An area can hold groups, nodes of kind `group`, and a group holds related nodes (each linked to it with PART_OF). On an area or group with 15 or more nodes filed straight under it, the node card offers **Sort into groups**: Claude suggests groups, sometimes using an existing node such as a project as the group, and the result waits in the Inbox as a checklist. Accepting it adds the groups and moves each ticked node from the area into its group, as one change that History can undo. Ingest and talk then file new nodes into the most specific group that fits ("Work › Clients"). Code: `server/ai/organise.ts`.

Each node kind has its own line icon (`web/src/KindIcon.tsx`); a new kind gets a plain dot until a path is added there.

## Sign-in and API keys

Sidera starts **open**: anyone who can reach it (this PC, or your Tailscale network) can use it. Set a password under **More > Security** to lock it. Then every `/api/*` call needs a signed-in browser (an HttpOnly, SameSite=Strict cookie, 30 days) or an API key. Only a hash of the password is stored (`data/auth.json`, scrypt). Five wrong passwords in 15 minutes pause sign-in for everyone for a while. "Sign out other devices" and changing the password end every other session.

The page itself is served without signing in, since it only shows the sign-in screen.

Locked out? On this PC: `node scripts/auth.ts reset` removes the password. Other commands: `status`, `set-password`, `token <name> [read|write]`.

**API keys** (`sdt_...`) are made under More > Security > Connect other tools, shown once, and stored only as a hash. A *read* key can only make GET calls; a *write* key can also change the graph. No key can reach the password, keys, privacy, AI keys, schedule or push settings.

## MCP (other AI tools)

`POST /mcp` is a Model Context Protocol server (Streamable HTTP, stateless) so Claude Code, Claude Desktop and others can read your graph. It always needs a key, even while the app has no password.

```
claude mcp add --transport http sidera https://<your-host>/mcp --header "Authorization: Bearer <key>"
```

For clients that only speak stdio, `scripts/mcp-stdio.ts` bridges to the HTTP endpoint (set `SIDERA_TOKEN`, and `SIDERA_URL`, the site address without `/mcp`, if it is not `http://localhost:4680`).

Tools: `graph_overview`, `search`, `get_node`, `neighbours`, `find_path`, `timeline`, `graph_query`, `recent_changes`, `get_source_excerpt`. A *write* key also gets `propose_changes`, which only puts a checklist in your Inbox (from "From <key name>"); nothing is written until you accept. Private nodes are hidden from MCP clients exactly as from Claude (and "Claude sees everything" lifts it the same way). Code: `server/mcp/mcp.ts`.

`recent_changes` lists what changed, newest first (or since a date): who made each change, its one-line summary and the nodes involved. `get_source_excerpt` quotes the passages a node came from, word for word, with a little of the text around each. Both hold back when in doubt: a summary is not shown if its change involved anything private or since removed (or names something private), and the surrounding text is not shown if anything of that kind is connected to the source. Code: `server/mcp/history-tools.ts`.

## Share to Sidera (phone)

With the page installed as an app on Android, Sidera appears in the Share menu. Sharing text or a link opens the "Add" sheet filled in. (iOS does not support this for installed web apps.)

Long-press the Sidera icon on the home screen for shortcuts: **Add** opens the Add sheet empty with the cursor in the box (a short line becomes a quick capture), and **Talk** and **Inbox** open those tabs. Add and Share always open in Simple mode for that visit, even if you normally use Full. A phone only picks up new shortcuts when the app is reinstalled or Chrome refreshes it, which can take a day.

**Offline Add:** if Sidera cannot be reached when you tap Add (or Quick capture), the text is kept on your device and listed in the Inbox under **Waiting to send** (with **Send now** and **Remove**), and sent automatically as soon as the server answers again. Once opened online, the installed app caches its shell and scripts so the Add shortcut also opens offline. Code: `web/src/outboxStore.ts`, `web/src/outbox.ts`, `web/src/simple/OutboxCard.tsx`.

## Add a web page

Paste a link in Add (or share one from the phone) and **Get the text of this page** appears under the box. Sidera fetches the page, leaves out menus and footers, and puts the title, address and text in the box to check and trim before **Add to my graph**; anything you wrote around the link stays on top. Full mode's Inbox has the same button. It reads web pages, PDFs, plain text, Markdown, CSV and JSON up to 15 MB. The site sees an ordinary visit from this PC, without cookies, so pages that need a sign-in or build themselves in the browser cannot be read: copy their text instead. Only public internet addresses are contacted, never this PC, your home network or your tailnet, redirects included. Nothing is stored or sent to the AI until you add it. Code: `server/ingest/webpage.ts`, `POST /api/extract/page`, `web/src/PageLink.tsx`.

## Export

An area or group card has **Export this area** (or group); **More** in Simple mode, and Settings in Full, have **Export everything**. Pick **Markdown** (a document with one heading per node: notes, links, log and quotes), **JSON** (the same as structured data), or **CSV** (log entries and their numbers as a table for spreadsheets, oldest first) and Download. A group export holds everything filed under it; a link to something outside the export still names it. **Leave out private things** drops nodes marked private, with their notes, log and links, and any quote that mentions them; other nodes' own notes stay as written, so look through the file before sharing it. Export reads only and changes nothing. It is not a backup: chats, History and the full text of sources are not in it. Code: `server/export.ts`, `GET /api/export?node=<id>&format=markdown|json|csv&private=leave-out` (`GET /api/export/formats` lists registered formats).

## Backups

A backup runs a minute after start and then daily, into `data/backups/<date>/`, and the last 14 days are kept. Each one holds the database copy plus plain-text files (`nodes.jsonl`, `links.jsonl`, `entries.jsonl`, `sources.jsonl`, `citations.jsonl`, `changes.jsonl`, `docs.jsonl`) that can be read without Sidera.

These backups sit on the same disk as the graph. To survive a dead disk, set `backup.dir` in `settings.json` to a synced folder.

To restore one into a new folder:

```
node scripts/restore-backup.ts data/backups/<date> <new data folder>
```

## Commands

| Command | What it does |
|---|---|
| `npm start` | Start the server |
| `npm run build` | Rebuild the page after changing `web/` |
| `npm test` | Automated checks for storage, the API and the AI module. They use temporary folders and never call a real provider |
| `npm run typecheck` | Type-check the server and the page |
| `node scripts/ui-smoke.ts --mock` | Click through the page in a headless browser against canned data |
| `node scripts/crash-test.ts` | Kill the database mid-write and check nothing is lost |
| `node scripts/accept-ingest.ts <file>` | Run a real ingest with your provider against a throwaway database. Costs tokens |
| `node scripts/accept-ask.ts "<question>" --data <folder>` | Ask a real question of a database. Costs tokens |
| `node scripts/accept-talk.ts [--data <folder>] [--message "<text>"] [--auto]` | One AI-opened talk and one reply against a copy of a database. Costs tokens |
| `node scripts/seed-demo.ts <folder> 3000` | Fill a throwaway database with a synthetic graph, for trying the map at scale |

## Talk, check-ins and notifications

**Talk** is a conversation in which the AI also asks you things, and proposes graph changes from what you tell it. It uses the same AI profile as ask. What you say is saved as a source (kind "talk"), so every proposed item quotes your own words. By default proposals wait as a checklist; with `schedule.talk.autoApply` on, each one is written at once as a single undoable change.

**On this day** sits on the empty Talk screen, under the starter questions. It lists what you logged and what you added on the same date one to three weeks ago, one to eleven months ago, and one to ten years ago (a date a month does not have, such as the 31st, is skipped for that month). Tap a line to open that node, or **Talk about it** to start a talk that opens with a question about that day. It only appears when one of those dates has something on it.

**Due dates.** A task or issue can have a due date: set it on the node's card (or panel), or say it to Claude ("file the taxes by 5 January"), which puts it in the usual checklist for you to accept. **Due soon** is a card in the Inbox, under what waits for review, listing open tasks and issues that are overdue or due in the next 7 days, soonest first, with **Done**, **+1 week** and **Drop**. The **Timeline** starts with everything still to do, by due date. Setting, moving and removing a date are ordinary changes, in History and undoable; merging keeps the date of the node you keep, or takes the other's if it had none. Code: `server/due.ts`, `GET /api/due`.

**Gone quiet** is a card in the Inbox, under Due soon. It lists open tasks and issues (no status, or active) without a due date that have had no edit, log entry or new link for 14 days, longest first. **Done** and **Drop** set the status to done or dropped; both are ordinary changes, in History, with Undo in the message that follows. **Snooze** hides the item from the card for 14 days without changing the graph. The card does not count toward the Inbox number, and it is hidden when nothing has gone quiet. Code: `server/stale.ts`, `GET /api/stale`.

**Maybe the same** is a card in the Inbox, under Gone quiet. It lists pairs of nodes that look like one thing saved twice: the same name apart from case, accents or punctuation, the same words in another order or with a plural "s", or names one letter apart (such as "Journaling" and "Journalling"). The kinds must match, except for an identical name; areas are never offered, and names with different numbers ("Run a 5k", "Run a 10k") are not treated as the same. The one with more links and log entries comes first. **Keep this** merges the other into it with the ordinary merge (its links, log, sources and notes move across; it is in History, with Undo in the message that follows). **Not the same** hides that pair for good, with Undo; it is not a graph change. The card does not count toward the Inbox number, and it is hidden when nothing looks doubled. You can also merge any node directly from its card (Simple) or panel (Full) with **Merge into another node…**, with Undo in the message that follows. Code: `server/duplicates.ts`, `GET /api/duplicates`, `web/src/Dialogs.tsx`.

The card also offers **Similar notes**: two nodes of the same kind (each with at least 30 characters of notes) whose title and notes say much the same thing in other words. The check reuses the meaning vectors the database already made when each node was saved, so it is quick; only a node saved without one (the search model was unavailable then) is read again, with the model that runs on this machine, in slices, and a big graph of those shows "Still reading notes for similar ones" for a short while. Only the 1,500 most recently changed nodes with notes are compared. Each notes match says why: how alike the notes are ("88% alike") and the words both use ("Both mention walk, morning"), or that few words are shared and the meaning is close. When three or more nodes look alike (for example ten copies of one name) they are one group: **Keep this** on any of them merges all the others into it as a single change, with one Undo, and **Not the same** hides the whole group. A group holds at most 12 nodes; a bigger tangle stays as pairs. Code: `server/duplicates-meaning.ts`, `GET /api/duplicates?meaning=1`; the database hands over its vectors through the optional `Storage.nodeVectors`.

**Digest** (More in Simple mode, the rail in Full) looks at one week. **What moved** lists, area by area and busiest first, the nodes added, the tasks and issues marked done (and still done), and the links made (tap "links made" to read them). Things not connected to any area come last, under "No area". A link between two areas counts in both. **Write a summary** sends the same facts, without private things, to your AI provider. Code: `server/storage/moved.ts`, `GET /api/digest`.

**Check-ins** are set in `settings.json` under `schedule` (or on the page). Four are set up and all switched off: Morning plan, Evening review, Weekly review, and Weekly digest. Times are this machine's local time. A slot missed in the last 12 hours while Sidera was off still comes due once; older ones are forgotten. Sidera has to be running at the time.

**Notifications** use Web Push. Keys are made on first use and kept in `.env` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`). A notification carries only the check-in's name, never anything from the graph. Browsers only allow it from a secure address, such as the `tailscale serve` one (see above) or localhost.

## Adding to it

Each of these is one module with a fixed interface:

| To add | Where |
|---|---|
| An AI provider | `registerProvider` in `server/ai/providers.ts` |
| An AI tool | The registry in `server/ai/tools/` |
| A file type for ingest | `server/ingest/readers.ts` |
| An export format | `registerExporter` in `server/export.ts` |
| An embedding provider | `registerEmbedder` in `server/embed/index.ts` |
| Another database engine | Implement `Storage` from `server/storage/types.ts` |
| A view | `web/src/views/`, reading from the same API |

## The plan

| File | What it covers |
|---|---|
| [plan/01-decisions.md](plan/01-decisions.md) | The decisions and their reasons |
| [plan/02-architecture.md](plan/02-architecture.md) | What runs where, and why each piece was chosen |
| [plan/03-data-model.md](plan/03-data-model.md) | Nodes, links, log entries, sources, history |
| [plan/04-ai.md](plan/04-ai.md) | How ingest and asking work, the AI's tools and limits |
| [plan/05-interface.md](plan/05-interface.md) | The screens and what each one does |
| [plan/06-phases.md](plan/06-phases.md) | Build order, with a "done when" test for each phase |
| [plan/07-risks.md](plan/07-risks.md) | What could go wrong and how the plan handles it |
| [plan/08-example-ingest.md](plan/08-example-ingest.md) | A worked example: the quiz summary as nodes and links |
| [plan/09-name.md](plan/09-name.md) | Why "Sidera", and what the name check did and did not cover |
