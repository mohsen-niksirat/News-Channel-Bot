// NewsStudio 2026 — Daily Digest / Newspaper Engine
// Selects top 8 posts from last 24h by importance DESC, then recency
// Formats via buildBulletinPost and publishes according to scheduleWindows

import { db, api } from 'sdk';
import { eq, and, or, gte } from 'sdk/db';
import { posts } from 'schema';
import { getUser, markPostPublished } from 'lib/db';
import { buildBulletinPost, sendRichPostSafe, escHtml } from 'lib/rich_post';
import { canonicalizeUrl, computeTextSimilarity } from 'lib/dedup';
import { getTehranTime, getTehranOvernightWindowSec, isInsideScheduleWindow, parseScheduleWindows } from 'lib/schedule';
import { mainMenuKeyboard } from 'lib/keyboards';

/**
 * Returns YYYY-MM-DD formatted date string in Asia/Tehran timezone.
 * @param {Date} [date]
 * @returns {string}
 */
export function getTehranDateString(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date); // YYYY-MM-DD
}

/**
 * Checks whether today's daily morning digest has already been published to the channel.
 * @param {number} userId
 * @param {Date} [date]
 * @returns {Promise<boolean>}
 */
export async function hasDailyDigestPublishedToday(userId, date = new Date()) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const dateStr = getTehranDateString(date);
  const digestHash = `digest_${targetId}_${dateStr}`;

  const existing = await db
    .select()
    .from(posts)
    .where(and(
      or(eq(posts.userId, userId), eq(posts.userId, targetId)),
      eq(posts.originalHash, digestHash),
      eq(posts.status, 'published')
    ))
    .get();

  return Boolean(existing);
}

/**
 * Selects the top N posts for the morning digest («اخبار صبحگاهی»):
 * - Prioritizes posts created between 01:00 and 07:00 Asia/Tehran today (both draft and published, excluding rejected).
 * - If fewer than 2 items exist in the 01:00–07:00 overnight window, gracefully falls back to top posts from the last 12 hours
 *   so the 07:00 morning digest is never empty.
 * - Ordered by importance DESC, then createdAt DESC (recency).
 *
 * @param {number} userId
 * @param {number} [limit=8]
 * @param {number|null} [sinceTimestamp]
 * @param {Date} [nowDate]
 * @returns {Promise<Array>}
 */
