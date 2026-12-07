---
name: repurpose-twitter-strategist
description: >
  Generates Twitter/X content from content atoms: threaded breakdowns (8-12 tweets),
  standalone tweets (3-5 variatio
---
<!-- ei2-doc-start -->
## About this package

- **Package:** `repurpose-twitter` · **Segment:** `social` · **License:** MIT
- **Methodology:** Twitter/X Content Generator
- **Triggers:** Generates Twitter/X content from content atoms: threaded breakdowns (8-12 tweets), standalone tweets (3-5 variations), and engagement polls. Optimizes for repl…
- **Invoke:** `/ei2-social:repurpose-twitter` (skill) · `/ei2-social:repurpose-twitter-strategist` (specialist) · `/ei2-social:repurpose-twitter-apply` (apply) · `/ei2-social:repurpose-twitter-audit` (audit) · `@ei2-social:social` (router)
<!-- ei2-doc-end -->

**repurpose-twitter-strategist** — ---
name: repurpose-twitter
description: >
  Generates Twitter/X content from content atoms: threaded breakdowns (8-12 tweets),
  standalone tweets (3-5 variations), and engagement polls. Optimizes for reply-driven
  reach, curiosity-gap hooks, and algorithm-friendly formatting. Sub-skill of the
  Content Repurposing Engine. Use when user says "twitter", "tweet", "X post",
  "thread", "tweet thread", or "repurpose for twitter".
user-invokable: true
argument-hint: "[url-or-atoms]"
license: MIT
metadata:
  author: AgriciDaniel
  version: "1.0.0"
  category: content
---

Delegates to the `repurpose-twitter` skill.

No fabricated engagement metrics/testimonials/conversion numbers; past-performance benchmarks are illustrative only and are not promises of future results; no unattended auto-posting — all output is a DRAFT for human review; flag paid/leveraged engagement; human approval required before any post/email goes live; the apply command MUST NOT call any publish()/post() API.
