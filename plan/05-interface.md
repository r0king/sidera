# Interface

One window, with the map as the background and a panel beside it that switches between the views below.

## Inbox

Where text comes in.

- A large box to paste into, and a button to pick a text or Markdown file.
- A one-line quick capture box above it.
- A "Read this" button that starts ingest.
- A list of past sources, each showing how many nodes came from it.

## Review

Where you decide what the AI may write.

- Any questions the AI has, shown first.
- A checklist of proposed items, grouped as new nodes, edits, links and log entries.
- The source quote beside each item.
- Each item can be edited or unticked.
- "Accept selected" writes them as one undoable change.

## Ask

Chat with the graph.

- Answers cite nodes as clickable chips.
- A "show path" toggle lights up the visited nodes on the map.
- If an answer suggests a change ("link these two"), it arrives as a proposal in Review, not as a direct write.

## Map

The graph itself.

- **2D first:** pan, zoom, drag nodes, click to open.
- **3D after:** orbit and fly, click to fly to a node.
- **Search** by text.
- **Filters** by area, kind and status.
- **Focus mode:** dims everything except the selected node and its neighbours. This is the default way to look at a node, because a whole graph past a few hundred nodes is unreadable.
- Area names always show. Other titles show when you are close or hovering.
- The map never loads the whole graph. It starts with the areas and the most connected nodes, and loads a neighbourhood when you open a node.

## Node panel

Opens when you select a node.

- Title, kind, status.
- Notes, editable in place.
- Links in and out, each with its type, and a search box to add a link to another node.
- Log, newest first, with a box to add an entry.
- Sources, with the quotes this node came from.
- Merge and delete.

## Timeline

Recent log entries across all nodes, grouped by day. Clicking one opens its node.

## History

The list of changes with who made each one, and an undo button.

## Keyboard

| Key | Action |
|---|---|
| `/` | Jump to search |
| `n` | New node, linked to the selected one |
| `l` | Link the selected node to another |
| `Ctrl+Z` | Undo the last change |
| `Esc` | Clear selection |

## Not in the first version

- A phone layout. It will open on a phone but is designed for a desktop browser.
- Themes. One dark theme, since a graph reads better on a dark background.