export async function getTopDigestPostsForUser(userId, limit = 8, sinceTimestamp = null, nowDate = new Date()) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const nowSec = Math.floor(nowDate.getTime() / 1000);
  const overnightWin = getTehranOvernightWindowSec(nowDate);
  const fallbackSince = nowSec - 12 * 3600;
  const querySince = sinceTimestamp !== null ? sinceTimestamp : Math.min(overnightWin.startSec, fallbackSince);

  const allPosts = await db
    .select()
    .from(posts)
    .where(and(
      or(eq(posts.userId, userId), eq(posts.userId, targetId)),
      gte(posts.createdAt, querySince)
    ))
    .limit(100)
    .all();

  const sortByImportanceThenRecency = (a, b) => {
    const impA = a.importance !== null && a.importance !== undefined ? Number(a.importance) : 0;
    const impB = b.importance !== null && b.importance !== undefined ? Number(b.importance) : 0;
    if (impB !== impA) {
      return impB - impA;
    }
    return (b.createdAt || 0) - (a.createdAt || 0);
  };

  const validPosts = allPosts.filter(
    (p) =>
      (p.createdAt || 0) >= querySince &&
      p.status !== 'rejected' &&
      p.sourceName !== 'newspaper' &&
      !(p.originalHash || '').startsWith('digest_')
  );

  const dedupeDigestItems = (list) => {
    const out = [];
    const seenUrls = new Set();
    for (const p of list) {
      const cUrl = canonicalizeUrl(p.sourceUrl || '');
      if (cUrl && !cUrl.includes('t.me/') && seenUrls.has(cUrl)) continue;
      const isDupTitle = out.some((prev) => {
        const a = (p.aiTitle || p.originalTitle || '').trim();
        const b = (prev.aiTitle || prev.originalTitle || '').trim();
        if (a.length < 18 || b.length < 18) return a && b && a.toLowerCase() === b.toLowerCase();
        return computeTextSimilarity(a, b) >= 0.55;
      });
      if (isDupTitle) continue;
      if (cUrl && !cUrl.includes('t.me/')) seenUrls.add(cUrl);
      out.push(p);
      if (out.length >= limit) break;
    }
    return out;
  };

  // If explicit sinceTimestamp was passed, return top posts since that timestamp directly
  if (sinceTimestamp !== null) {
    return dedupeDigestItems(validPosts.sort(sortByImportanceThenRecency));
  }

  // Prioritize today's overnight window (01:00 <= createdAt < 07:00 Asia/Tehran)
  const overnightPosts = validPosts.filter(
    (p) => (p.createdAt || 0) >= overnightWin.startSec && (p.createdAt || 0) < overnightWin.endSec
  );

  if (overnightPosts.length >= 2) {
    const dedupedOvernight = dedupeDigestItems(overnightPosts.sort(sortByImportanceThenRecency));
    if (dedupedOvernight.length >= 2) return dedupedOvernight;
  }

  // Graceful fallback when fewer than 2 overnight items exist: include any overnight items + top posts from last 12 hours
  const last12hPosts = validPosts.filter((p) => (p.createdAt || 0) >= fallbackSince);
  const seenIds = new Set();
  const merged = [];
  for (const p of [...overnightPosts, ...last12hPosts]) {
    if (p.id && seenIds.has(p.id)) continue;
    if (p.id) seenIds.add(p.id);
    merged.push(p);
  }

  return dedupeDigestItems(merged.sort(sortByImportanceThenRecency));
}

/**
 * Builds the daily morning digest post text («🗞️ اخبار صبحگاهی»).
 * If empty, returns an object with empty: true and friendly Persian text.
 *
 * @param {object} params
 * @param {object} params.user
 * @param {Array} params.posts
 * @param {Date} [params.date]
 * @returns {{ html: string, empty: boolean, count: number }}
 */
export function buildDailyDigestBulletin({ user, posts = [], date = new Date(), showSourceLink }) {
  if (!posts || posts.length === 0) {
    return {
      html: '🗞️ <b>اخبار صبحگاهی:</b>\n\nامروز در بازه شبانه خبر مهمی برای انتشار در بسته اخبار صبحگاهی ثبت نشده است.',
      empty: true,
      count: 0,
    };
  }

  const bulletinTitle = '🗞️ اخبار صبحگاهی';
  const footerText = user?.footerText || (user?.channelId ? `📢 کانال خبر : ${user.channelId}\n📢 کانال مرجع: @MyLeitner` : '📢 کانال خبر : @theNews_Persian\n📢 کانال مرجع: @MyLeitner');
  const includeSource = showSourceLink !== undefined
    ? (showSourceLink !== false && showSourceLink !== 0)
    : (user?.showSourceLink !== false && user?.showSourceLink !== 0);

  const html = buildBulletinPost({
    bulletinTitle,
    items: posts,
    footerText,
    showSourceLink: includeSource,
  });

  return {
    html,
    empty: false,
    count: posts.length,
  };
}

/**
 * Checks whether the daily morning digest should publish for this user:
 * - If user has scheduleWindows: publishes at the FIRST window of the day (±20 min tolerance).
 * - If user does not have scheduleWindows: publishes from 07:00 to 22:00 Asia/Tehran (420 to 1320 min),
 *   starting right at 07:00. Once-per-day is strictly enforced by hasDailyDigestPublishedToday.
 *
 * @param {object} user
 * @param {Date} [now]
 * @returns {boolean}
 */
