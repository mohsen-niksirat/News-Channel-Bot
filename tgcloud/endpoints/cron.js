import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from 'schema';
import { runScanForUser } from 'lib/scanner';
import { isInsideScheduleWindow, isQuietNightHours, parseScheduleWindows, getTehranTime, getTehranOvernightWindowSec } from 'lib/schedule';
import { shouldPublishDailyDigestNow, sendDailyDigestForUser, hasDailyDigestPublishedToday } from 'lib/digest';
import { runNightlyKeyHealthCheck } from 'lib/health_check';
import { getDraftPosts, markPostPublished, markPostRejected, getTodayPublishedStats, getUserSources, updateSourceLastScanned, getRecentHashes, getRecentActivePosts, isPostAlreadyHarvested, getAiKeys, getCustomProviders, saveDraftPost, saveRejectedPostHash, addSource, updateUser, DEFAULT_GLOBAL_SOURCES } from 'lib/db';
import { markKeyResult } from 'lib/ai_router';
import { canonicalizeUrl, computeTextSimilarity } from 'lib/dedup';
import { evaluateEditorialDecision } from 'lib/editorial';
import { buildMiniAppUrl } from 'lib/keyboards';
import { sendRichPostSafe, preparePostForPublishing } from 'lib/rich_post';

function extractNonTgUrlsFromHtml(html) {
  if (!html || typeof html !== 'string') return [];
  const out = [];
  for (const m of html.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)) {
    const u = m[1];
    if (!/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me|telegram\.org)\//i.test(u)) {
      const c = canonicalizeUrl(u);
      if (c && !out.includes(c)) out.push(c);
    }
  }
  return out;
}

function isDuplicateAgainstActivePosts(candidate, activePosts, threshold = 0.42) {
  if (!candidate || !Array.isArray(activePosts) || activePosts.length === 0) return null;
  const candUrls = new Set();
  for (const u of [candidate.sourceUrl, candidate.url, candidate.resourceUrl]) {
    const c = canonicalizeUrl(u || '');
    if (c && !/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\//i.test(c)) {
      candUrls.add(c);
    }
  }
  const candTitles = [candidate.originalTitle, candidate.title, candidate.aiTitle].filter(Boolean);

  for (const p of activePosts) {
    if (!p) continue;
    // 1. Canonical sourceUrl match (exact same article URL or Telegram post URL)
    const pSrcCanon = canonicalizeUrl(p.sourceUrl || '');
    if (pSrcCanon && candidate.sourceUrl && pSrcCanon === canonicalizeUrl(candidate.sourceUrl)) {
      return `dup_source_url:#${p.id}`;
    }
    // 2. Canonical non-Telegram resourceUrl match (catches same DeepMind/blog URL across reposts & feeds!)
    if (candUrls.size > 0) {
      if (pSrcCanon && candUrls.has(pSrcCanon)) {
        return `dup_url:#${p.id}`;
      }
      for (const hUrl of extractNonTgUrlsFromHtml(p.formattedHtml)) {
        if (candUrls.has(hUrl)) {
          return `dup_resource_url:#${p.id}`;
        }
      }
    }
    // 3. Fuzzy title similarity (Persian+English normalized word+trigram Jaccard)
    const pTitles = [p.originalTitle, p.aiTitle].filter(Boolean);
    for (const ct of candTitles) {
      for (const pt of pTitles) {
        if (ct.trim().length < 15 || pt.trim().length < 15) {
          if (ct.trim().toLowerCase() === pt.trim().toLowerCase()) return `dup_title:#${p.id}`;
          continue;
        }
        if (computeTextSimilarity(ct, pt) >= threshold) {
          return `dup_title:#${p.id}`;
        }
      }
    }
  }
  return null;
}

