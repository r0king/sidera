# Decisions

The standing requirements for every choice: **scalability, pluggability, and features.**

## Made

| Decision | Choice | Reason |
|---|---|---|
| Name | Sidera | See [09-name.md](09-name.md) |
| Form | A local web app, not a Claude artifact | An artifact cannot run a real database or a server-side AI with your key |
| Storage | A native graph database | You said the graph is the main thing |
| Database | Grafeo | Approved. Rust, embedded, native graph with Cypher. Passed the trial on this machine |
| No Java | Neo4j is ruled out | Your preference |
| App language | TypeScript for server and page | One language throughout. Rust for the app server was considered and rejected: the server mostly waits on the database and the AI, so Rust's speed buys nothing and every feature takes longer to build |
| AI layer | Provider-neutral, through the Vercel AI SDK | Your requirement: plug and play across Chat Completions, Responses and Messages. Comparison below |
| AI writes | Always through your review | The AI proposes, you accept |
| Priority | Ingest and asking before the 3D view | These are the parts existing tools do badly. Graph views are the part they already do |
| Earlier draft | Deleted | `Documents\life-graph` and my scratch test files are removed. Phase 0 is written fresh |

## AI library: why the Vercel AI SDK

You asked for LangChain or whatever library fits, judged on scalability, pluggability and features. I checked the current documentation of both on 2026-11-22.

| Need | Vercel AI SDK | LangChain JS |
|---|---|---|
| OpenAI Responses API | Yes, the default | Yes, by an option |
| OpenAI Chat Completions API | Yes, selected per model | Yes |
| Anthropic Messages API | Yes, a dedicated provider | Yes, a dedicated integration |
| Any OpenAI-compatible endpoint (local models, gateways) | Yes, a dedicated package taking a base URL | Yes, by a base URL setting |
| Provider-specific features (Anthropic thinking, effort, fallbacks) | Documented, passed as provider options | Not confirmed on the pages I read |
| Multi-step tool loop with a step limit | Built in | Shown as a manual loop, or through its agent layer |
| Streaming text during a tool loop | Yes | Not confirmed on the pages I read |
| Approval before a tool runs | Built in | Not found for general tools |
| Schema-validated output | Yes | Yes |
| Embeddings | Yes, including OpenAI-compatible endpoints | Not confirmed on the pages I read |

**Choice: Vercel AI SDK.** It covers all three API styles, it is TypeScript-first, and the features this app needs (tool loop, streaming, approval) are built in rather than assembled.

**What this is based on:** the documentation pages for each library, and since then a working build. The Anthropic Messages path has been run against the real API on this machine. The OpenAI Responses, OpenAI Chat Completions and OpenAI-compatible paths are checked by tests that inspect the requests they would send, not against real servers.

**Kept swappable:** the AI layer sits behind one module, the same way the database does. If the SDK turns out to be the wrong choice, LangChain can replace it without touching the rest.

## Which provider is set up

Anthropic, with the model `claude-sonnet-5-5`, for all four jobs: reading text, answering, quick capture and the weekly summary. The key is in `.env`. More profiles can be added in Settings, and each job can use a different one.

A local model means nothing leaves your machine, but ingest quality depends heavily on the model. Small local models are likely to do poorly at turning messy text into clean nodes and links.

## Defaults I will use unless you say otherwise

- Ten starting areas: Health, Mind, Work, Money, Relationships, Family, Home, Play, Growth, Meaning. You can rename, add or remove them.
- Ingest accepts pasted text, plain text files and Markdown files. PDF and Word come later.
- Folder: `Documents\sidera`.
