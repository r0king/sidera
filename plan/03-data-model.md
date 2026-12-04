# Data model

Nothing about your life is hard-coded. New kinds of things need no rebuild.

## Nodes

One type holds everything. Each node has:

| Field | Meaning |
|---|---|
| Title | Short name |
| Kind | What sort of thing it is (see below) |
| Notes | Free text |
| Status | active, paused, done, rejected, or none |
| Created / updated | Timestamps |

### Starting kinds

| Kind | Example |
|---|---|
| area | Health, Work, Mind |
| goal | Run a 10k |
| habit | Sleep by 11 |
| project | Ship the side project |
| person | The CEO |
| event | Tomorrow's demo |
| trait | Logic-first |
| pattern | Thought-to-body handoff |
| insight | Fear of undefined situations |
| practice | Fail-fast loop |
| playbook | Two versions |
| note | Anything that fits nowhere else |

Kinds are open-ended text. You or the AI can introduce a new one at any time.

### Why "rejected" is a status

Your quiz summary showed that fixes you turned down are worth keeping. "Slow down" was rejected because you run on fail-fast. Storing that stops the AI, or you, from proposing it again.

### Privacy marks

A node has `hiddenFrom`: a list of audiences (`ai`, `share`; default empty) it is kept from. Audiences are the framework for sharing: the owner always sees everything. The effective set of a node is its own marks plus those of its area node (`areaId`); an area's effective set is its own, so marking an area hides everything in it without writing to each node. The server returns both `hiddenFrom` and the computed `hiddenEffective`. Stored as JSON text on the Thing; a database from before the mark has no property, read as empty. Only a user change may set it (the AI is refused); it is recorded in History and undone like any field, and does not touch `updatedAt`. A merge keeps the union. All decisions go through `server/privacy.ts`.

## Links

Typed and directional, between any two nodes. Each can carry a short note.

### Starting vocabulary

| Type | Reads as |
|---|---|
| PART_OF | A belongs to B |
| SUPPORTS | A helps B |
| BLOCKS | A gets in the way of B |
| EXPLAINS | A is the reason for B |
| ADDRESSES | A is a fix for B |
| REPLACES | A is used instead of B |
| APPLIES | A is an instance of B in use |
| TRIGGERS | A sets off B |
| PREPARED_WITH | A was prepared using B |
| RELATES_TO | Connected, nature unspecified |

Types are open-ended, with one rule for the AI: reuse an existing type before inventing one. Without that rule you end up with "causes", "caused by" and "leads to" all meaning the same thing, and questions that follow one type miss the others.

## Log entries

Dated records attached to a node.

| Field | Meaning |
|---|---|
| Date | When it happened |
| Text | What happened |
| Number and unit | Optional, for example 5 km, 12 min, 7 out of 10 |

The number is what makes tracking over time possible in phase 4, with no change to the model.

## Sources

Every ingested paste or file is kept verbatim. Each node or entry the AI creates links back to its source with the exact quote it was based on. The same text ingested twice is recognised and not stored again.

## History

Every change is recorded with:
- who made it (you, the AI, or setup),
- a one-line summary,
- what is needed to reverse it.

Undo reverses a whole change at once. An ingest you accepted is one change, so it undoes in one step even if it created twenty nodes.

## Areas and colour

A node's colour on the map comes from the nearest area it connects to. A node linked to two areas sits between them, which is the point: "Sleep by 11" belongs to Health and affects Work.

## Later: spaces and members

For sharing (phase 5), your graph becomes a personal space, and a shared space holds what you choose to share. Roles decide who can read and who can change. This is not built until you ask for it.