export default async function (input, ctx) {
  console.log('cron: started with input', JSON.stringify(input));
  // Ultra-fast Worker RPC #1: return user state, stale sources, keys, and clean 14-day/30-day dedup snapshot (<150ms)
  if (input?.mode === 'prepare_scan') {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : null;
    const maxSources = input?.maxSources !== undefined ? parseInt(input.maxSources, 10) : 6;
    const allUsers = await db.select().from(users).all();
    const candidates = allUsers.filter(
      (u) => (!targetUserId || u.tgId === targetUserId) && u.channelId && (u.autoPublish || u.scheduleWindows)
    );
    const nowDate = new Date();
    const nowSec = Math.floor(nowDate.getTime() / 1000);
    const payload = [];

    for (const u of candidates) {
      const hasCustomSchedule = Boolean(parseScheduleWindows(u.scheduleWindows));
      const insideWindow = isInsideScheduleWindow(u.scheduleWindows, nowDate, 20);
      const isQuiet = !hasCustomSchedule && isQuietNightHours(nowDate);
      const draftOnly = !insideWindow || isQuiet;

      const allSources = (await getUserSources(u.tgId)).filter((s) => s.enabled);
      const sortByStaleness = (a, b) => (a.lastScannedAt || 0) - (b.lastScannedAt || 0) || (a.id - b.id);
      const tgSources = allSources.filter((s) => s.type === 'telegram').sort(sortByStaleness);
      const rssSources = allSources.filter((s) => s.type === 'rss').sort(sortByStaleness);
      const balanced = [];
      const maxLen = Math.max(tgSources.length, rssSources.length);
      for (let i = 0; i < maxLen; i++) {
        if (i < tgSources.length) balanced.push(tgSources[i]);
        if (i < rssSources.length) balanced.push(rssSources[i]);
      }
      const pickedSources = balanced.slice(0, maxSources);
      for (const s of pickedSources) {
        await updateSourceLastScanned(s.id, nowSec);
      }

      const [keys, customProviders, hashRows, activePosts, todayStats] = await Promise.all([
        getAiKeys(u.tgId),
        getCustomProviders(u.tgId),
        getRecentHashes(u.tgId, 14, 500),
        getRecentActivePosts(u.tgId, 30, 200),
        getTodayPublishedStats(u.tgId),
      ]);

      // Auto-recover expired cooldown keys so the Worker prioritizes healthy keys immediately
      for (const k of keys) {
        if (k.status === 'cooldown' && k.cooldownUntil && k.cooldownUntil <= nowSec) {
          await markKeyResult(k.id, true, 200).catch(() => {});
          k.status = 'active';
          k.cooldownUntil = 0;
        }
      }

      // Collect canonical non-Telegram URLs (both sourceUrl and resourceUrl inside formattedHtml) across 30 days
      const recentUrlSet = new Set();
      for (const p of activePosts) {
        const srcC = canonicalizeUrl(p.sourceUrl || '');
        if (srcC) recentUrlSet.add(srcC);
        for (const hUrl of extractNonTgUrlsFromHtml(p.formattedHtml)) {
          recentUrlSet.add(hUrl);
        }
      }

      payload.push({
        user: {
          tgId: u.tgId,
          channelId: u.channelId,
          autoPublish: Boolean(u.autoPublish),
          publishMode: u.publishMode || 'smart',
          preferredAiProvider: u.preferredAiProvider || 'gemini',
          preferredModel: u.preferredModel || 'gemini-3.1-flash-lite',
          routingPolicy: u.routingPolicy || 'fallback',
          footerText: u.footerText,
          showSourceLink: u.showSourceLink !== false,
          maxPostsPerDay: u.maxPostsPerDay || 10,
          minEditorialScore: u.minEditorialScore || 6,
          toneProfile: u.toneProfile || 'standard',
          toneCustom: u.toneCustom || null,
        },
        draftOnly,
        insideWindow,
        isQuiet,
        sources: pickedSources.map((s) => ({
          id: s.id,
          name: s.name,
          type: s.type,
          urlOrHandle: s.urlOrHandle,
          category: s.category || 'tech',
          categories: s.categories || null,
        })),
        keys: keys.map((k) => ({
          id: k.id,
          provider: k.provider,
          apiKey: k.apiKey,
          baseUrl: k.baseUrl || null,
          status: k.status,
          cooldownUntil: k.cooldownUntil || 0,
          sortOrder: k.sortOrder || 0,
        })),
        customProviders: customProviders.map((cp) => ({
          slug: cp.slug,
          baseUrl: cp.baseUrl,
          defaultModel: cp.defaultModel,
        })),
        recentHashes: hashRows.map((h) => h.originalHash).filter(Boolean),
        recentUrls: Array.from(recentUrlSet).slice(0, 500),
        recentTitles: activePosts.slice(0, 200).map((p) => ({
          originalTitle: p.originalTitle || '',
          aiTitle: p.aiTitle || '',
          sourceUrl: p.sourceUrl || '',
        })),
        todayStats,
        nowSec,
      });
    }

    return { ok: true, mode: 'prepare_scan', users: payload };
  }

  // Ultra-fast Worker RPC #2: record AI key health result (<50ms)
  if (input?.mode === 'mark_key_result') {
    const keyId = parseInt(input?.keyId, 10);
    if (keyId) {
      await markKeyResult(keyId, Boolean(input?.success), input?.statusCode || 200);
    }
    return { ok: true, mode: 'mark_key_result' };
  }

  // Ultra-fast Worker RPC #3: save & optionally publish one rewritten item with HARD server-side dedup (<300ms)
  if (input?.mode === 'publish_item') {
    const { userId, item, draftOnly = false } = input;
    if (!userId || !item || !item.originalHash) {
      return { ok: false, error: 'Missing userId or item.originalHash' };
    }
    const allUsers = await db.select().from(users).all();
    const u = allUsers.find((row) => row.tgId === parseInt(userId, 10));
    if (!u) return { ok: false, error: 'User not found' };

    if (item.rejected) {
      const already = await isPostAlreadyHarvested(u.tgId, item.originalHash);
      if (!already) {
        await saveRejectedPostHash({
          userId: u.tgId,
          sourceName: item.sourceName,
          sourceUrl: item.sourceUrl,
          originalTitle: item.originalTitle || item.aiTitle || '',
          originalHash: item.originalHash,
          category: item.category || 'tech',
        }).catch(() => {});
      }
      return { ok: true, status: 'rejected' };
    }

    // HARD SERVER-SIDE DEDUP GUARD #1: exact all-time originalHash check
    if (await isPostAlreadyHarvested(u.tgId, item.originalHash)) {
      return { ok: true, status: 'duplicate', reason: 'hash_exists' };
    }

    // HARD SERVER-SIDE DEDUP GUARD #2: 30-day canonical sourceUrl, resourceUrl & fuzzy Persian/English title check
    const activePosts = await getRecentActivePosts(u.tgId, 30, 250);
    const dupReason = isDuplicateAgainstActivePosts(item, activePosts, 0.42);
    if (dupReason) {
      await saveRejectedPostHash({
        userId: u.tgId,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        originalTitle: item.originalTitle || item.aiTitle || '',
        originalHash: item.originalHash,
        category: item.category || 'tech',
      }).catch(() => {});
      return { ok: true, status: 'duplicate', reason: dupReason };
    }

    const formattedHtml = preparePostForPublishing({
      post: {
        aiTitle: item.aiTitle,
        aiSummary: item.aiSummary,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        resourceUrl: item.resourceUrl || null,
        resourceLabel: item.resourceLabel || '',
        imageUrl: item.imageUrl || null,
        mediaUrls: item.imageUrls || null,
        videoUrl: item.videoUrl || null,
        details: item.details || [],
        importance: item.importance || 3,
        whyItMatters: item.whyItMatters || '',
        discussionPrompt: item.discussionPrompt || '',
        tags: item.tags || [],
      },
      user: u,
      details: item.details || [],
    });

    const saved = await saveDraftPost({
      userId: u.tgId,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      originalTitle: item.originalTitle || item.aiTitle,
      originalHash: item.originalHash,
      aiTitle: item.aiTitle,
      aiSummary: item.aiSummary,
      formattedHtml,
      imageUrl: item.imageUrl || null,
      imageUrls: item.imageUrls || null,
      videoUrl: item.videoUrl || null,
      category: item.category || 'tech',
      importance: item.importance || 3,
    });

    if (u.autoPublish && u.channelId && !draftOnly) {
      const todayStats = await getTodayPublishedStats(u.tgId);
      const decision = evaluateEditorialDecision({
        item,
        importance: item.importance || 3,
        viralScore: item.viralScore || null,
        todayStats,
        user: u,
        nowSec: Math.floor(Date.now() / 1000),
      });
      if (!decision.shouldPublish) {
        return { ok: true, status: 'draft_gated', reason: decision.reason, id: saved.id, score: decision.compositeScore, required: decision.requiredScore };
      }
      const sent = await sendRichPostSafe({
        chatId: u.channelId,
        postHtml: formattedHtml,
        imageUrl: item.imageUrl || null,
        imageUrls: item.imageUrls || null,
        videoUrl: item.videoUrl || null,
        buttons: null,
        disableWebPagePreview: true,
        disableNotification: (item.importance || 3) < 5,
      });
      if (sent && sent.message_id) {
        await markPostPublished(saved.id, sent.message_id);
        return { ok: true, status: 'published', id: saved.id, messageId: sent.message_id };
      }
    }

    return { ok: true, status: 'draft', id: saved.id };
  }

  // Ultra-fast Worker RPC #4: flush 1 eligible queued draft during quiet daytime gaps to keep hourly cadence steady
  if (input?.mode === 'flush_draft') {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : null;
    if (!targetUserId) return { ok: false, error: 'Missing userId' };
    const allUsers = await db.select().from(users).all();
    const u = allUsers.find((row) => row.tgId === targetUserId);
    if (!u || !u.autoPublish || !u.channelId) return { ok: true, status: 'skipped' };

    const nowDate = new Date();
    const nowSec = Math.floor(nowDate.getTime() / 1000);
    const hasCustomSchedule = Boolean(parseScheduleWindows(u.scheduleWindows));
    if (!isInsideScheduleWindow(u.scheduleWindows, nowDate, 20) || (!hasCustomSchedule && isQuietNightHours(nowDate))) {
      return { ok: true, status: 'quiet_hours' };
    }

    const digestPublishedToday = await hasDailyDigestPublishedToday(u.tgId, nowDate);
    const overnightWin = getTehranOvernightWindowSec(nowDate);
    const pendingDrafts = await getDraftPosts(u.tgId, 20);
    const recentPublished = (await getRecentActivePosts(u.tgId, 30, 200)).filter((p) => p.status === 'published');
    const todayStats = await getTodayPublishedStats(u.tgId);

    for (const draft of pendingDrafts) {
      // Skip drafts older than 48h so stale news never leaks out later
      if ((draft.createdAt || 0) < nowSec - 48 * 3600) {
        await markPostRejected(draft.id).catch(() => {});
        continue;
      }
      // Keep today's 01:00–07:00 drafts for morning digest if digest hasn't run yet
      if (!digestPublishedToday && (draft.createdAt || 0) >= overnightWin.startSec && (draft.createdAt || 0) < overnightWin.endSec) {
        continue;
      }
      // Reject duplicate draft if already published!
      const dupReason = isDuplicateAgainstActivePosts(
        { sourceUrl: draft.sourceUrl, originalTitle: draft.originalTitle, aiTitle: draft.aiTitle },
        recentPublished,
        0.42
      );
      if (dupReason) {
        await markPostRejected(draft.id).catch(() => {});
        continue;
      }
      const decision = evaluateEditorialDecision({
        item: draft,
        importance: draft.importance,
        viralScore: null,
        todayStats,
        user: u,
        nowSec,
      });
      if (!decision.shouldPublish) {
        if (decision.reason === 'min_spacing' || decision.reason === 'daily_cap_reached') {
          return { ok: true, status: 'deferred', reason: decision.reason };
        }
        continue;
      }
      const postHtml = draft.formattedHtml || preparePostForPublishing({ post: draft, user: u });
      const sent = await sendRichPostSafe({
        chatId: u.channelId,
        postHtml,
        imageUrl: draft.imageUrl,
        mediaUrls: draft.mediaUrls,
        videoUrl: draft.videoUrl,
        buttons: null,
        disableWebPagePreview: true,
        disableNotification: (draft.importance || 3) < 5,
      });
      if (sent && sent.message_id) {
        await markPostPublished(draft.id, sent.message_id);
        return { ok: true, status: 'flushed', id: draft.id, messageId: sent.message_id };
      }
    }
    return { ok: true, status: 'no_eligible_draft' };
  }

  // One-time cleanup: reject duplicate/stale pending drafts so they can never be published again
  if (input?.mode === 'dedup_cleanup') {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : 65807806;
    const nowSec = Math.floor(Date.now() / 1000);
    const pendingDrafts = await getDraftPosts(targetUserId, 100);
    const recentPublished = (await getRecentActivePosts(targetUserId, 30, 250)).filter((p) => p.status === 'published');
    let rejectedCount = 0;
    const kept = [];
    for (const draft of pendingDrafts) {
      const isOld = (draft.createdAt || 0) < nowSec - 48 * 3600;
      const isDup = isDuplicateAgainstActivePosts(
        { sourceUrl: draft.sourceUrl, originalTitle: draft.originalTitle, aiTitle: draft.aiTitle },
        [...recentPublished, ...kept],
        0.42
      );
      if (isOld || isDup) {
        await markPostRejected(draft.id).catch(() => {});
        rejectedCount++;
      } else {
        kept.push(draft);
      }
    }
    return { ok: true, mode: 'dedup_cleanup', scannedDrafts: pendingDrafts.length, rejectedCount, remainingDrafts: kept.length };
  }

  if (input?.mode === 'reset_menu_button') {
    const res = await api.setChatMenuButton({
      menu_button: {
        type: 'web_app',
        text: 'استودیو خبر 📰',
        web_app: { url: buildMiniAppUrl() },
      },
    });
    return { ok: true, mode: 'reset_menu_button', result: res ? 'done' : 'no-response' };
  }
  if (input?.mode === 'seed_ai_sources') {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : 65807806;
    const existing = await getUserSources(targetUserId);
    const existingUrls = new Set(existing.map((s) => (s.urlOrHandle || '').toLowerCase().trim()));
    const added = [];
    for (const s of DEFAULT_GLOBAL_SOURCES) {
      if (!existingUrls.has(s.urlOrHandle.toLowerCase().trim())) {
        const created = await addSource(targetUserId, s);
        added.push(created.name);
      }
    }
    if (input?.fixProvider) {
      await updateUser(targetUserId, {
        preferredAiProvider: 'gemini',
        preferredModel: 'gemini-3.1-flash-lite',
      });
    }
    return { ok: true, mode: 'seed_ai_sources', addedCount: added.length, added };
  }
  if (input?.mode === 'nightly_health' || input?.mode === 'health_check') {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : null;
    const allUsers = await db.select().from(users).all();
    const candidateUsers = allUsers.filter((u) => !targetUserId || u.tgId === targetUserId);
    const results = [];
    for (const u of candidateUsers) {
      try {
        const checkRes = await runNightlyKeyHealthCheck(u.tgId);
        if (checkRes.changed && checkRes.report) {
          await api.sendMessage({
            chat_id: u.tgId,
            text: checkRes.report,
            parse_mode: 'HTML',
          }).catch((err) => console.warn(`cron: failed to send health alert to ${u.tgId}:`, err.message));
        }
        results.push({ tgId: u.tgId, changed: checkRes.changed, totalKeys: checkRes.totalKeys });
      } catch (err) {
        results.push({ tgId: u.tgId, error: err.message });
      }
    }
    return { ok: true, mode: 'nightly_health', results };
  }
  if (input?.mode === 'digest') {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : null;
    const allUsers = await db.select().from(users).all();
    const candidateUsers = allUsers.filter((u) => !targetUserId || u.tgId === targetUserId);
    const results = [];
    for (const u of candidateUsers) {
      if (!u.channelId) continue;
      if (!shouldPublishDailyDigestNow(u)) {
        console.log(`cron: user ${u.tgId} outside morning window for digest`);
        continue;
      }
      if (await hasDailyDigestPublishedToday(u.tgId)) {
        console.log(`cron: user ${u.tgId} already published daily digest today`);
        continue;
      }
      try {
        const res = await sendDailyDigestForUser(u.tgId, null, true);
        results.push({ tgId: u.tgId, ...res });
      } catch (err) {
        results.push({ tgId: u.tgId, error: err.message });
      }
    }
    return { ok: true, results };
  }
  try {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : null;
    const allUsers = await db.select().from(users).all();
    console.log('cron: found users count =', allUsers.length);
    const results = [];

    // Filter candidate users who actually have a channel and automated publishing/schedule enabled
    const candidateUsers = allUsers.filter(u => 
      (!targetUserId || u.tgId === targetUserId) &&
      u.channelId && 
      (u.autoPublish || u.scheduleWindows)
    );

    console.log('cron: active candidate users =', candidateUsers.length);
    if (candidateUsers.length === 0) {
      return { ok: true, results: [], message: 'No active candidate users with auto-publish or schedules' };
    }

    // Run candidate users sequentially with a strict overall wall-clock budget (20s) to avoid 30s gateway timeouts
    const cronStartMs = Date.now();
    const CRON_BUDGET_MS = 20000;
    for (const u of candidateUsers) {
      const remainingCronMs = CRON_BUDGET_MS - (Date.now() - cronStartMs);
      if (remainingCronMs < 4000) {
        console.log(`cron: stopping loop before user ${u.tgId} (remainingCronMs=${remainingCronMs}ms < 4000ms)`);
        break;
      }
      console.log('cron: checking user', u.tgId, 'channel:', u.channelId, 'autoPublish:', u.autoPublish, 'scheduleWindows:', u.scheduleWindows);

      // Schedule window calculation (Asia/Tehran) with 20-min tolerance & quiet hours guard (01:00–07:00)
      const nowDate = new Date();
      const tehranNow = getTehranTime(nowDate);
      const hasCustomSchedule = Boolean(parseScheduleWindows(u.scheduleWindows));
      const insideWindow = isInsideScheduleWindow(u.scheduleWindows, nowDate, 20);
      const isQuiet = !hasCustomSchedule && isQuietNightHours(nowDate);
      const draftOnly = !insideWindow || isQuiet;

      try {
        // 0. Morning Digest («اخبار صبحگاهی») backup trigger between 07:00 and 12:00 Tehran time
        const isMorningDigestWindow = tehranNow.totalMinutes >= 420 && tehranNow.totalMinutes < 720;
        let digestPublishedToday = await hasDailyDigestPublishedToday(u.tgId, nowDate);
        let morningDigestSent = false;
        if (isMorningDigestWindow && u.channelId && u.autoPublish && !digestPublishedToday) {
          try {
            console.log(`cron: morning digest backup trigger for ${u.tgId} at ${tehranNow.timeStr} Tehran`);
            const digestRes = await sendDailyDigestForUser(u.tgId, null, true);
            if (digestRes?.published) {
              morningDigestSent = true;
              digestPublishedToday = true;
            }
          } catch (digErr) {
            console.warn(`cron: morning digest backup error for ${u.tgId}:`, digErr.message);
          }
        }

        // 1. If autoPublish is active and we are inside daytime/schedule window, flush at most 1 pending draft
        //    (skipping today's 01:00–07:00 overnight drafts if the morning digest hasn't run yet)
        let flushedDrafts = 0;
        if (u.autoPublish && u.channelId && !draftOnly) {
          const pendingDrafts = await getDraftPosts(u.tgId, 10);
          const overnightWin = getTehranOvernightWindowSec(nowDate);
          const flushableDrafts = pendingDrafts.filter((d) => {
            if (!digestPublishedToday && (d.createdAt || 0) >= overnightWin.startSec && (d.createdAt || 0) < overnightWin.endSec) {
              return false;
            }
            return true;
          });
          const todayStats = await getTodayPublishedStats(u.tgId);
          for (const draft of flushableDrafts.slice(0, 1)) {
            try {
              const decision = evaluateEditorialDecision({
                item: draft,
                importance: draft.importance,
                viralScore: null,
                todayStats,
                user: u,
                nowSec: Math.floor(Date.now() / 1000),
              });
              if (!decision.shouldPublish) {
                console.log(`cron: skipping draft #${draft.id} (${decision.reason}, score=${decision.compositeScore}/${decision.requiredScore})`);
                continue;
              }
              const postHtml = draft.formattedHtml || preparePostForPublishing({ post: draft, user: u });
              const sent = await sendRichPostSafe({
                chatId: u.channelId,
                postHtml,
                imageUrl: draft.imageUrl,
                mediaUrls: draft.mediaUrls,
                videoUrl: draft.videoUrl,
                buttons: null,
                disableWebPagePreview: true,
                disableNotification: (draft.importance || 3) < 5,
              });
              if (sent && sent.message_id) {
                await markPostPublished(draft.id, sent.message_id);
                flushedDrafts++;
              }
            } catch (flErr) {
              console.warn(`cron: failed to flush draft #${draft.id}:`, flErr.message);
            }
          }
        }

        // 2. Scan least-recently scanned sources in round-robin order
        // Tuned to fit comfortably under tgcloud's strict 3,000ms wall-clock execution limit
        const scanMaxSources = input?.maxSources !== undefined ? parseInt(input.maxSources, 10) : 2;
        const scanMaxItems = input?.maxItems !== undefined ? parseInt(input.maxItems, 10) : 1;
        const scanTimeBudgetMs = input?.timeBudgetMs !== undefined ? parseInt(input.timeBudgetMs, 10) : 2800;
        console.log(`cron: calling runScanForUser for ${u.tgId} (insideWindow=${insideWindow}, isQuiet=${isQuiet}, draftOnly=${draftOnly}, flushedDrafts=${flushedDrafts}, morningDigestSent=${morningDigestSent}, maxSources=${scanMaxSources}, maxItems=${scanMaxItems}, timeBudgetMs=${scanTimeBudgetMs})`);
        await runScanForUser(u.tgId, null, { draftOnly, skipDraftFlush: true, maxSources: scanMaxSources, maxItems: scanMaxItems, timeBudgetMs: scanTimeBudgetMs });
        console.log('cron: finished runScanForUser for', u.tgId);
        results.push({
          tgId: u.tgId,
          channel: u.channelId,
          auto: Boolean(u.autoPublish),
          insideWindow,
          isQuiet,
          draftOnly,
          morningDigestSent,
          flushedDrafts,
          status: 'scanned',
        });
      } catch (err) {
        console.error('cron: scan error for', u.tgId, err.message);
        results.push({ tgId: u.tgId, channel: u.channelId, error: err.message });
      }
    }

    return { ok: true, results };
  } catch (fatal) {
    console.error('cron: fatal error', fatal.message);
    return { ok: false, error: fatal.message, stack: fatal.stack };
  }
}
