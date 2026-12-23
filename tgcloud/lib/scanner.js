/**
 * Scanner Service:
 * Orchestrates fetching news from active sources,
 * rewriting them with AI Router (Gemini / Groq), deduplicating with hashes,
 * and queuing for review or auto-publishing to Telegram channel.
 *
 * Smart Aggregation:
 * - If 1-2 news items: Publishes as individual detailed rich posts.
 * - If 3+ news items: Aggregates them into a single high-impact "Hourly News Bulletin" (بولتن تجمیعی خبری)
 *   with headline, concise summary, and source link for each story to prevent channel spam!
 */

import { api } from 'sdk';
import {
  getUser,
  getUserSources,
  updateSourceLastScanned,
  getAiKeys,
  isPostAlreadyHarvested,
  saveDraftPost,
  getDraftPosts,
  markPostPublished,
  markPostRejected,
  getRecentPosts,
  getTodayPublishedStats,
  saveRejectedPostHash,
} from 'lib/db';
import { evaluateEditorialDecision } from 'lib/editorial';
import { isLikelyAdOrSpam, isDuplicateOfRecentPosts } from 'lib/dedup';
import { harvestTelegramChannel, harvestRssFeed, extractArticleMedia } from 'lib/harvester';
import { generateNewsRewrite } from 'lib/ai_router';
import { buildEditorialPost, buildBulletinPost, buildPostButtons, sendRichPostSafe, preparePostForPublishing, escHtml } from 'lib/rich_post';
import { mainMenuKeyboard, reviewPostKeyboard } from 'lib/keyboards';
import { getToneSystemPrompt, parseAiNewsJson } from 'lib/tones';
import { parseSourceCategories } from 'lib/categories';

function withTimeout(promise, ms, fallbackValue = null) {
  if (typeof setTimeout !== 'function' || !ms || ms <= 0) {
    return promise;
  }
  let timerId;
  const timeoutPromise = new Promise((resolve) => {
    timerId = setTimeout(() => resolve(fallbackValue), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId !== undefined && typeof clearTimeout === 'function') {
      clearTimeout(timerId);
    }
  });
}

