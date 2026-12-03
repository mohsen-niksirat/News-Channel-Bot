import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from 'schema';
import { runScanForUser } from 'lib/scanner';
import { isInsideScheduleWindow, isQuietNightHours, parseScheduleWindows } from 'lib/schedule';
import { shouldPublishDailyDigestNow, sendDailyDigestForUser, hasDailyDigestPublishedToday } from 'lib/digest';
import { runNightlyKeyHealthCheck } from 'lib/health_check';
import { getDraftPosts, markPostPublished, getTodayPublishedStats, getUserSources, addSource, updateUser, DEFAULT_GLOBAL_SOURCES } from 'lib/db';
import { evaluateEditorialDecision } from 'lib/editorial';
import { sendRichPostSafe, preparePostForPublishing } from 'lib/rich_post';

export default async function (input, ctx) {
  console.log('cron: started with input', JSON.stringify(input));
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

    // Run candidate users sequentially to preserve serverless bandwidth & avoid gateway timeouts
    for (const u of candidateUsers) {
      console.log('cron: checking user', u.tgId, 'channel:', u.channelId, 'autoPublish:', u.autoPublish, 'scheduleWindows:', u.scheduleWindows);

      // Schedule window calculation (Asia/Tehran) with 20-min tolerance & quiet hours guard
      const hasCustomSchedule = Boolean(parseScheduleWindows(u.scheduleWindows));
      const insideWindow = isInsideScheduleWindow(u.scheduleWindows, new Date(), 20);
      const isQuiet = !hasCustomSchedule && isQuietNightHours(new Date());
      const draftOnly = !insideWindow || isQuiet;

      try {
        // 1. If autoPublish is active and we are inside daytime/schedule window, flush at most 1 pending overnight draft first
        let flushedDrafts = 0;
        if (u.autoPublish && u.channelId && !draftOnly) {
          const pendingDrafts = await getDraftPosts(u.tgId, 5);
          const todayStats = await getTodayPublishedStats(u.tgId);
          for (const draft of pendingDrafts.slice(0, 1)) {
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
        console.log(`cron: calling runScanForUser for ${u.tgId} (insideWindow=${insideWindow}, isQuiet=${isQuiet}, draftOnly=${draftOnly}, flushedDrafts=${flushedDrafts})`);
        await runScanForUser(u.tgId, null, { draftOnly, skipDraftFlush: true, maxSources: 6, maxItems: 3 });
        console.log('cron: finished runScanForUser for', u.tgId);
        results.push({
          tgId: u.tgId,
          channel: u.channelId,
          auto: Boolean(u.autoPublish),
          insideWindow,
          isQuiet,
          draftOnly,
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
