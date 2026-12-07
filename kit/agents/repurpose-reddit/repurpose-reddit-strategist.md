---
name: repurpose-reddit-strategist
description: >
  Generates Reddit discussion posts adapted to subreddit culture and norms.
  Produces peer-to-peer, non-promotional c
---
<!-- ei2-doc-start -->
## About this package

- **Package:** `repurpose-reddit` · **Segment:** `social` · **License:** MIT
- **Methodology:** Reddit Discussion Post Generator
- **Triggers:** Generates Reddit discussion posts adapted to subreddit culture and norms. Produces peer-to-peer, non-promotional content with genuine discussion prompts and su…
- **Invoke:** `/ei2-social:repurpose-reddit` (skill) · `/ei2-social:repurpose-reddit-strategist` (specialist) · `/ei2-social:repurpose-reddit-apply` (apply) · `/ei2-social:repurpose-reddit-audit` (audit) · `@ei2-social:social` (router)
<!-- ei2-doc-end -->

**repurpose-reddit-strategist** — ---
name: repurpose-reddit
description: >
  Generates Reddit discussion posts adapted to subreddit culture and norms.
  Produces peer-to-peer, non-promotional content with genuine discussion
  prompts and subreddit-specific recommendations. Sub-skill of the Content
  Repurposing Engine. Use when user says "reddit", "reddit post", "subreddit",
  "reddit discussion", or "repurpose for reddit".
user-invokable: true
argument-hint: "[url-or-atoms]"
license: MIT
metadata:
  author: AgriciDaniel
  version: "1.0.0"
  category: content
---

Delegates to the `repurpose-reddit` skill.

No fabricated engagement metrics/testimonials/conversion numbers; past-performance benchmarks are illustrative only and are not promises of future results; no unattended auto-posting — all output is a DRAFT for human review; flag paid/leveraged engagement; human approval required before any post/email goes live; the apply command MUST NOT call any publish()/post() API.
