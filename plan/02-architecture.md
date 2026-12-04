# Architecture

Built around the three standing requirements: scalability, pluggability, features.

## What runs where

```
Your browser  <-->  Local server (Node, on this machine)  <-->  Graph database (inside the server)
                              |
                              +--> Local search model (on this machine)
                              +--> Your chosen AI provider (only when the AI is asked to read or answer)
```

Everything is on your machine except the AI calls. With a local model server as the provider, those stay on your machine too.

## Pieces

| Piece | Choice | Why |
|---|---|---|
| Form | Local web app, opened in your browser at a `localhost` address | Private, no hosting, works offline except for AI calls |
| Server | Node with TypeScript, run directly with no build step | You already have Node installed |
| Database | Grafeo, embedded in the server | Native graph, Cypher queries, no separate program to install or start |
| Keyword search | The database's built-in text index | No extra component |
| Meaning search | A small embedding model that runs locally by default | Note text is not sent anywhere to be indexed, and no extra key is needed |
| AI | Vercel AI SDK, called from the server | One interface over OpenAI Responses, OpenAI Chat Completions, Anthropic Messages, and any OpenAI-compatible endpoint |
| Page | React, with a 2D graph view first and a 3D view (three.js) after | 2D is faster to read and edit, 3D is for exploring |
| Backups | Daily engine backup and a plain-text export, 14 days of each kept | Covers the young database and keeps your data portable |

## Pluggability

Each of these is a plug point: one module with a fixed interface, where an implementation can be swapped or added without touching the rest.

| Plug point | What can be plugged in | First implementation |
|---|---|---|
| AI provider | Any provider the AI SDK supports, chosen in settings: provider, API style, model, base URL, key | Whichever you pick at phase 1 |
| Embedding model | A local model, or any provider's embedding endpoint | Local model |
| Database | Another graph engine | Grafeo |
| Ingest formats | A reader per file type, each turning a file into text | Pasted text, `.txt`, `.md` |
| AI tools | New tools added to a registry, each with a name, a description, an input shape and a function | The seven in [04-ai.md](04-ai.md) |
| Views | New panels reading from the same API | Inbox, Review, Ask, Map, Timeline, History |

### AI provider settings

One settings file holds named profiles, and one of them is active:

| Setting | Example values |
|---|---|
| Provider | `anthropic`, `openai`, `openai-compatible` |
| API style | `messages`, `responses`, `chat-completions` |
| Model | The provider's model name |
| Base URL | Only for OpenAI-compatible endpoints, such as a local model server or a gateway |
| Key | Stored on the server side, never sent to the browser |

Ingest and asking can use different profiles, for example a stronger model for ingest and a cheaper one for quick capture.

## Where the AI loop runs

The server runs the AI's tool loop itself: the model asks for a tool, the server runs it against the graph and returns the result, and this repeats until the model answers. Running it locally is what makes any provider usable, because the tools need direct access to the graph on your machine.

## Scalability

| Part | How it stays fast as the graph grows |
|---|---|
| Map | Never loads the whole graph. Shows areas and the most connected nodes, then loads a neighbourhood when you open a node |
| Asking | The AI searches for starting points and walks a few hops, so cost depends on the question, not on graph size |
| Ingest | Long texts are processed in pieces on the server, so the page stays responsive |
| Search | Indexed, both keyword and meaning |

In my trial with 20,000 nodes and 40,000 links, single-hop lookups took about 2 ms and the "most connected nodes" query about 25 ms. That trial was on a synthetic graph, not real notes.

## Folder layout once built

```
sidera/
  README.md
  plan/            these files
  server/
    storage/       the only code that talks to the database
    ai/            provider setup, tools, ingest, ask
    ingest/        one reader per file type
    api/           what the page calls
  web/             the page
  scripts/         start, tests
  data/            your graph, backups, the search model (never committed or shared)
  settings.json    areas, AI profiles
  .env             keys (never committed or shared)
```

## Sharing later

One embedded database serves one machine. Sharing with other people (phase 5) means running the server somewhere they can reach and adding sign-in. The data model already records who made each change, so history carries over.
