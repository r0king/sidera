# Example ingest: the quiz summary

A worked example of how one pasted text becomes graph content. It is also the acceptance test for phase 1.

The input is the summary you pasted, written by another AI and addressed to "you". It covers a personality quiz, the profile that came out, the fixes, tomorrow's demo, and the CEO.

## What ingest would ask first

1. The summary is written to "you". Does "you" mean you, the owner of this graph?
2. "Tomorrow" has no date. When is the demo?
3. The CEO has no name. Is he someone already in the graph?

## The source

The pasted text is stored once, verbatim. Every node below links back to the passage it came from.

## Nodes (14)

| Area | Kind | Node | Status | What its notes hold |
|---|---|---|---|---|
| Mind | profile | The Thinker (B dominant) | | A wildcard, hidden E, from the 5-question quiz |
| Mind | trait | Logic-first | | Humor as a byproduct, not performance |
| Mind | trait | Social battery | | Interaction drains a fixed charge |
| Mind | trait | The dam | | Controlled until it bursts, then the full opposite |
| Mind | pattern | The gap | | Sharp inside, clumsy outside: basic tasks, stage fear, dodging responsibility |
| Mind | pattern | Thought-to-body handoff | | The "one real bug": an execution and attention gap, not a character flaw |
| Mind | insight | Fear of undefined situations | | Stage fear is fear of no spec, not of audiences. The analyzer spins when there is no spec |
| Mind | strength | Seeing it in yourself and others | | The "one superpower" |
| Growth | practice | Fail-fast loop | active | Fail fast, own it in seconds, fix in minutes, let it go. Every failure needs a correction timestamp |
| Growth | practice | Slow down | rejected | Rejected because you run on fail-fast |
| Work | event | Demo | active | The one-off: one full run tonight (20 min), fix only the #1 break point |
| Work | playbook | Demo kit | | Reusable: script only first sentence, transition and close. Sprint into the first line. "Classic me, one second" when things break. Pick one anchor face |
| Work | person | The CEO | | Taste-based decider. Knows what he doesn't want, not what he needs. "A linter, not a riddle" |
| Work | playbook | Two versions | | One real, one deliberately off. "I'll bring two versions." Close with "so the direction is X, right?" |

## Links (14)

| From | Type | To |
|---|---|---|
| Thought-to-body handoff | EXPLAINS | The gap |
| Fear of undefined situations | EXPLAINS | The gap |
| Fail-fast loop | ADDRESSES | Thought-to-body handoff |
| Fail-fast loop | REPLACES | Slow down |
| Demo kit | APPLIES | Fail-fast loop |
| Demo | PREPARED_WITH | Demo kit |
| The CEO | TRIGGERS | Fear of undefined situations |
| Two versions | ADDRESSES | Fear of undefined situations |
| Demo kit | ADDRESSES | Fear of undefined situations |
| Two versions | APPLIES | The CEO |
| Logic-first | PART_OF | The Thinker |
| Social battery | PART_OF | The Thinker |
| The dam | PART_OF | The Thinker |
| The gap | PART_OF | The Thinker |

Each node also links to its area with PART_OF. Those are not counted above.

## Log entries (2)

| On | Entry |
|---|---|
| The Thinker | Took the 5-question quiz. Result: B dominant, A wildcard, hidden E |
| Fail-fast loop | Four patches were too many. Shrunk to "one glass", then dropped because of the demo |

Going forward, each failure becomes an entry on Fail-fast loop with minutes-to-correct as a number. That is the "correction timestamp", tracked over time.

## What the graph adds that the text does not

In the summary, the demo advice and the CEO advice read as separate topics. In the graph, both playbooks point at the same node, Fear of undefined situations. They are the same move: manufacture a spec where none exists.

## Questions this makes answerable

| Question | How the graph answers it |
|---|---|
| What should I remember before meeting the CEO? | From The CEO to Two versions, then to the fear it addresses |
| What fixes have I already rejected? | Every node with status rejected |
| Why do demos go wrong for me? | From Demo to Demo kit, to the fear, to The gap, to Thought-to-body handoff |
| Am I correcting failures faster this month? | The numbers on Fail-fast loop's log |

## Judgment calls in this mapping

These are my choices, and ingest might reasonably make different ones:

- **Demo and Demo kit are separate.** The demo is a one-off event. The kit is reusable for the next one.
- **"A linter, not a riddle" sits in the CEO's notes,** not as its own node. It is a way of seeing him, not a separate thing.
- **The four patches are a log entry, not four nodes.** The summary does not say what they were.
- **Stage fear is inside The gap,** explained by the fear-of-undefined-situations insight, rather than a node of its own.
