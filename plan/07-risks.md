# Risks

## Why earlier tools did not solve this

Other people have built parts of this: graph note tools (Obsidian, Roam, Logseq, Tana, TheBrain), life trackers, and AI memory graphs for developers. None became the whole thing, for reasons this plan has to answer.

| Reason they fell short | How this plan answers it |
|---|---|
| Manual entry dies within weeks | Paste and quick capture are the main inputs. The AI does the filing |
| Graph views become a hairball | Focus mode by default, filters, and the map never loads everything |
| Life has no fixed shape | Open-ended kinds and link types, with a reuse rule to stop sprawl |
| Data locked in other services | Not solved. Out of scope for now, and paste is the workaround |
| Trust in cloud AI | Local storage and local indexing. Only the text for a request is sent |

## Risks in this plan

### The database is young
Grafeo is under a year old, at version 0.6.

- A daily engine backup, 14 days kept.
- A daily plain-text export of every node, link, entry and source, readable without the database.
- All database access in one module, so the engine can be replaced.

**Still open:** an upgrade of the database could change its file format. Before any upgrade, the app should export first and the upgrade should be tested on a copy.

### The AI creates duplicates or wrong links
Turning messy text into clean nodes is the hardest part, and it will make mistakes.

- It must search for an existing node before proposing a new one.
- You review everything before it is written.
- A merge tool for duplicates that slip through.
- Undo for any accepted proposal.

**Still open:** how good the proposals are on your real text is unknown until phase 1 is tried. The acceptance test in [06-phases.md](06-phases.md) is one example, not proof.

### Review becomes a chore
If every ingest produces thirty items to tick, you will stop reading them.

- Items are grouped, with "accept all" for groups you trust.
- Quick capture produces one item.
- The AI is told to prefer fewer, better nodes over many thin ones.

### Quality varies by model
The app works with any provider, but the results do not. Ingest needs a model that is good at tool use and careful extraction.

- Each provider profile is run against the acceptance tests before you rely on it.
- Ingest and asking can use different profiles.

**Still open:** which models are good enough is unknown until tested. Small local models are likely to struggle with ingest and with writing graph queries.

### The AI library moves fast
The Vercel AI SDK is at major version 7 and releases often. Names in its documentation differ between pages.

- Versions are pinned, so an update never happens by accident.
- All AI calls sit in one module, so an update or a switch to another library touches one place.

**Still open:** I chose it from its documentation and have not run it on this machine yet. The first task of phase 1 is a small trial against a real provider.

### Cost
AI usage is billed to your key and depends on how much you ingest and ask.

- Step and token caps per request.
- The provider and model are settings, so a cheaper one can be chosen.
- A local model has no per-request cost.

**Still open:** I have not measured the cost of a typical ingest or question. That gets measured in phase 1 on a few real examples before you rely on it.

### Privacy
This is the most private data you have.

- Stored only on your machine.
- Indexed locally.
- Sent to your chosen AI provider only as needed for a request. With a local model, not sent at all.
- Keys live in a local file the browser never receives.

**Still open:** the data folder is not encrypted. Anyone with access to your Windows account can read it. Encryption at rest is possible later if you want it.

### One machine only
Until phase 5, the graph lives on this PC and nowhere else. If the disk dies, the backups on the same disk die with it.

- **Recommended:** point the backup folder at a synced location such as OneDrive. This is a setting, and it is your choice because it puts a copy of your data in that service.

### The 3D view disappoints
3D looks good and is harder to read.

- 2D is built first and stays available.
- 3D is one phase, late, and can be dropped without affecting anything else.