export async function runScanForUser(userId, chatId = null, options = {}) {
  const scanStartMs = Date.now();
  const user = await getUser(userId);
  if (!user) return;

  const draftOnly = Boolean(options?.draftOnly);
  const skipDraftFlush = Boolean(options?.skipDraftFlush);
  const notifyChat = chatId || userId;
  const maxSourcesLimit = options?.maxSources !== undefined ? options.maxSources : 8;
  const maxItemsLimit = options?.maxItems !== undefined ? options.maxItems : 5;
  const timeBudgetMs = options?.timeBudgetMs || (chatId ? 25000 : 20000);
  const hasTimeBudget = (reserveMs = 0) => (Date.now() - scanStartMs) < (timeBudgetMs - reserveMs);

  let loadingMsgId = null;

  // Check if user has added at least one AI key
  const userKeys = await getAiKeys(userId);
  if (!userKeys || userKeys.length === 0) {
    if (chatId) {
      await api.sendMessage({
        chat_id: notifyChat,
        text: '⚠️ <b>کلید هوش مصنوعی یافت نشد!</b>\n\nبرای پایش و بازنویسی اخبار، لطفاً ابتدا از منوی <b>🔑 مدیریت کلیدهای AI</b> حداقل یک کلید (جمینای، گروک، دیپ‌سیک و...) اضافه کنید.',
        parse_mode: 'HTML',
        reply_markup: mainMenuKeyboard(user),
      });
    }
    return;
  }

  if (chatId) {
    const sent = await api.sendMessage({
      chat_id: notifyChat,
      text: '⏳ <b>در حال پایش منابع خبری با هوش مصنوعی...</b>\nلطفاً چند ثانیه شکیبا باشید.',
      parse_mode: 'HTML',
    }).catch(() => null);
    if (sent?.message_id) {
      loadingMsgId = sent.message_id;
    }
  }

  const updateNotifyStatus = async (text, keyboard = null) => {
    if (!chatId) return;
    if (loadingMsgId) {
      try {
        await api.editMessageText({
          chat_id: notifyChat,
          message_id: loadingMsgId,
          text,
          parse_mode: 'HTML',
          reply_markup: keyboard || undefined,
        });
        return;
      } catch {}
    }
    await api.sendMessage({
      chat_id: notifyChat,
      text,
      parse_mode: 'HTML',
      reply_markup: keyboard || undefined,
    }).catch(() => {});
  };

  const sourcesList = await getUserSources(userId);
  const activeSources = sourcesList.filter((s) => s.enabled);

  // Sort by least-recently scanned first (Round-Robin across cron runs) so no source is ever starved!
  const sortByStaleness = (a, b) => (a.lastScannedAt || 0) - (b.lastScannedAt || 0) || (a.id - b.id);
  const tgSources = activeSources.filter((s) => s.type === 'telegram').sort(sortByStaleness);
  const rssSources = activeSources.filter((s) => s.type === 'rss').sort(sortByStaleness);

  // Balanced Interleaving: Alternate between Telegram channels and RSS sources
  const balancedSources = [];
  const maxLen = Math.max(tgSources.length, rssSources.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < tgSources.length) balancedSources.push(tgSources[i]);
    if (i < rssSources.length) balancedSources.push(rssSources[i]);
  }

  // Fetch sources in parallel (bounded concurrency) to stay well under cloud execution timeout
  const sourcesToScan = balancedSources.slice(0, maxSourcesLimit);
  const nowSec = Math.floor(Date.now() / 1000);
  const harvestPromises = sourcesToScan.map(async (src) => {
    try {
      await updateSourceLastScanned(src.id, nowSec);
      const harvestCall = src.type === 'rss'
        ? harvestRssFeed(src.urlOrHandle, src.name, 3)
        : harvestTelegramChannel(src.urlOrHandle, 3);
      const harvested = await withTimeout(harvestCall, 5000, []);
      return { src, items: Array.isArray(harvested) ? harvested : [] };
    } catch (err) {
      console.warn(`Source harvest failed for ${src.name}:`, err.message);
      return { src, items: [] };
    }
  });

  const harvestResults = await Promise.all(harvestPromises);
  const recentPosts = (await getRecentPosts(userId, 48, 100)) || [];
  const candidateItems = [];

  for (const { src, items } of harvestResults) {
    if (candidateItems.length >= maxItemsLimit) break;
    for (const item of items) {
      if (candidateItems.length >= maxItemsLimit) break;
      const exists = await isPostAlreadyHarvested(userId, item.hash);
      if (exists || candidateItems.some((c) => c.hash === item.hash)) {
        continue;
      }

      if (isLikelyAdOrSpam(item.title, item.content)) {
        await saveRejectedPostHash({
          userId,
          sourceName: item.sourceName || src.name,
          sourceUrl: item.url,
          originalTitle: item.title,
          originalHash: item.hash,
          category: src.category || 'other',
        }).catch(() => {});
        continue;
      }

      if (isDuplicateOfRecentPosts(item, [...recentPosts, ...candidateItems])) {
        await saveRejectedPostHash({
          userId,
          sourceName: item.sourceName || src.name,
          sourceUrl: item.url,
          originalTitle: item.title,
          originalHash: item.hash,
          category: src.category || 'other',
        }).catch(() => {});
        continue;
      }

      candidateItems.push({
        ...item,
        originalTitle: item.title,
        category: src.category,
        sourceCategories: src.categories,
      });
    }
  }

  // For RSS articles with fewer than 2 images or no video, extract article media (multi-photo + og:video) in parallel
  // Only run in manual scans (chatId) and when harvest took <= 7s so slow article fetches never block cron's 30s gateway
  if (chatId && Date.now() - scanStartMs <= 7000) {
    const mediaPromises = candidateItems
      .filter((item) => (!item.imageUrls || item.imageUrls.length < 2) && !item.videoUrl && item.url && !item.url.includes('t.me'))
      .map(async (item) => {
        try {
          const media = await withTimeout(extractArticleMedia(item.url), 4000, null);
          if (!media) return;
          if (media.videoUrl && !item.videoUrl) {
            item.videoUrl = media.videoUrl;
          }
          if (media.imageUrls && media.imageUrls.length > 0) {
            const merged = [...(item.imageUrls || (item.imageUrl ? [item.imageUrl] : []))];
            for (const img of media.imageUrls) {
              if (!merged.includes(img) && merged.length < 6) merged.push(img);
            }
            item.imageUrls = merged;
            if (!item.imageUrl) item.imageUrl = merged[0] || null;
          } else if (media.imageUrl && !item.imageUrl) {
            item.imageUrl = media.imageUrl;
            item.imageUrls = [media.imageUrl];
          }
        } catch {}
      });
    if (mediaPromises.length > 0) {
      await Promise.allSettled(mediaPromises);
    }
  } else {
    console.log(`[Scanner] Skipping extractArticleMedia (elapsed=${Date.now() - scanStartMs}ms > 9000ms)`);
  }

  // Helper: Flush queued overnight drafts when auto-publish is active during daytime
  const flushQueuedDraftsIfAny = async (maxFlush = 1) => {
    if (skipDraftFlush) return 0;
    const canAutoPublish = user.autoPublish && user.channelId && !draftOnly;
    if (!canAutoPublish) return 0;
    const queuedDrafts = await getDraftPosts(userId, 10);
    if (!queuedDrafts || queuedDrafts.length === 0) return 0;
    const todayStats = await getTodayPublishedStats(userId);
    let flushed = 0;
    for (const draft of queuedDrafts.slice(0, maxFlush)) {
      try {
        const decision = evaluateEditorialDecision({
          item: draft,
          importance: draft.importance,
          viralScore: null,
          todayStats,
          user,
          nowSec: Math.floor(Date.now() / 1000),
        });
        if (!decision.shouldPublish) {
          console.log(`[Scanner] Skipping queued draft #${draft.id} (${decision.reason}, score=${decision.compositeScore}/${decision.requiredScore})`);
          continue;
        }
        const postHtml = draft.formattedHtml || preparePostForPublishing({ post: draft, user });
        const sent = await sendRichPostSafe({
          chatId: user.channelId,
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
          todayStats.totalToday += 1;
          todayStats.lastPublishedAt = Math.floor(Date.now() / 1000);
          const srcKey = (draft.sourceName || '').trim().toLowerCase();
          if (srcKey) todayStats.bySource[srcKey] = (todayStats.bySource[srcKey] || 0) + 1;
          flushed++;
        }
      } catch (flushErr) {
        console.warn(`Failed to flush queued draft #${draft.id}:`, flushErr.message);
      }
    }
    return flushed;
  };

  if (candidateItems.length === 0) {
    const flushedCount = await flushQueuedDraftsIfAny(1);
    if (flushedCount > 0 && chatId) {
      await updateNotifyStatus(
        `🚀 <b>پایش تکمیل شد!</b> تعداد <b>${flushedCount}</b> خبر ذخیره‌شده در صف به طور خودکار در کانال <code>${escHtml(user.channelId)}</code> منتشر شد.`,
        mainMenuKeyboard(user)
      );
      return;
    }
    await updateNotifyStatus(
      '✨ <b>پایش تکمیل شد.</b> خبر جدیدی نسبت به آخرین اسکن یافت نشد.',
      mainMenuKeyboard(user)
    );
    return;
  }

  const publishMode = user.publishMode || 'smart';
  const shouldAggregate = publishMode === 'bulletin' || (publishMode === 'smart' && candidateItems.length >= 3);

  // ---------------- CASE A: Individual Rich Posts ----------------
  if (!shouldAggregate) {
    let publishedCount = 0;
    let batchPublishedCount = 0;
    const batchAcceptedPosts = [];
    const toneAppendix = getToneSystemPrompt(user);
    const baseSystemPrompt = 'تو یک روزنامه‌نگار و نویسنده خلاق اخبار هستی. متن را روان، شیوا، فارسی و جذاب بنویس.' + toneAppendix;
    const todayStats = await getTodayPublishedStats(userId);
    const preRunLastPublishedAt = todayStats.lastPublishedAt || 0;

    // Parallelize AI rewrites across candidate items to cut 2-3 sequential calls from ~15s down to ~4-6s
    const rewriteResults = hasTimeBudget()
      ? await Promise.allSettled(
          candidateItems.map(async (item) => {
            const externalLinksBlock = Array.isArray(item.externalLinks) && item.externalLinks.length > 0
              ? `\nلینک‌های موجود در متن خبر: ${item.externalLinks.join(', ')}`
              : '';
            const prompt = `شما سردبیر حرفه‌ای کانال تخصصی فناوری و هوش مصنوعی تلگرام (@theNews_Persian) هستید. خبر زیر را به یک پست باکیفیت، اصیل و بهینه‌شده برای بخش Explore (For You) تلگرام تبدیل کن:
منبع: ${item.sourceName}
عنوان: ${item.title}
متن: ${item.content}${externalLinksBlock}

اصول کلیدی کیفیت و Explore تلگرام:
- تیتر خط اول باید گیرا و مبتنی بر عدد، بنچمارک، نام محصول یا تغییر واقعی باشد (بدون کلیک‌بیت زرد یا اغراق توخالی).
- متن باید فارسی شفاف، روان و بدون اصطلاحات عامیانه مبهم باشد (مناسب ترجمه خودکار تلگرام) و نام مدل‌ها و شرکت‌های فناوری به شکل استاندارد حفظ شود.
- صرفاً ترجمه خشک نباشد؛ ارزش آموزشی، نکات قابل فوروارد و پیامد عملی خبر (whyItMatters) را برجسته کن.
- برای خبرهای تحلیلی یا مهم، یک سوال کوتاه و مشخص در discussionPrompt بگذار تا مخاطب به واکنش یا کامنت ترغیب شود (هرگز عبارات کلیشه‌ای مثل «لایک و فوروارد کنید» ننویس؛ برای خبرهای کوتاه معمولی می‌تواند رشته خالی "" باشد).
- دقیقاً ۳ تا ۴ هشتگ هدفمند و مرتبط با حوزه AI/Tech انتخاب کن (ترکیب ۱ تا ۲ هشتگ کلان مثل #هوش_مصنوعی یا #AI + ۲ هشتگ اختصاصی مثل #OpenAI، #LLM، #Claude).
- لینک پروژه/ابزار (resourceUrl و resourceLabel): فقط و فقط اگر در «لینک‌های موجود در متن خبر» لینک مستقیم و رسمی ابزار، مخزن گیت‌هاب، مدل Hugging Face، مقاله arXiv یا وب‌سایت معرفی‌شده وجود دارد، همان URL دقیق را در resourceUrl قرار بده و یک برچسب فارسی کوتاه (مثل «مشاهده در گیت‌هاب»، «صفحه مدل در Hugging Face»، «ورود به وب‌سایت رسمی» یا «مطالعه مقاله») در resourceLabel بنویس. هرگز لینک اختراع نکن و هرگز لینک کانال تلگرام (t.me) قرار نده! اگر resourceUrl خالی است، هرگز عباراتی مثل «از لینک زیر استفاده کنید» یا «لینک در ادامه» ننویس.
- اگر پست منبع صرفاً یک تیزر مبهم درباره معرفی یک ابزار/فایل/مخزن است بدون هیچ لینک واقعی و بدون جزئیات فنی مستقل، مقدار isOffTopic را true قرار بده.

پاسخ را الزاماً در قالب این شیء JSON معتبر بازگردان:
{
  "title": "تیتر کوتاه، دقیق و گیرا با قلاب خبری واقعی (حداکثر ۱۰ تا ۱۲ کلمه)",
  "summary": "گزارش موجز، اصیل و روان در ۲ تا ۳ جمله منسجم (اصل رویداد و پیامد آن، حدود ۲۲۰ تا ۲۸۰ کاراکتر)",
  "details": ["نکته کلیدی، عدد یا آمار قابل فوروارد ۱", "نکته کلیدی یا مقایسه مهم ۲"],
  "whyItMatters": "یک جمله کوتاه و آموزشی درباره اینکه چرا این خبر مهم است یا چه کاربرد عملی دارد",
  "discussionPrompt": "یک سوال کوتاه و مشخص برای تعامل مخاطبان (یا رشته خالی اگر لازم نیست)",
  "tags": ["#هوش_مصنوعی", "#AI", "#OpenAI"],
  "resourceUrl": "",
  "resourceLabel": "",
  "importance": 4,
  "viralScore": 8,
  "category": "tech",
  "isAd": false,
  "isOffTopic": false
}
(importance یک عدد صحیح بین ۱ تا ۵ است؛ عدد ۵ فقط و فقط برای خبرهای فوری و بزرگ فناوری/هوش مصنوعی مانند معرفی مدل‌های مرزی جدید AI، خرید/ادغام‌های کلان، یا آسیب‌پذیری‌های بحرانی Zero-Day است و اخبار عادی باید ۳ یا ۴ باشند. viralScore یک عدد صحیح بین ۱ تا ۱۰ است که میزان جذابیت، تازگی و پتانسیل فوروارد شدن را نشان می‌دهد. category یکی از مقادیر tech, economy, sport, world, social, culture, science, other است. اگر متن تبلیغ، اسپم، معرفی فیلترشکن، فروشگاه، فروش اشتراک/اکانت یا کد تخفیف است isAd را true قرار بده. اگر متن بی‌ربط به اخبار فناوری مانند دانستنی‌های علمی تکراری/کتاب‌درسی، سیاست آمریکا/کنترل اسلحه/لایحه کنگره، قیمت طلا، مطالب زرد یا تیزر مبهم بدون لینک و جزئیات فنی است isOffTopic را true قرار بده. مهم: خلاصه و نکات باید فشرده و گیرا باشند تا بدون بریدگی در کپشن تصویری ۱۰۲۴ کاراکتری تلگرام قرار گیرند)`;

            const reserveMs = timeBudgetMs <= 5000 ? 300 : 2000;
            const remainingMs = Math.min(10000, Math.max(1000, timeBudgetMs - (Date.now() - scanStartMs) - reserveMs));
            const aiRes = await withTimeout(
              generateNewsRewrite({
                systemPrompt: baseSystemPrompt,
                userPrompt: prompt,
                preferredProvider: user.preferredAiProvider || 'gemini',
                preferredModel: user.preferredModel || 'gemini-3.1-flash-lite',
                userId: userId,
                routingPolicy: user.routingPolicy || 'fallback',
                maxTokens: chatId ? 1200 : 750,
                deadlineMs: scanStartMs + timeBudgetMs - reserveMs,
              }),
              remainingMs,
              null
            );
            if (!aiRes) {
              throw new Error(`AI rewrite timed out after ${remainingMs}ms`);
            }

            let parsed = parseAiNewsJson(aiRes.text);

            // One-time retry on format drift if parse failed and time budget allows
            if (!parsed.success && hasTimeBudget(3000)) {
              try {
                const retryRes = await generateNewsRewrite({
                  systemPrompt: baseSystemPrompt,
                  userPrompt: prompt + '\n\nمهم: فقط یک شیء JSON معتبر بده، بدون هیچ متن اضافه. در صورت عدم توانایی، دقیقاً از فرمت [TITLE]: ... و [SUMMARY]: ... استفاده کن.',
                  preferredProvider: user.preferredAiProvider || 'gemini',
                  preferredModel: user.preferredModel || 'gemini-3.1-flash-lite',
                  userId: userId,
                  routingPolicy: user.routingPolicy || 'fallback',
                  maxTokens: chatId ? 1200 : 750,
                });
                parsed = parseAiNewsJson(retryRes.text);
              } catch {}
            }

            return { item, parsed };
          })
        )
      : [];

    for (const settled of rewriteResults) {
      if (!hasTimeBudget()) {
        console.log(`[Scanner] Stopping Case A post-rewrite loop (elapsed=${Date.now() - scanStartMs}ms >= ${timeBudgetMs}ms)`);
        break;
      }
      if (settled.status !== 'fulfilled') {
        console.error('AI generation failed in Case A:', settled.reason?.message || settled.reason);
        continue;
      }
      const { item, parsed } = settled.value;
      try {
        const aiTitle = parsed.title || item.title;
        const aiSummary = parsed.summary || item.title;
        const importance = parsed.importance;
        const itemCategory = parsed.category || item.category || 'tech';

        // Reject ads / off-topic items and persist hash so they are never re-sent to AI
        if (parsed.isAd || parsed.isOffTopic) {
          console.log(`[Scanner] Item "${item.title}" flagged as ad/off-topic. Persisting rejected hash.`);
          await saveRejectedPostHash({
            userId,
            sourceName: item.sourceName,
            sourceUrl: item.url,
            originalTitle: item.title,
            originalHash: item.hash,
            category: itemCategory,
          }).catch(() => {});
          continue;
        }

        // Check if category is enabled for this source
        const allowedCategories = parseSourceCategories(item.sourceCategories);
        if (!allowedCategories.includes(itemCategory)) {
          console.log(`[Scanner] Item "${item.title}" categorized as "${itemCategory}", disabled for source "${item.sourceName}". Skipping.`);
          await saveRejectedPostHash({
            userId,
            sourceName: item.sourceName,
            sourceUrl: item.url,
            originalTitle: item.title,
            originalHash: item.hash,
            category: itemCategory,
          }).catch(() => {});
          continue;
        }

        // Post-rewrite deduplication: catch same-event duplicates whose raw titles differed
        if (isDuplicateOfRecentPosts({ title: aiTitle, content: aiSummary, url: item.url }, [...recentPosts, ...batchAcceptedPosts])) {
          console.log(`[Scanner] Post-rewrite duplicate detected for "${aiTitle}". Persisting rejected hash.`);
          await saveRejectedPostHash({
            userId,
            sourceName: item.sourceName,
            sourceUrl: item.url,
            originalTitle: item.title,
            originalHash: item.hash,
            category: itemCategory,
          }).catch(() => {});
          continue;
        }

        // Only accept resourceUrl if it matches one of the harvested externalLinks (never allow AI-hallucinated URLs)
        const allowedLinks = Array.isArray(item.externalLinks) ? item.externalLinks : [];
        const verifiedResourceUrl = (
          parsed.resourceUrl &&
          allowedLinks.some((u) => u.replace(/\/+$/, '').toLowerCase() === parsed.resourceUrl.replace(/\/+$/, '').toLowerCase())
        ) ? parsed.resourceUrl : '';
        const verifiedResourceLabel = verifiedResourceUrl ? (parsed.resourceLabel || '') : '';

        const formattedHtml = preparePostForPublishing({
          post: {
            aiTitle,
            aiSummary,
            sourceName: item.sourceName,
            sourceUrl: item.url,
            resourceUrl: verifiedResourceUrl,
            resourceLabel: verifiedResourceLabel,
            imageUrl: item.imageUrl,
            mediaUrls: item.imageUrls,
            videoUrl: item.videoUrl,
            details: parsed.details,
            importance,
            whyItMatters: parsed.whyItMatters,
            discussionPrompt: parsed.discussionPrompt,
            tags: parsed.tags,
          },
          user,
          details: parsed.details,
        });

        const saved = await saveDraftPost({
          userId: userId,
          sourceName: item.sourceName,
          sourceUrl: item.url,
          originalTitle: item.title,
          originalHash: item.hash,
          aiTitle,
          aiSummary,
          formattedHtml,
          imageUrl: item.imageUrl,
          imageUrls: item.imageUrls,
          videoUrl: item.videoUrl,
          category: itemCategory,
          importance,
        });

        batchAcceptedPosts.push({ url: item.url, originalTitle: item.title, aiTitle });
        publishedCount++;

        // Auto-Publish (only if enabled, channel is set, and NOT in draftOnly mode)
        const canAutoPublish = user.autoPublish && user.channelId && !draftOnly;
        if (canAutoPublish) {
          const decision = evaluateEditorialDecision({
            item,
            importance,
            viralScore: parsed.viralScore,
            todayStats,
            user,
            nowSec: Math.floor(Date.now() / 1000),
            batchPublishedCount,
            preRunLastPublishedAt,
          });
          if (!decision.shouldPublish) {
            console.log(`[Scanner] Editorial gate blocked "${aiTitle}" (${decision.reason}, score=${decision.compositeScore}/${decision.requiredScore})`);
            if (decision.compositeScore < 5.5) {
              await markPostRejected(saved.id);
            }
          } else {
            const sent = await sendRichPostSafe({
              chatId: user.channelId,
              postHtml: formattedHtml,
              imageUrl: item.imageUrl,
              imageUrls: item.imageUrls,
              videoUrl: item.videoUrl,
              buttons: null,
              disableWebPagePreview: true,
              disableNotification: (importance || 3) < 5,
            });
            if (sent && sent.message_id) {
              await markPostPublished(saved.id, sent.message_id);
              todayStats.totalToday += 1;
              todayStats.lastPublishedAt = Math.floor(Date.now() / 1000);
              batchPublishedCount += 1;
              const srcKey = (item.sourceName || '').trim().toLowerCase();
              if (srcKey) todayStats.bySource[srcKey] = (todayStats.bySource[srcKey] || 0) + 1;
            }
          }
        }
      } catch (aiErr) {
        console.error(`AI generation failed for item ${item.title}:`, aiErr.message);
      }
    }

    if (chatId) {
      const canAutoPublish = user.autoPublish && user.channelId && !draftOnly;
      if (canAutoPublish) {
        await updateNotifyStatus(
          `🚀 <b>پایش ساعتی تکمیل شد!</b> تعداد <b>${publishedCount}</b> خبر به طور مستقیم در کانال <code>${escHtml(user.channelId)}</code> منتشر شد.`,
          mainMenuKeyboard(user)
        );
      } else {
        const reason = draftOnly ? ' (حالت زمان‌بندی انتشار)' : '';
        const reviewNoticeKb = {
          inline_keyboard: [
            [{ text: `📑 بررسی پیش‌نویس‌ها (${publishedCount} خبر جدید)`, callback_data: 'm:review:0' }],
            [{ text: '🔙 بازگشت به منوی اصلی', callback_data: 'm:menu' }],
          ],
        };
        await updateNotifyStatus(
          `📨 <b>پایش ساعتی تکمیل شد!</b> تعداد <b>${publishedCount}</b> خبر جدید آماده و به صف پیش‌نویس اضافه شد${reason}.\n\n👇 برای بررسی و انتشار روی دکمه زیر ضربه بزنید یا دستور /review را ارسال کنید:`,
          reviewNoticeKb
        );
      }
    }
    return;
  }

  // ---------------- CASE B: 3+ News Items -> Aggregate into Hourly Bulletin (تجمیع در یک پست) ----------------
  const processedItems = [];
  const batchAcceptedPosts = [];
  const savedPostIds = [];
  const toneAppendix = getToneSystemPrompt(user);
  const bulletinSystemPrompt = 'تو سردبیر خبر هستی. کوتاه، پرانرژی و روان بنویس.' + toneAppendix;

  // Parallelize AI rewrites across bulletin items to cut 3-4 sequential calls from ~20s down to ~4-6s
  const bulletinCandidates = candidateItems.slice(0, 4);
  const bulletinRewriteResults = hasTimeBudget()
    ? await Promise.allSettled(
        bulletinCandidates.map(async (item) => {
          const externalLinksBlock = Array.isArray(item.externalLinks) && item.externalLinks.length > 0
            ? `\nلینک‌های موجود در متن خبر: ${item.externalLinks.join(', ')}`
            : '';
          const prompt = `این خبر را در ۱ تیتر جذاب فارسی و حداکثر ۲ خط چکیده روان بازنویسی کن:
منبع: ${item.sourceName}
عنوان: ${item.title}
متن: ${item.content}${externalLinksBlock}

پاسخ را الزاماً در این قالب JSON معتبر بده:
{
  "title": "تیتر جذاب",
  "summary": "خلاصه ۲ خطی",
  "whyItMatters": "یک جمله کوتاه فارسی درباره اهمیت خبر",
  "tags": ["#هوش_مصنوعی", "#فناوری"],
  "resourceUrl": "",
  "resourceLabel": "",
  "importance": 3,
  "viralScore": 7,
  "category": "tech",
  "isAd": false,
  "isOffTopic": false
}
(فقط اگر در لینک‌های موجود در متن خبر لینک رسمی پروژه/ابزار/گیت‌هاب/مدل/مقاله وجود دارد آن را در resourceUrl و برچسب کوتاه فارسی را در resourceLabel قرار بده؛ هرگز لینک اختراع نکن و لینک t.me نگذار. اگر resourceUrl خالی است عبارت «از لینک زیر» ننویس. importance یک عدد صحیح بین ۱ تا ۵ است؛ عدد ۵ فقط برای خبرهای فوری و بزرگ فناوری/AI مانند مدل‌های مرزی جدید، خریدهای کلان یا آسیب‌پذیری‌های Zero-Day است و اخبار عادی ۳ یا ۴ هستند. viralScore یک عدد صحیح بین ۱ تا ۱۰ است. category یکی از مقادیر tech, economy, sport, world, social, culture, science, other است. اگر متن تبلیغ/اسپم/فروشگاه/فروش اشتراک یا کد تخفیف است isAd را true و اگر بی‌ربط مانند دانستنی‌های علمی کتاب‌درسی، سیاست آمریکا/کنترل اسلحه یا تیزر مبهم بدون لینک و جزئیات فنی است isOffTopic را true قرار بده)`;

          const reserveMs = timeBudgetMs <= 5000 ? 300 : 2000;
          const remainingMs = Math.min(10000, Math.max(1000, timeBudgetMs - (Date.now() - scanStartMs) - reserveMs));
          const aiRes = await withTimeout(
            generateNewsRewrite({
              systemPrompt: bulletinSystemPrompt,
              userPrompt: prompt,
              preferredProvider: user.preferredAiProvider || 'gemini',
              preferredModel: user.preferredModel || 'gemini-3.1-flash-lite',
              userId: userId,
              routingPolicy: user.routingPolicy || 'fallback',
              deadlineMs: scanStartMs + timeBudgetMs - reserveMs,
            }),
            remainingMs,
            null
          );
          if (!aiRes) {
            throw new Error(`AI bulletin rewrite timed out after ${remainingMs}ms`);
          }

          let parsed = parseAiNewsJson(aiRes.text);
          if (!parsed.success && hasTimeBudget(3000)) {
            try {
              const retryRes = await generateNewsRewrite({
                systemPrompt: bulletinSystemPrompt,
                userPrompt: prompt + '\n\nمهم: فقط خروجی معتبر JSON ارسال کن.',
                preferredProvider: user.preferredAiProvider || 'gemini',
                preferredModel: user.preferredModel || 'gemini-3.1-flash-lite',
                userId: userId,
                routingPolicy: user.routingPolicy || 'fallback',
              });
              parsed = parseAiNewsJson(retryRes.text);
            } catch {}
          }

          return { item, parsed };
        })
      )
    : [];

  for (const settled of bulletinRewriteResults) {
    if (!hasTimeBudget()) {
      console.log(`[Scanner] Stopping Case B post-rewrite loop (elapsed=${Date.now() - scanStartMs}ms >= ${timeBudgetMs}ms)`);
      break;
    }
    if (settled.status !== 'fulfilled') {
      console.error('AI summary failed in bulletin:', settled.reason?.message || settled.reason);
      continue;
    }
    const { item, parsed } = settled.value;
    try {
      const aiTitle = parsed.title || item.title;
      const aiSummary = parsed.summary || item.title;
      const importance = parsed.importance;
      const itemCategory = parsed.category || item.category || 'tech';

      if (parsed.isAd || parsed.isOffTopic) {
        console.log(`[Scanner] Bulletin item "${item.title}" flagged as ad/off-topic. Persisting rejected hash.`);
        await saveRejectedPostHash({
          userId,
          sourceName: item.sourceName,
          sourceUrl: item.url,
          originalTitle: item.title,
          originalHash: item.hash,
          category: itemCategory,
        }).catch(() => {});
        continue;
      }

      // Check if category is enabled for this source
      const allowedCategories = parseSourceCategories(item.sourceCategories);
      if (!allowedCategories.includes(itemCategory)) {
        console.log(`[Scanner] Item "${item.title}" categorized as "${itemCategory}", disabled for source "${item.sourceName}". Skipping.`);
        await saveRejectedPostHash({
          userId,
          sourceName: item.sourceName,
          sourceUrl: item.url,
          originalTitle: item.title,
          originalHash: item.hash,
          category: itemCategory,
        }).catch(() => {});
        continue;
      }

      // Post-rewrite deduplication in bulletin mode
      if (isDuplicateOfRecentPosts({ title: aiTitle, content: aiSummary, url: item.url }, [...recentPosts, ...batchAcceptedPosts])) {
        console.log(`[Scanner] Post-rewrite bulletin duplicate detected for "${aiTitle}". Persisting rejected hash.`);
        await saveRejectedPostHash({
          userId,
          sourceName: item.sourceName,
          sourceUrl: item.url,
          originalTitle: item.title,
          originalHash: item.hash,
          category: itemCategory,
        }).catch(() => {});
        continue;
      }

      const allowedLinks = Array.isArray(item.externalLinks) ? item.externalLinks : [];
      const verifiedResourceUrl = (
        parsed.resourceUrl &&
        allowedLinks.some((u) => u.replace(/\/+$/, '').toLowerCase() === parsed.resourceUrl.replace(/\/+$/, '').toLowerCase())
      ) ? parsed.resourceUrl : '';
      const verifiedResourceLabel = verifiedResourceUrl ? (parsed.resourceLabel || '') : '';

      batchAcceptedPosts.push({ url: item.url, originalTitle: item.title, aiTitle });
      processedItems.push({
        aiTitle,
        aiSummary,
        sourceName: item.sourceName,
        sourceUrl: item.url,
        resourceUrl: verifiedResourceUrl,
        resourceLabel: verifiedResourceLabel,
        importance,
      });

      const itemPostHtml = preparePostForPublishing({
        post: {
          aiTitle,
          aiSummary,
          sourceName: item.sourceName,
          sourceUrl: item.url,
          resourceUrl: verifiedResourceUrl,
          resourceLabel: verifiedResourceLabel,
          imageUrl: item.imageUrl,
          importance,
          whyItMatters: parsed.whyItMatters,
          tags: parsed.tags,
        },
        user,
      });

      const saved = await saveDraftPost({
        userId: userId,
        sourceName: item.sourceName,
        sourceUrl: item.url,
        originalTitle: item.title,
        originalHash: item.hash,
        aiTitle,
        aiSummary,
        formattedHtml: itemPostHtml,
        imageUrl: item.imageUrl,
        imageUrls: item.imageUrls,
        videoUrl: item.videoUrl,
        category: itemCategory,
        importance,
      });

      savedPostIds.push(saved.id);
    } catch (aiErr) {
      console.error(`AI summary failed in bulletin for ${item.title}:`, aiErr.message);
    }
  }

  if (processedItems.length === 0) return;

  // Build the cohesive bulletin post
  const nowHour = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tehran' });
  const bulletinHtml = buildBulletinPost({
    bulletinTitle: `🗞️ گزیده مهم‌ترین رویدادها (ساعت ${nowHour})`,
    items: processedItems,
    footerText: user.footerText || (user.channelId ? `📢 کانال خبر : ${user.channelId}\n📢 کانال مرجع: @MyLeitner` : '📢 کانال خبر : @theNews_Persian\n📢 کانال مرجع: @MyLeitner'),
    showSourceLink: user.showSourceLink !== false && user.showSourceLink !== 0,
  });

  // If autoPublish is ON and not in draftOnly mode, publish bulletin post to the channel (if time budget allows)
  const canAutoPublish = user.autoPublish && user.channelId && !draftOnly;
  if (canAutoPublish && hasTimeBudget()) {
    const maxImportance = processedItems.reduce((m, it) => Math.max(m, it.importance || 3), 3);
    const todayStats = await getTodayPublishedStats(userId);
    const decision = evaluateEditorialDecision({
      item: processedItems[0] || {},
      importance: maxImportance,
      viralScore: maxImportance * 2,
      todayStats,
      user,
      nowSec: Math.floor(Date.now() / 1000),
    });
    if (decision.shouldPublish) {
      const sent = await sendRichPostSafe({
        chatId: user.channelId,
        postHtml: bulletinHtml,
        buttons: null,
        disableWebPagePreview: true,
        disableNotification: maxImportance < 5,
      });

      if (sent && sent.message_id) {
        for (const pid of savedPostIds) {
          await markPostPublished(pid, sent.message_id);
        }
      }
    } else {
      console.log(`[Scanner] Editorial gate blocked bulletin (${decision.reason}, score=${decision.compositeScore}/${decision.requiredScore})`);
    }
  }

  if (chatId) {
    if (canAutoPublish) {
      await updateNotifyStatus(
        `🗞️ <b>بولتن خبری ساعتی منتشر شد!</b>\nتعداد <b>${processedItems.length}</b> خبر در قالب یک پست تجمیعی واحد در کانال <code>${escHtml(user.channelId)}</code> منتشر شد.`,
        mainMenuKeyboard(user)
      );
    } else {
      const reason = draftOnly ? ' (حالت زمان‌بندی انتشار)' : '';
      await updateNotifyStatus(
        `🗞️ <b>بولتن ساعتی در انتظار تایید (${processedItems.length} خبر)${reason}:</b>\n\n${bulletinHtml}`,
        reviewPostKeyboard(savedPostIds[0] || 0)
      );
    }
  }
}
