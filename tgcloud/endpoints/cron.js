import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from 'schema';
import { runScanForUser } from 'lib/scanner';
import { isInsideScheduleWindow, isQuietNightHours, parseScheduleWindows, getTehranTime, getTehranOvernightWindowSec } from 'lib/schedule';
import { shouldPublishDailyDigestNow, sendDailyDigestForUser, hasDailyDigestPublishedToday } from 'lib/digest';
import { runNightlyKeyHealthCheck } from 'lib/health_check';
import { getDraftPosts, markPostPublished, getTodayPublishedStats, getUserSources, addSource, updateUser, DEFAULT_GLOBAL_SOURCES } from 'lib/db';
import { evaluateEditorialDecision } from 'lib/editorial';
import { buildMiniAppUrl } from 'lib/keyboards';
import { sendRichPostSafe, preparePostForPublishing } from 'lib/rich_post';

export default async function (input, ctx) {
  console.log('cron: started with input', JSON.stringify(input));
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
        const scanTimeBudgetMs = input?.timeBudgetMs !== undefined ? parseInt(input.timeBudgetMs, 10) : 2600;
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
