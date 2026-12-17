# Graph Report - NewsStudio_Bot  (2026-12-18)

## Corpus Check
- 51 files · ~59,994 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 5 file(s) not represented in the graph (top: (none) 2, .jsonc 2, .xml 1)

## Summary
- 370 nodes · 555 edges · 26 communities (22 shown, 4 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 2 edges (avg confidence: 0.95)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `81389b94`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- ref_lib
- db.js
- ai_router.js
- keyboards.js
- steps
- steps
- steps
- 🚀 راهنمای نصب و راه‌اندازی سریع
- rich_post.js
- package.json
- schema.test.js
- LruTtlCache
- harvester.js
- auth.js
- categories.test.js
- sdk.js
- schedule.test.js
- dedup.js
- pricing.js
- schema.js
- health_check.js
- editorial.js
- index.js

## God Nodes (most connected - your core abstractions)
1. `getUser()` - 15 edges
2. `LruTtlCache` - 9 edges
3. `runNightlyKeyHealthCheck()` - 9 edges
4. `[1.2.0] — 2026-11-01` - 9 edges
5. `harvestRssFeed()` - 8 edges
6. `parseTelegramWebHtml()` - 8 edges
7. `runHealthCheckForUser()` - 8 edges
8. `parseJinaTelegramMarkdown()` - 7 edges
9. `sendRichPostSafe()` - 7 edges
10. `sendDailyDigestForUser()` - 6 edges

## Surprising Connections (you probably didn't know these)
- `💰 Phase 5 — Token Pricing Transparency, Nightly Key Health & Full Data Wipe` --references--> `runNightlyKeyHealthCheck()`  [INFERRED]
  CHANGELOG.md → tgcloud/lib/health_check.js
- `🎨 Phase 1 — AI Editorial Tone Profiles & Writing Styles` --references--> `generateNewsRewrite()`  [INFERRED]
  CHANGELOG.md → tgcloud/lib/ai_router.js

## Import Cycles
- None detected.

## Communities (26 total, 4 thin omitted)

### Community 0 - "ref_lib"
Cohesion: 0.10
Nodes (10): NEW_SOURCES, ADMIN_ID, buildDailyDigestBulletin(), getTehranDateString(), getTopDigestPostsForUser(), hasDailyDigestPublishedToday(), sendDailyDigestForUser(), shouldPublishDailyDigestNow() (+2 more)

### Community 1 - "db.js"
Cohesion: 0.07
Nodes (20): addSource(), DEFAULT_GLOBAL_SOURCES, DEFAULT_SOURCE_CATEGORIES, deleteSource(), getAiKeys(), getCustomProviders(), getDraftPosts(), getRecentPosts() (+12 more)

### Community 2 - "ai_router.js"
Cohesion: 0.11
Nodes (19): [1.2.0] — 2026-11-01, [1.2.1] — 2026-11-01, Changelog — NewsStudio 2026, 🛠️ Critical Bug Fixes & Refinements, 🚀 Highlights, 📦 Honest Status of Items, 🎨 Phase 1 — AI Editorial Tone Profiles & Writing Styles, ⏱️ Phase 2 — Topic Categories & Scheduled Publishing Windows (+11 more)

### Community 3 - "keyboards.js"
Cohesion: 0.11
Nodes (3): buildMiniAppUrl(), mainMenuKeyboard(), mainReplyKeyboard()

### Community 4 - "steps"
Cohesion: 0.11
Nodes (18): runs-on, steps, timeout-minutes, TGCLOUD_TOKEN, jobs, daily-digest, name, on (+10 more)

### Community 5 - "steps"
Cohesion: 0.11
Nodes (18): TGCLOUD_TOKEN, runs-on, steps, timeout-minutes, jobs, hourly-scan, name, on (+10 more)

### Community 6 - "steps"
Cohesion: 0.11
Nodes (18): TGCLOUD_TOKEN, jobs, nightly-health, name, runs-on, steps, timeout-minutes, on (+10 more)

### Community 7 - "🚀 راهنمای نصب و راه‌اندازی سریع"
Cohesion: 0.12
Nodes (15): 📋 Bot Commands (`BOTCOMMANDS.txt`), 🇬🇧 English Documentation, ✨ Key Features, 📄 License, Modern Serverless AI Newsroom & Auto-Publishing Engine for Telegram Channels, 🗞️ NewsStudio 2026 (استودیو خبر), 🇮🇷 راهنمای فارسی, 🚀 راهنمای نصب و راه‌اندازی سریع (+7 more)

### Community 9 - "rich_post.js"
Cohesion: 0.31
Nodes (13): buildBulletinPost(), buildEditorialPost(), buildPostButtons(), escHtml(), normalizeButtonUrl(), normalizeSafeImageUrl(), normalizeSafeVideoUrl(), parseSafeMediaUrls() (+5 more)

### Community 10 - "package.json"
Cohesion: 0.17
Nodes (12): dependencies, @tgcloud/cli@^0.2.0, description, name, scripts, build:app, migrate, push (+4 more)

### Community 11 - "schema.test.js"
Cohesion: 0.15
Nodes (5): projectRoot, getAllJsFiles(), projectRoot, schemaPath, tgcloudDir

### Community 12 - "LruTtlCache"
Cohesion: 0.19
Nodes (3): cachedFetchText(), globalJinaCache, LruTtlCache

### Community 13 - "harvester.js"
Cohesion: 0.43
Nodes (13): cleanMediaUrl(), cleanText(), extractArticleMedia(), extractArticleOgImage(), extractExternalLinksFromHtml(), harvestRssFeed(), harvestTelegramChannel(), hashString() (+5 more)

### Community 14 - "auth.js"
Cohesion: 0.35
Nodes (9): computeSignedToken(), getBotToken(), hmacSha256Bytes(), hmacSha256Hex(), rotr(), sha256Bytes(), timingSafeEqualHex(), validateApiAuth() (+1 more)

### Community 15 - "categories.test.js"
Cohesion: 0.31
Nodes (7): CATEGORY_LABELS, parseSourceCategories(), toggleCategoryInList(), VALID_CATEGORIES, parseAiNewsJson(), TONE_PROFILES, validateAiResourceUrl()

### Community 16 - "sdk.js"
Cohesion: 0.25
Nodes (4): api, db, sentMessages, store

### Community 17 - "schedule.test.js"
Cohesion: 0.56
Nodes (7): formatScheduleWindowsPersian(), getTehranOvernightWindowSec(), getTehranTime(), isInsideScheduleWindow(), isQuietNightHours(), isValidTimeFormat(), parseScheduleWindows()

### Community 18 - "dedup.js"
Cohesion: 0.29
Nodes (9): AD_SPAM_PATTERNS, canonicalizeUrl(), computeTextSimilarity(), extractTrigramSet(), extractWordSet(), isDuplicateOfRecentPosts(), jaccard(), normalizeText() (+1 more)

### Community 20 - "pricing.js"
Cohesion: 0.38
Nodes (6): calculateTokenCost(), calculateUsageBreakdown(), formatCostUsd(), PRICE_TABLE, PRICING_DISCLAIMER, PRICING_LAST_UPDATED

### Community 21 - "schema.js"
Cohesion: 0.29
Nodes (6): aiKeys, customProviders, posts, sources, tokenUsage, users

### Community 23 - "health_check.js"
Cohesion: 0.51
Nodes (9): escHtml(), maskKey(), runHealthCheckForUser(), runNightlyKeyHealthCheck(), testCustomKey(), testDeepSeekKey(), testGeminiKey(), testGroqKey() (+1 more)

### Community 24 - "editorial.js"
Cohesion: 0.53
Nodes (5): evaluateEditorialDecision(), getMediaRichnessBonus(), getSourceCountToday(), isPrimaryTechSource(), PRIMARY_TECH_SOURCES

## Knowledge Gaps
- **4 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `runNightlyKeyHealthCheck()` connect `health_check.js` to `ai_router.js`?**
  _High betweenness centrality (0.019) - this node is a cross-community bridge._
- **Should `ref_lib` be split into smaller, more focused modules?**
  _Cohesion score 0.1014799154334038 - nodes in this community are weakly interconnected._
- **Should `db.js` be split into smaller, more focused modules?**
  _Cohesion score 0.0728744939271255 - nodes in this community are weakly interconnected._
- **Should `ai_router.js` be split into smaller, more focused modules?**
  _Cohesion score 0.11428571428571428 - nodes in this community are weakly interconnected._
- **Should `keyboards.js` be split into smaller, more focused modules?**
  _Cohesion score 0.11052631578947368 - nodes in this community are weakly interconnected._
- **Should `steps` be split into smaller, more focused modules?**
  _Cohesion score 0.10526315789473684 - nodes in this community are weakly interconnected._
- **Should `steps` be split into smaller, more focused modules?**
  _Cohesion score 0.10526315789473684 - nodes in this community are weakly interconnected._