---
name: repurpose-facebook-strategist
description: >
  Generates Facebook content from content atoms: community-focused text posts, polls
  with up to 10 options, and stor
---
<!-- ei2-doc-start -->
## About this package

- **Package:** `repurpose-facebook` · **Segment:** `social` · **License:** MIT
- **Methodology:** Facebook Content Generator
- **Triggers:** Generates Facebook content from content atoms: community-focused text posts, polls with up to 10 options, and story scripts. Optimizes for saves, DM shares, an…
- **Invoke:** `/ei2-social:repurpose-facebook` (skill) · `/ei2-social:repurpose-facebook-strategist` (specialist) · `/ei2-social:repurpose-facebook-apply` (apply) · `/ei2-social:repurpose-facebook-audit` (audit) · `@ei2-social:social` (router)
<!-- ei2-doc-end -->

**repurpose-facebook-strategist** — ---
name: repurpose-facebook
description: >
  Generates Facebook content from content atoms: community-focused text posts, polls
  with up to 10 options, and story scripts. Optimizes for saves, DM shares, and
  question-ending formats that drive comments. Sub-skill of the Content Repurposing
  Engine. Use when user says "facebook", "facebook post", "facebook poll",
  "facebook story", or "repurpose for facebook".
user-invokable: true
argument-hint: "[url-or-atoms]"
license: MIT
metadata:
  author: AgriciDaniel
  version: "1.0.0"
  category: content
---

Delegates to the `repurpose-facebook` skill.

No fabricated engagement metrics/testimonials/conversion numbers; past-performance benchmarks are illustrative only and are not promises of future results; no unattended auto-posting — all output is a DRAFT for human review; flag paid/leveraged engagement; human approval required before any post/email goes live; the apply command MUST NOT call any publish()/post() API.
