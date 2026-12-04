# Phases

Phases 0 to 4 are built. Phase 5 waits for your go-ahead.

## Overview

| Phase | What gets built | Needs an AI provider |
|---|---|---|
| 0. Foundation | Storage, search, undo, backups, the server's API | No |
| 1. Ingest | Provider settings, inbox, review, quick capture, merge | Yes |
| 2. Ask | Chat with cited answers | Yes |
| 3. Map | 2D map and node panel, then 3D | No |
| 4. Tracking | Numbers over time, weekly digest | Digest only |
| 5. Sharing | Sign-in, shared spaces | No |

"AI provider" means a key for Anthropic, OpenAI or a gateway, or a local model server. Phase 3 can move ahead of phases 1 and 2 if none is set up yet.

## Phase 0: Foundation

**Builds**
- The database, with indexes for keyword and meaning search.
- Create, edit and delete for nodes, links and log entries.
- History and undo.
- Daily backup and plain-text export.
- The ten starting areas.
- The server's API that the page will call.

**Done when**
- The automated checks pass, covering: create, link, log, search by keyword, search by meaning, search via a log entry, multi-hop traversal, shortest path, read-only mode refusing writes, undo of a delete restoring its links and log, undo of an AI-style group change, and a failed group change leaving nothing behind.
- Killing the server mid-write and restarting loses nothing.

**Starting point:** nothing. The earlier draft was deleted at your request, so this phase is written fresh. What carries over is knowledge from the trial: which database calls work, and one bug already found (undo steps for a deleted node must run in the order node, links, log).

## Phase 1: Ingest

**Builds**
- The provider-neutral AI module and its settings, with profiles for Anthropic Messages, OpenAI Responses, OpenAI Chat Completions and OpenAI-compatible endpoints.
- Inbox with paste and file pick.
- The ingest pipeline in [04-ai.md](04-ai.md).
- Review checklist with quotes.
- Quick capture.
- Merge two nodes.

**Done when**
- Ingesting the quiz summary in [08-example-ingest.md](08-example-ingest.md) produces roughly the 14 nodes and 14 links mapped there.
- It asks the three clarifying questions listed there.
- Both playbooks link to the same "fear of undefined situations" node.
- Ingesting the same text a second time proposes no duplicates.
- Undo removes the whole ingest in one step.
- Switching the active provider profile needs no code change, and the same test runs against each profile you have set up. Profiles for providers you have no key for are built but reported as untested.

## Phase 2: Ask

**Builds**
- The Ask chat with streaming answers.
- Node citations and path highlighting.
- The read-only graph query tool.

**Done when**
- "What should I remember before meeting the CEO?" returns the two-versions playbook and the reason behind it.
- "What fixes have I already rejected?" returns "Slow down".
- A question the graph cannot answer gets "the graph doesn't say", not a guess.
- An attempt to make the AI write through a query is refused by the database.

## Phase 3: Map

**Builds**
- 2D map with search, filters and focus mode.
- Node panel with editing, linking and logging.
- Timeline and History views.
- Then the 3D view, with a toggle back to 2D.

**Done when**
- You can find, open, edit and link any node without touching the AI.
- With a test graph of a few thousand nodes, the map stays smooth and opens a node's neighbourhood without loading everything.

## Phase 4: Tracking

**Builds**
- Charts for any node whose log has numbers.
- A weekly digest: what changed, what you logged, which areas had no activity.

**Done when**
- Correction time on your fail-fast loop shows as a trend over the entries you have logged.
- The digest names at least one neglected area correctly on a test graph.

## Phase 5: Sharing

Only when you ask for it.

**Builds**
- Sign-in.
- Shared spaces with roles.
- A setup for running the server where others can reach it.
- Live updates between people.

**Done when**
- A second person can see and edit a shared space and cannot see your personal one.

## Out of scope for now

- A phone app.
- Automatic import from bank, health or calendar services.
- PDF and Word ingest.
