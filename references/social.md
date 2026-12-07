# The social copies: the last step of a film

A finished film is also the source for the distribution copy. The copy is written from the film's own atoms — its
title, promise, audience, script and sourced facts — never from a generic template about the topic. The film's
language is the copy's language.

## Run it

```sh
node kit/tools/social.mjs films/NAME --link https://example.com   # make.mjs runs this last
```

It writes `films/NAME/social/`:

| File | What it is |
| --- | --- |
| `atoms.md` | the content atoms (tldr, question, insight, stats, contrarian, how-to, quote), with an impact score |
| `youtube.md` | video title options, description with chapters, tags, thumbnail text, community post and poll |
| `twitter.md` | an 8-post thread (≤280 chars each, counted) plus 3 standalone posts |
| `linkedin.md` | a hook-first post and a 9-slide carousel outline |
| `facebook.md` | a community post, a 4-option poll and a 3-frame story script |
| `instagram.md` | a Reel caption (first 125 chars visible) and an 8-slide carousel |
| `tiktok.md` | a 30-second script with on-screen text, a caption and hashtags |
| `threads.md` | a 6-post thread and 3 standalone posts, no hashtags |
| `reddit.md` | title options, a peer-to-peer body and the subreddits it fits |
| `medium.md` | a title, a lede and a six-section outline for a 1,500–3,000 word article |
| `whatsapp.md` | a channel update and a poll |
| `calendar.md` | a seven-day staggered publishing plan |
| `summary.md` | the index of the pack |

`--link` sets the URL; without it the storyboard's `links[0]` is used. `--hashtags "#a,#b"` overrides the default
set.

## The agents

`kit/agents/` carries the ten network repurpose agents (Facebook, Instagram, LinkedIn, Medium, Reddit, Threads,
TikTok, Twitter/X, WhatsApp, YouTube) plus the general `repurpose` agent. They delegate to the `repurpose-*`
skills when those are installed; in a workspace without them, the drafts above are the working copy. `new.mjs`
copies the agents into `.claude/agents/` so a film workspace can use them.

The agents and the tool keep the same guardrails: every file is a **DRAFT** for a person to approve; no
auto-posting; no invented engagement metrics or testimonials; link placement follows the platform (X and LinkedIn
in the first comment/reply, Instagram and TikTok in the bio, Reddit in a comment).

## The platform rules the copy follows

| Platform | Limit | Format | Hashtags | Link |
| --- | --- | --- | --- | --- |
| X / Twitter | 280 chars a post | 8–12 post thread + 3–5 standalone | 0–2 | first reply |
| LinkedIn | 3,000 chars | hook-first post + 9–12 slide carousel | 3–5 | first comment |
| Facebook | 40–80 chars optimal | short post, question ending, poll, story | 0–3 | in post is fine |
| Instagram | 2,200 chars (125 visible) | Reel caption + 7–10 slide carousel | 3–5 niche | bio |
| TikTok | — | 15–60 s script + caption | 3–5 | bio |
| Threads | 500 chars a post | 5–10 post thread, no hashtags | 0 | in body is fine |
| YouTube | — | title, description, chapters, tags, community post + poll | 1–3 | description |
| Reddit | title 300 / body 40,000 | peer-to-peer discussion, no marketing | none | comment |
| Medium | — | 1,500–3,000 word article | 5 tags | end |
| WhatsApp | 2,048 chars | channel update + poll | — | in message |

The tone per platform: X concise and direct; LinkedIn professional and opinion-led; Facebook warm and
community-focused; Instagram relaxed and visual; TikTok fast and raw; Threads casual and opinion-led; Reddit
peer-to-peer and evidence first; Medium storytelling; WhatsApp personal. The brand voice stays the same; only the
tone adapts.

## What the pack must carry

- The film's **sourced facts**, not unsourced claims. A number on screen is a claim; a number in a post is one too.
- The actual **chapters** from the acts, so a YouTube description matches the cut.
- The **share copy** (`out/NAME-share.mp4`), the board and `voice/subtitles.srt` as the assets beside the copy.
- The **music credit** when the bed is a library track, and the made-with-Motion-Educator line.
