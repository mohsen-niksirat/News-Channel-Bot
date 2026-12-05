import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEditorialDecision } from 'lib/editorial';
import { preparePostForPublishing, buildBulletinPost } from 'lib/rich_post';
import { parseAiNewsJson } from 'lib/tones';

test('editorial: approves high-scoring item with media and primary source', () => {
  const nowSec = 1700000000;
  const res = evaluateEditorialDecision({
    item: {
      sourceName: 'OpenAI News',
      sourceUrl: 'https://openai.com/news/gpt-5',
      imageUrl: 'https://example.com/img.jpg',
    },
    importance: 4,
    viralScore: 8,
    todayStats: { totalToday: 2, lastPublishedAt: nowSec - 3600, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  });

  // (4*2)*0.5 + 8*0.4 + 0.5 + 0.5 = 4 + 3.2 + 1 = 8.2
  assert.equal(res.shouldPublish, true);
  assert.equal(res.compositeScore, 8.2);
  assert.equal(res.requiredScore, 7);
  assert.equal(res.reason, 'approved');
});

test('editorial: blocks non-breaking item when daily cap is reached', () => {
  const nowSec = 1700000000;
  const res = evaluateEditorialDecision({
    item: { sourceName: 'TechCrunch', imageUrl: 'https://example.com/a.jpg' },
    importance: 4,
    viralScore: 9,
    todayStats: { totalToday: 10, lastPublishedAt: nowSec - 5000, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  });

  assert.equal(res.shouldPublish, false);
  assert.equal(res.reason, 'daily_cap_reached');
});

test('editorial: dynamic pacing raises requiredScore at 50% (+0.5) and 80% (+1) quota, with default base 6', () => {
  const nowSec = 1700000000;

  // Default baseMinScore = 6 when user.minEditorialScore is unset
  const earlyDefault = evaluateEditorialDecision({
    item: { sourceName: 'RandomBlog', imageUrl: 'https://example.com/a.jpg' },
    importance: 3,
    viralScore: 7, // (3*2)*0.5 + 7*0.4 + 0.5 = 3 + 2.8 + 0.5 = 6.3 >= 6
    todayStats: { totalToday: 1, lastPublishedAt: nowSec - 4000, bySource: {} },
    user: { maxPostsPerDay: 10 },
    nowSec,
  });
  assert.equal(earlyDefault.requiredScore, 6);
  assert.equal(earlyDefault.shouldPublish, true);

  // At 50% (5/10), requiredScore = 7 + 0.5 = 7.5
  const midDay = evaluateEditorialDecision({
    item: { sourceName: 'RandomBlog' },
    importance: 4,
    viralScore: 8, // 4 + 3.2 - 0.5 (text-only penalty) = 6.7 < 7.5
    todayStats: { totalToday: 5, lastPublishedAt: nowSec - 4000, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  });
  assert.equal(midDay.requiredScore, 7.5);
  assert.equal(midDay.shouldPublish, false);
  assert.equal(midDay.reason, 'below_editorial_threshold');

  // At 80% (8/10), requiredScore = 7 + 1 = 8
  const lateDay = evaluateEditorialDecision({
    item: { sourceName: 'RandomBlog', imageUrl: 'https://example.com/a.jpg' },
    importance: 4,
    viralScore: 8, // 4 + 3.2 + 0.5 = 7.7 < 8
    todayStats: { totalToday: 8, lastPublishedAt: nowSec - 4000, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  });
  assert.equal(lateDay.requiredScore, 8);
  assert.equal(lateDay.shouldPublish, false);
  assert.equal(lateDay.reason, 'below_editorial_threshold');
});

test('editorial: enforces per-source diversity cap (max 3 per source per day)', () => {
  const nowSec = 1700000000;
  // 2 posts from same source today -> still allowed
  const secondAllowed = evaluateEditorialDecision({
    item: { sourceName: 'Zoomit', imageUrl: 'https://example.com/a.jpg' },
    importance: 4,
    viralScore: 9,
    todayStats: { totalToday: 3, lastPublishedAt: nowSec - 4000, bySource: { zoomit: 2 } },
    user: { maxPostsPerDay: 10, minEditorialScore: 6 },
    nowSec,
  });
  assert.equal(secondAllowed.shouldPublish, true);

  // 3 posts from same source today -> blocked
  const thirdBlocked = evaluateEditorialDecision({
    item: { sourceName: 'Zoomit', imageUrl: 'https://example.com/a.jpg' },
    importance: 4,
    viralScore: 9,
    todayStats: { totalToday: 4, lastPublishedAt: nowSec - 4000, bySource: { zoomit: 3 } },
    user: { maxPostsPerDay: 10, minEditorialScore: 6 },
    nowSec,
  });

  assert.equal(thirdBlocked.shouldPublish, false);
  assert.equal(thirdBlocked.reason, 'source_cap_reached');
});

test('editorial: enforces 45-minute spacing between separate runs, but allows daytime catch-up batch (2 posts/run, 3 if >3h gap)', () => {
  const nowSec = 1700000000;
  // Separate cron run only 20 min after previous post -> blocked
  const tooSoonRun = evaluateEditorialDecision({
    item: { sourceName: 'OpenAI News', imageUrl: 'https://example.com/a.jpg' },
    importance: 4,
    viralScore: 10,
    todayStats: { totalToday: 1, lastPublishedAt: nowSec - 1200, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 6 },
    nowSec,
    batchPublishedCount: 0,
    preRunLastPublishedAt: nowSec - 1200,
  });
  assert.equal(tooSoonRun.shouldPublish, false);
  assert.equal(tooSoonRun.reason, 'min_spacing');

  // Same scan run: item #2 (batchPublishedCount=1) after preRunLastPublishedAt was 1h ago -> allowed!
  const secondInBatch = evaluateEditorialDecision({
    item: { sourceName: 'TechCrunch', imageUrl: 'https://example.com/b.jpg' },
    importance: 4,
    viralScore: 8,
    todayStats: { totalToday: 2, lastPublishedAt: nowSec - 5, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 6 },
    nowSec,
    batchPublishedCount: 1,
    preRunLastPublishedAt: nowSec - 3600,
  });
  assert.equal(secondInBatch.shouldPublish, true);
  assert.equal(secondInBatch.reason, 'approved');

  // Same scan run: item #3 (batchPublishedCount=2) when preRunLastPublishedAt was only 1h ago -> blocked
  const thirdNormalBatch = evaluateEditorialDecision({
    item: { sourceName: 'The Verge', imageUrl: 'https://example.com/c.jpg' },
    importance: 4,
    viralScore: 8,
    todayStats: { totalToday: 3, lastPublishedAt: nowSec - 5, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 6 },
    nowSec,
    batchPublishedCount: 2,
    preRunLastPublishedAt: nowSec - 3600,
  });
  assert.equal(thirdNormalBatch.shouldPublish, false);
  assert.equal(thirdNormalBatch.reason, 'min_spacing');

  // Catch-up scan run (>3h since last post): item #3 (batchPublishedCount=2) -> allowed!
  const thirdCatchUpBatch = evaluateEditorialDecision({
    item: { sourceName: 'The Verge', imageUrl: 'https://example.com/c.jpg' },
    importance: 4,
    viralScore: 8,
    todayStats: { totalToday: 3, lastPublishedAt: nowSec - 5, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 6 },
    nowSec,
    batchPublishedCount: 2,
    preRunLastPublishedAt: nowSec - 4 * 3600,
  });
  assert.equal(thirdCatchUpBatch.shouldPublish, true);
  assert.equal(thirdCatchUpBatch.reason, 'approved');
});

test('editorial: breaking news (importance >= 5 && viralScore >= 9) overrides daily cap, source cap, and 45-min spacing when >= 5 min apart', () => {
  const nowSec = 1700000000;
  const res = evaluateEditorialDecision({
    item: { sourceName: 'Zoomit' },
    importance: 5,
    viralScore: 9,
    todayStats: { totalToday: 12, lastPublishedAt: nowSec - 400, bySource: { zoomit: 5 } },
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  });

  assert.equal(res.shouldPublish, true);
  assert.equal(res.reason, 'breaking_override');
});

test('editorial: importance 5 with viralScore < 9 does NOT trigger breaking override', () => {
  const nowSec = 1700000000;
  const res = evaluateEditorialDecision({
    item: { sourceName: 'Zoomit' },
    importance: 5,
    viralScore: 8,
    todayStats: { totalToday: 12, lastPublishedAt: nowSec - 4000, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  });

  assert.equal(res.shouldPublish, false);
  assert.equal(res.reason, 'daily_cap_reached');
});

test('editorial: breaking news still enforces minimum 5-minute (300s) burst spacing', () => {
  const nowSec = 1700000000;
  const res = evaluateEditorialDecision({
    item: { sourceName: 'OpenAI News' },
    importance: 5,
    viralScore: 10,
    todayStats: { totalToday: 2, lastPublishedAt: nowSec - 60, bySource: {} },
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  });

  assert.equal(res.shouldPublish, false);
  assert.equal(res.reason, 'breaking_min_spacing');
});

test('rich_post: showSourceLink=false hides source attribution in preparePostForPublishing & buildBulletinPost', () => {
  const post = {
    aiTitle: 'انتشار مدل جدید هوش مصنوعی',
    aiSummary: 'این مدل سرعت و دقت بسیار بالایی دارد.',
    sourceName: 'OpenAI News',
    sourceUrl: 'https://openai.com/news/test',
  };

  const withSource = preparePostForPublishing({ post, user: { showSourceLink: true, footerText: '📢 @Test' } });
  assert.ok(withSource.includes('مطالعه متن کامل در OpenAI News'));

  const withoutSource = preparePostForPublishing({ post, user: { showSourceLink: false, footerText: '📢 @Test' } });
  assert.equal(withoutSource.includes('مطالعه متن کامل'), false);
  assert.equal(withoutSource.includes('https://openai.com/news/test'), false);

  const withoutSourceZero = preparePostForPublishing({ post, user: { showSourceLink: 0, footerText: '📢 @Test' } });
  assert.equal(withoutSourceZero.includes('مطالعه متن کامل'), false);

  const bulletinWith = buildBulletinPost({
    items: [post],
    footerText: '📢 @Test',
    showSourceLink: true,
  });
  assert.ok(bulletinWith.includes('مطالعه متن کامل در OpenAI News'));

  const bulletinWithout = buildBulletinPost({
    items: [post],
    footerText: '📢 @Test',
    showSourceLink: false,
  });
  assert.equal(bulletinWithout.includes('مطالعه متن کامل'), false);
});

test('tones: parseAiNewsJson extracts viralScore and defaults to importance * 2', () => {
  const explicit = parseAiNewsJson(JSON.stringify({
    title: 'تیتر تستی',
    summary: 'خلاصه تستی',
    importance: 4,
    viralScore: 9,
  }));
  assert.equal(explicit.viralScore, 9);

  const fallback = parseAiNewsJson(JSON.stringify({
    title: 'تیتر تستی',
    summary: 'خلاصه تستی',
    importance: 3,
  }));
  assert.equal(fallback.viralScore, 6);
});

test('editorial: Explore visual richness bonuses (video > album > photo) and text-only quota penalty', () => {
  const nowSec = 1700000000;
  const baseParams = {
    importance: 4,
    viralScore: 8,
    user: { maxPostsPerDay: 10, minEditorialScore: 7 },
    nowSec,
  };

  // Early day (totalToday: 1): video (+0.75) > album (+0.6) > single photo (+0.5) > text-only (0)
  const videoRes = evaluateEditorialDecision({
    ...baseParams,
    item: { sourceName: 'RandomBlog', videoUrl: 'https://cdn.example.com/demo.mp4' },
    todayStats: { totalToday: 1, lastPublishedAt: nowSec - 4000, bySource: {} },
  });
  const albumRes = evaluateEditorialDecision({
    ...baseParams,
    item: { sourceName: 'RandomBlog', imageUrls: ['https://ex.com/1.jpg', 'https://ex.com/2.jpg'] },
    todayStats: { totalToday: 1, lastPublishedAt: nowSec - 4000, bySource: {} },
  });
  const photoRes = evaluateEditorialDecision({
    ...baseParams,
    item: { sourceName: 'RandomBlog', imageUrl: 'https://ex.com/1.jpg' },
    todayStats: { totalToday: 1, lastPublishedAt: nowSec - 4000, bySource: {} },
  });
  const textEarlyRes = evaluateEditorialDecision({
    ...baseParams,
    item: { sourceName: 'RandomBlog' },
    todayStats: { totalToday: 1, lastPublishedAt: nowSec - 4000, bySource: {} },
  });

  assert.equal(videoRes.compositeScore, 7.95);
  assert.equal(albumRes.compositeScore, 7.8);
  assert.equal(photoRes.compositeScore, 7.7);
  assert.equal(textEarlyRes.compositeScore, 7.2);
  assert.ok(videoRes.compositeScore > albumRes.compositeScore);
  assert.ok(albumRes.compositeScore > photoRes.compositeScore);
  assert.ok(photoRes.compositeScore > textEarlyRes.compositeScore);

  // Late day (>= 50% quota): text-only gets -0.5 penalty so visual posts win Explore slots
  const textLateRes = evaluateEditorialDecision({
    ...baseParams,
    item: { sourceName: 'RandomBlog' },
    todayStats: { totalToday: 5, lastPublishedAt: nowSec - 4000, bySource: {} },
  });
  assert.equal(textLateRes.compositeScore, 6.7);
});

test('rich_post: renders discussionPrompt cleanly before tags/divider and keeps media caption <= 1024 chars', () => {
  const html = preparePostForPublishing({
    post: {
      aiTitle: 'معرفی مدل جدید هوش مصنوعی',
      aiSummary: 'این مدل با دقت بالا و مصرف منابع کمتر منتشر شد.',
      whyItMatters: 'اجرای مدل‌های قدرتمند روی لپ‌تاپ ممکن می‌شود.',
      discussionPrompt: 'آیا به نظرتان مدل‌های محلی جایگزین سرویس‌های ابری می‌شوند؟',
      tags: ['#هوش_مصنوعی', '#AI', '#LLM'],
      imageUrl: 'https://example.com/cover.jpg',
      sourceName: 'TechCrunch',
      sourceUrl: 'https://techcrunch.com/ai-model',
    },
    user: {
      showSourceLink: true,
      footerText: '📢 @theNews_Persian',
    },
  });

  assert.ok(html.includes('💬 <i>آیا به نظرتان مدل‌های محلی جایگزین سرویس‌های ابری می‌شوند؟</i>'));
  assert.ok(html.indexOf('💬 <i>') < html.indexOf('#هوش_مصنوعی'));
  assert.ok(html.length <= 1024, `Media caption length ${html.length} must be <= 1024`);
});

test('rich_post: renders resourceUrl even when showSourceLink=false while keeping channel attribution hidden', () => {
  const post = {
    aiTitle: 'دسترسی به ۵۴ مدل هوش مصنوعی فوق‌سبک و بدون سانسور',
    aiSummary: 'مخزنی از ۵۴ مدل زبانی کوچک با حجم زیر ۲ گیگابایت برای اجرای آفلاین منتشر شد.',
    sourceName: '@AiToolsChannel',
    sourceUrl: 'https://t.me/AiToolsChannel/900',
    resourceUrl: 'https://github.com/open-llm/54-tiny-models',
    resourceLabel: 'مشاهده در گیت‌هاب',
    imageUrl: 'https://example.com/cover.jpg',
    tags: ['#هوش_مصنوعی', '#AI', '#OpenSource'],
  };

  // showSourceLink: false -> resourceUrl MUST render, channel source attribution MUST remain hidden
  const htmlNoSource = preparePostForPublishing({
    post,
    user: { showSourceLink: false, footerText: '📢 @theNews_Persian' },
  });
  assert.ok(htmlNoSource.includes('🔗 <a href="https://github.com/open-llm/54-tiny-models">مشاهده در گیت‌هاب</a>'));
  assert.equal(htmlNoSource.includes('مطالعه متن کامل'), false);
  assert.equal(htmlNoSource.includes('https://t.me/AiToolsChannel/900'), false);
  assert.ok(htmlNoSource.length <= 1024, `Media caption length ${htmlNoSource.length} must be <= 1024`);

  // t.me resourceUrl must NEVER render
  const htmlTgResource = preparePostForPublishing({
    post: { ...post, resourceUrl: 'https://t.me/spam_channel/10', resourceLabel: 'لینک کانال' },
    user: { showSourceLink: false, footerText: '📢 @theNews_Persian' },
  });
  assert.equal(htmlTgResource.includes('https://t.me/spam_channel/10'), false);

  // When showSourceLink: true and resourceUrl === sourceUrl, avoid duplicate link line
  const htmlDedup = preparePostForPublishing({
    post: {
      ...post,
      sourceName: 'Hugging Face',
      sourceUrl: 'https://huggingface.co/blog/open-vision-2b',
      resourceUrl: 'https://huggingface.co/blog/open-vision-2b',
      resourceLabel: 'صفحه مدل در Hugging Face',
    },
    user: { showSourceLink: true, footerText: '📢 @theNews_Persian' },
  });
  const linkMatches = htmlDedup.match(/huggingface\.co\/blog\/open-vision-2b/g) || [];
  assert.equal(linkMatches.length, 1, 'Must not render duplicate link when resourceUrl matches sourceUrl');
});