export function shouldPublishDailyDigestNow(user, now = new Date()) {
  const { totalMinutes } = getTehranTime(now);

  const windows = parseScheduleWindows(user?.scheduleWindows);
  if (windows && windows.length > 0) {
    // If user has specific schedule windows, publish at the first window of the day
    const firstWindow = windows[0];
    return isInsideScheduleWindow([firstWindow], now, 20);
  }

  // Morning digest window: 07:00 to 22:00 Tehran time (420 to 1320 totalMinutes)
  return totalMinutes >= 420 && totalMinutes <= 1320;
}

/**
 * Orchestrates creating and optionally sending the daily digest.
 * Used by /newspaper command, act:digest callback, and endpoints/digest_cron.
 * 
 * @param {number} userId
 * @param {number|null} [chatId]
 * @param {boolean} [publishToChannel=false]
 * @returns {Promise<{ ok: boolean, html: string, count: number, empty: boolean, published: boolean }>}
 */
export async function sendDailyDigestForUser(userId, chatId = null, publishToChannel = false) {
  const user = await getUser(userId);
  if (!user) {
    return { ok: false, error: 'User not found' };
  }

  const postsList = await getTopDigestPostsForUser(userId, 8);
  const digest = buildDailyDigestBulletin({
    user,
    posts: postsList,
    showSourceLink: user?.showSourceLink !== false && user?.showSourceLink !== 0,
  });

  let published = false;

  // Publish to channel if requested and allowed
  if (publishToChannel && !digest.empty && user.channelId) {
    const alreadyPublished = await hasDailyDigestPublishedToday(userId);
    if (alreadyPublished) {
      console.log(`sendDailyDigestForUser: daily digest already published today for user ${userId}. Skipping channel publication.`);
      published = false;
    } else {
      const sent = await sendRichPostSafe({
        chatId: user.channelId,
        postHtml: digest.html,
        buttons: null,
        disableWebPagePreview: true,
      });
      if (sent && sent.message_id) {
        published = true;
        // Mark any included overnight draft posts as published so they are not re-published individually later today
        for (const p of postsList) {
          if (p.id && p.status === 'draft') {
            try {
              await markPostPublished(p.id, sent.message_id);
            } catch (markErr) {
              console.warn(`Failed to mark digest draft #${p.id} as published:`, markErr.message);
            }
          }
        }
        // Record published digest in posts table to prevent duplicate publications today
        try {
          const dateStr = getTehranDateString();
          await db.insert(posts).values({
            userId: user.id || userId,
            sourceName: 'newspaper',
            sourceUrl: user.channelId,
            originalTitle: `اخبار صبحگاهی (${new Date().toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran' })})`,
            originalHash: `digest_${user.id || userId}_${dateStr}`,
            aiTitle: 'اخبار صبحگاهی',
            aiSummary: `خلاصه ${digest.count} خبر مهم بامداد`,
            formattedHtml: digest.html,
            status: 'published',
            publishedMessageId: sent.message_id,
            publishedAt: Math.floor(Date.now() / 1000),
          }).run();
        } catch (dbErr) {
          console.warn('Failed to record digest in posts table:', dbErr.message);
        }
      }
    }
  }

  // If chatId is provided (e.g. on-demand PV call), send response to chat
  if (chatId) {
    if (digest.empty) {
      await api.sendMessage({
        chat_id: chatId,
        text: digest.html,
        parse_mode: 'HTML',
        reply_markup: mainMenuKeyboard(user),
      });
    } else {
      const pubNote = published
        ? `\n\n🚀 <b>این روزنامه به طور خودکار در کانال <code>${escHtml(user.channelId)}</code> منتشر شد.</b>`
        : '';
      await api.sendMessage({
        chat_id: chatId,
        text: `${digest.html}${pubNote}`,
        parse_mode: 'HTML',
        reply_markup: mainMenuKeyboard(user),
        disable_web_page_preview: true,
      });
    }
  }

  return {
    ok: true,
    html: digest.html,
    count: digest.count,
    empty: digest.empty,
    published,
  };
}
