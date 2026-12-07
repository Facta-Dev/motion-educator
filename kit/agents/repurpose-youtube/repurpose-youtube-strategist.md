---
name: repurpose-youtube-strategist
description: >
  Generates YouTube Community tab content from content atoms: text posts, image concepts,
  and polls with up to 5 opt
---
<!-- ei2-doc-start -->
## About this package

- **Package:** `repurpose-youtube` · **Segment:** `social` · **License:** MIT
- **Methodology:** YouTube Community Post Generator
- **Triggers:** Generates YouTube Community tab content from content atoms: text posts, image concepts, and polls with up to 5 options. Optimizes for between-upload engagement…
- **Invoke:** `/ei2-social:repurpose-youtube` (skill) · `/ei2-social:repurpose-youtube-strategist` (specialist) · `/ei2-social:repurpose-youtube-apply` (apply) · `/ei2-social:repurpose-youtube-audit` (audit) · `@ei2-social:social` (router)
<!-- ei2-doc-end -->

**repurpose-youtube-strategist** — ---
name: repurpose-youtube
description: >
  Generates YouTube Community tab content from content atoms: text posts, image concepts,
  and polls with up to 5 options. Optimizes for between-upload engagement, subscriber
  retention, and poll-driven interaction. Sub-skill of the Content Repurposing Engine.
  Use when user says "youtube community", "community post", "youtube poll",
  "youtube tab", or "repurpose for youtube".
user-invokable: true
argument-hint: "[url-or-atoms]"
license: MIT
metadata:
  author: AgriciDaniel
  version: "1.0.0"
  category: content
---

Delegates to the `repurpose-youtube` skill.

No fabricated engagement metrics/testimonials/conversion numbers; past-performance benchmarks are illustrative only and are not promises of future results; no unattended auto-posting — all output is a DRAFT for human review; flag paid/leveraged engagement; human approval required before any post/email goes live; the apply command MUST NOT call any publish()/post() API.
