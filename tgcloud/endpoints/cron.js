import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from 'schema';
import { runScanForUser } from 'lib/scanner';
import { isInsideScheduleWindow, isQuietNightHours, parseScheduleWindows, getTehranTime, getTehranOvernightWindowSec } from 'lib/schedule';
import { shouldPublishDailyDigestNow, sendDailyDigestForUser, hasDailyDigestPublishedToday } from 'lib/digest';
import { runNightlyKeyHealthCheck } from 'lib/health_check';
import { getDraftPosts, markPostPublished, getTodayPublishedStats, getUserSources, updateSourceLastScanned, getRecentPosts, getAiKeys, getCustomProviders, saveDraftPost, saveRejectedPostHash, addSource, updateUser, DEFAULT_GLOBAL_SOURCES } from 'lib/db';
import { markKeyResult } from 'lib/ai_router';
import { evaluateEditorialDecision } from 'lib/editorial';
import { buildMiniAppUrl } from 'lib/keyboards';
import { sendRichPostSafe, preparePostForPublishing } from 'lib/rich_post';

export default async function (input, ctx) {
  console.log('cron: started with input', JSON.stringify(input));
  // Ultra-fast Worker RPC #1: return user state, stale sources, keys, and recent posts (<100ms)
  if (input?.mode === 'prepare_scan') {
    const targetUserId = input?.userId ? parseInt(input.userId, 10) : null;
    const maxSources = input?.maxSources ? parseInt(input.maxSources, 10) : 6;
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

      const [keys, customProviders, recentPosts, todayStats] = await Promise.all([
        getAiKeys(u.tgId),
        getCustomProviders(u.tgId),
        getRecentPosts(u.tgId, 48, 80),
        getTodayPublishedStats(u.tgId),
      ]);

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
          sortOrder: k.sortOrder || 0,
        })),
        customProviders: customProviders.map((cp) => ({
          slug: cp.slug,
          baseUrl: cp.baseUrl,
          defaultModel: cp.defaultModel,
        })),
        recentHashes: recentPosts.map((p) => p.originalHash),
        recentTitles: recentPosts.slice(0, 40).map((p) => ({
          originalTitle: p.originalTitle || '',
          aiTitle: p.aiTitle || '',
          sourceUrl: p.sourceUrl || '',
        })),
        todayStats,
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

  // Ultra-fast Worker RPC #3: save & optionally publish one rewritten item (<300ms)
  if (input?.mode === 'publish_item') {
    const { userId, item, draftOnly = false } = input;
    if (!userId || !item || !item.originalHash) {
      return { ok: false, error: 'Missing userId or item.originalHash' };
    }
    const allUsers = await db.select().from(users).all();
    const u = allUsers.find((row) => row.tgId === parseInt(userId, 10));
    if (!u) return { ok: false, error: 'User not found' };

    if (item.rejected) {
      await saveRejectedPostHash({
        userId: u.tgId,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        originalTitle: item.originalTitle || item.aiTitle || '',
        originalHash: item.originalHash,
        category: item.category || 'tech',
      }).catch(() => {});
      return { ok: true, status: 'rejected' };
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
        return { ok: true, status: 'draft_gated', reason: decision.reason, id: saved.id };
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
