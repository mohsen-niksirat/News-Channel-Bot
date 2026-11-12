import test from 'node:test';
import assert from 'node:assert/strict';
import { db, resetMockDb, setMockFetch, sentMessages } from 'sdk';
import { users, sources, aiKeys, posts } from 'schema';
import { runScanForUser } from 'lib/scanner';
import { buildBulletinPost, preparePostForPublishing, truncateHtmlPreservingTags, normalizeButtonUrl, sendRichPostSafe } from 'lib/rich_post';

test('[TITLE]/[SUMMARY]/[DETAILS] parsing logic in preparePostForPublishing and editorial format', () => {
  const fullText = `[TITLE]: رونمایی از محصول انقلابی
[SUMMARY]: این محصول با کارایی بالا و مصرف انرژی بهینه معرفی شد.
[DETAILS]: نکات کلیدی:
- باتری با دوام ۴۸ ساعت
- طراحی سبک و مقاوم`;

  const tMatch = fullText.match(/\[TITLE\]:?\s*([^\n]+)/i);
  const sMatch = fullText.match(/\[SUMMARY\]:?\s*([\s\S]*?)(?=\[DETAILS\]|$)/i);
  const dMatch = fullText.match(/\[DETAILS\]:?\s*([\s\S]*?)$/i);

  assert.equal(Boolean(tMatch), true);
  assert.equal(tMatch[1].trim(), 'رونمایی از محصول انقلابی');
  assert.equal(sMatch[1].trim().includes('مصرف انرژی بهینه'), true);
  assert.equal(dMatch[1].trim().includes('باتری با دوام'), true);

  const formatted = preparePostForPublishing({
    post: {
      aiTitle: tMatch[1].trim(),
      aiSummary: sMatch[1].trim(),
      sourceName: 'Zoomit',
      sourceUrl: 'https://zoomit.ir/sample',
    },
    user: {
      channelId: '@theNews_Persian',
      footerText: '📢 کانال خبر : @theNews_Persian\n📢 کانال مرجع: @MyLeitner',
    },
  });

  assert.equal(formatted.includes('🔹 <b>رونمایی از محصول انقلابی</b>'), true);
  assert.equal(formatted.includes('🔗 <a href="https://zoomit.ir/sample">مطالعه متن کامل در Zoomit</a>'), true);
  assert.equal(formatted.includes('──────────────────'), true);
  assert.equal(formatted.includes('@theNews_Persian'), true);
});

test('smart aggregation threshold: 1-2 items vs 3+ items bulletin format', () => {
  // Bulletin formatting with 3 items
  const items = [
    { aiTitle: 'خبر یک', aiSummary: 'خلاصه یک', sourceName: 'منبع ۱', sourceUrl: 'https://ex.com/1' },
    { aiTitle: 'خبر دو', aiSummary: 'خلاصه دو', sourceName: 'منبع ۲', sourceUrl: 'https://ex.com/2' },
    { aiTitle: 'خبر سه', aiSummary: 'خلاصه سه', sourceName: 'منبع ۳', sourceUrl: 'https://ex.com/3' },
  ];

  const bulletin = buildBulletinPost({
    bulletinTitle: '🗞️ گزیده مهم‌ترین رویدادها',
    items,
    footerText: '📢 کانال خبر : @theNews_Persian',
  });

  assert.equal(bulletin.includes('<b>🗞️ گزیده مهم‌ترین رویدادها</b>'), true);
  assert.equal(bulletin.includes('🔹 <b>خبر یک</b>'), true);
  assert.equal(bulletin.includes('🔹 <b>خبر دو</b>'), true);
  assert.equal(bulletin.includes('🔹 <b>خبر سه</b>'), true);
  assert.equal(bulletin.includes('🔗 <a href="https://ex.com/1">مطالعه متن کامل در منبع ۱</a>'), true);
  assert.equal(bulletin.includes('──────────────────'), true);
});

test('runScanForUser: retries when format drift occurs without [TITLE]', async () => {
  resetMockDb();

  // Setup user with autoPublish and channel
  await db.insert(users).values({
    id: 1,
    tgId: 500,
    name: 'ScanTester',
    channelId: '@theNews_Persian',
    autoPublish: false,
  }).run();

  // Active key
  await db.insert(aiKeys).values({
    id: 1,
    userId: 500,
    provider: 'gemini',
    apiKey: 'gem_key_500',
    status: 'active',
  }).run();

  // Active source
  await db.insert(sources).values({
    id: 1,
    userId: 500,
    name: 'MockRss',
    type: 'rss',
    urlOrHandle: 'https://mock.com/rss',
    enabled: true,
  }).run();

  let aiCalls = 0;
  setMockFetch(async (url, opts) => {
    // RSS Feed Fetch
    if (url.includes('mock.com/rss')) {
      const xml = `<?xml version="1.0"?><rss><channel><item>
        <title>اخبار تستی شماره یک</title>
        <link>https://mock.com/news/1</link>
        <description>توضیحات خبر تستی</description>
      </item></channel></rss>`;
      return {
        ok: true,
        status: 200,
        async text() { return xml; },
      };
    }

    // AI rewrite calls
    aiCalls++;
    if (aiCalls === 1) {
      // First call has format drift (no [TITLE])
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [{ message: { content: 'این متن بدون تگ تایتل است و اشتباها ارسال شده.' } }],
            usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
          };
        },
      };
    }

    // Second call (retry) has proper format
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [{ message: { content: '```json\n{\n  "title": "تیتر تصحیح شده پس از ریترای JSON",\n  "summary": "خلاصه متن خبر",\n  "details": ["نکته یک"],\n  "importance": 4\n}\n```' } }],
          usage: { prompt_tokens: 60, completion_tokens: 30, total_tokens: 90 },
        };
      },
    };
  });

  await runScanForUser(500, 500);
  setMockFetch(null);

  assert.equal(aiCalls >= 2, true, 'AI rewrite must have been called twice due to format drift retry');

  // Verify post was saved with corrected title and importance from the retry
  const saved = await db.select().from(posts).where((r) => r.userId === 500).get();
  assert.equal(Boolean(saved), true);
  assert.equal(saved.aiTitle, 'تیتر تصحیح شده پس از ریترای JSON');
  assert.equal(saved.importance, 4);
});

test('runScanForUser: draftOnly mode leaves post in draft and does not publish to channel', async () => {
  resetMockDb();

  // User with autoPublish ON and channel configured
  await db.insert(users).values({
    id: 2,
    tgId: 600,
    name: 'DraftOnlyUser',
    channelId: '@my_live_channel',
    autoPublish: true,
  }).run();

  await db.insert(aiKeys).values({
    id: 2,
    userId: 600,
    provider: 'gemini',
    apiKey: 'gem_key_600',
    status: 'active',
  }).run();

  await db.insert(sources).values({
    id: 2,
    userId: 600,
    name: 'TechFeed',
    type: 'rss',
    urlOrHandle: 'https://mock.com/tech_feed',
    enabled: true,
  }).run();

  setMockFetch(async (url) => {
    if (url.includes('tech_feed')) {
      const xml = `<?xml version="1.0"?><rss><channel><item>
        <title>خبر ذخیره در پیش‌نویس</title>
        <link>https://mock.com/news/draft-1</link>
        <description>توضیح خبر پیش‌نویس</description>
      </item></channel></rss>`;
      return { ok: true, status: 200, async text() { return xml; } };
    }

    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                title: 'تیتر خبر برای حالت draftOnly',
                summary: 'خلاصه این خبر',
                importance: 3,
                category: 'tech',
              }),
            },
          }],
          usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
        };
      },
    };
  });

  // Call with draftOnly = true
  await runScanForUser(600, 600, { draftOnly: true });
  setMockFetch(null);

  // Check saved post
  const saved = await db.select().from(posts).where((r) => r.userId === 600).get();
  assert.ok(saved, 'Post must be saved');
  assert.strictEqual(saved.status, 'draft', 'Post status must remain draft');
  assert.strictEqual(saved.publishedMessageId, undefined, 'No telegram message id should be recorded');
});

test('runScanForUser: category filtering skips items whose category is disabled for the source', async () => {
  resetMockDb();

  await db.insert(users).values({
    id: 3,
    tgId: 700,
    name: 'CatFilterUser',
    channelId: '@my_cat_channel',
    autoPublish: false,
  }).run();

  await db.insert(aiKeys).values({
    id: 3,
    userId: 700,
    provider: 'gemini',
    apiKey: 'gem_key_700',
    status: 'active',
  }).run();

  // Source that ONLY allows 'sport'
  await db.insert(sources).values({
    id: 3,
    userId: 700,
    name: 'SportOnlyFeed',
    type: 'rss',
    urlOrHandle: 'https://mock.com/mixed_feed',
    categories: JSON.stringify(['sport']),
    enabled: true,
  }).run();

  setMockFetch(async (url) => {
    if (url.includes('mixed_feed')) {
      const xml = `<?xml version="1.0"?><rss><channel><item>
        <title>خبر اقتصادی ناخواسته در فید ورزشی</title>
        <link>https://mock.com/news/economy-item</link>
        <description>توضیحات خبر اقتصادی</description>
      </item></channel></rss>`;
      return { ok: true, status: 200, async text() { return xml; } };
    }

    // AI classifies it as 'economy'
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                title: 'شاخص بورس رکورد زد',
                summary: 'خلاصه وضعیت بورس امروز',
                importance: 2,
                category: 'economy',
              }),
            },
          }],
          usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
        };
      },
    };
  });

  await runScanForUser(700, 700);
  setMockFetch(null);

  // The item should be skipped and NOT saved to posts because 'economy' is disabled for this source
  const saved = await db.select().from(posts).where((r) => r.userId === 700).get();
  assert.equal(Boolean(saved), false, 'Item with disabled category must be filtered out');
});

test('truncateHtmlPreservingTags: strictly keeps tags balanced and respects max length', () => {
  const longHtml = '🔹 <b>🚀 تیتر بسیار طولانی و جذاب</b>\n\n<blockquote expandable>این یک متن خیلی خیلی طولانی است که قصد داریم آن را در داخل یک تگ مسدود بازشونده قرار دهیم و ادامه آن را ببینیم. <a href="https://example.com/test">لینک مطالعه کامل</a> و دیگر مطالب تکمیلی.</blockquote>';

  for (let budget = 40; budget <= 200; budget += 20) {
    const res = truncateHtmlPreservingTags(longHtml, budget);
    assert.ok(res.length <= budget, `Length ${res.length} must be <= budget ${budget}`);

    // Count open vs close tags with word boundary to avoid matching <b> inside <blockquote>
    for (const tag of ['b', 'blockquote', 'a']) {
      const openMatches = res.match(new RegExp(`<${tag}(?:\\s+[^>]*)?>`, 'gi')) || [];
      const closeMatches = res.match(new RegExp(`</${tag}>`, 'gi')) || [];
      assert.equal(openMatches.length, closeMatches.length, `Tag <${tag}> must have balanced closing tags in: ${res}`);
    }
  }
});

test('normalizeButtonUrl: safely converts handles and validates web URLs', () => {
  assert.equal(normalizeButtonUrl('@rss_ai_ir'), 'https://t.me/rss_ai_ir');
  assert.equal(normalizeButtonUrl('https://example.com/story'), 'https://example.com/story');
  assert.equal(normalizeButtonUrl('http://example.com/story'), 'http://example.com/story');
  assert.equal(normalizeButtonUrl('t.me/digiato/123'), 'https://t.me/digiato/123');
  assert.equal(normalizeButtonUrl('invalid_random_string'), null);
  assert.equal(normalizeButtonUrl(null), null);
  assert.equal(normalizeButtonUrl(''), null);
});

test('sendRichPostSafe: preserves buttons across photo caption delivery', async () => {
  sentMessages.length = 0;
  const longContent = '🔹 <b>تست عنوان</b>\n\n' + 'توضیحات طولانی آزمایشی '.repeat(60);
  const testButtons = {
    inline_keyboard: [
      [{ text: '✅ دکمه تایید', callback_data: 'pub:1:0' }],
    ],
  };

  await sendRichPostSafe({
    chatId: 12345,
    postHtml: longContent,
    imageUrl: 'https://images.unsplash.com/photo-1518770660439-4636190af475',
    buttons: testButtons,
  });

  assert.equal(sentMessages.length >= 1, true, 'Must have sent message or photo');
  const lastMsg = sentMessages[sentMessages.length - 1];
  assert.ok(lastMsg.reply_markup, 'Reply markup must be preserved and not undefined');
  assert.equal(lastMsg.reply_markup.inline_keyboard[0][0].text, '✅ دکمه تایید');
});

test('sendRichPostSafe: supports multi-photo album (sendMediaGroup) and short video (sendVideo)', async () => {
  sentMessages.length = 0;

  // 1. Multi-photo album to channel (no buttons)
  await sendRichPostSafe({
    chatId: '@theNews_Persian',
    postHtml: '🔹 <b>گزارش تصویری مدل جدید هوش مصنوعی</b>\n\nجزئیات کامل در ادامه...',
    imageUrls: [
      'https://techcrunch.com/uploads/slide1.jpg',
      'https://techcrunch.com/uploads/slide2.jpg',
      'https://techcrunch.com/uploads/slide3.jpg',
    ],
    buttons: null,
  });

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].action, 'sendMediaGroup');
  assert.equal(sentMessages[0].media.length, 3);
  assert.equal(sentMessages[0].media[0].caption.includes('گزارش تصویری'), true);
  assert.equal(sentMessages[0].media[1].caption, undefined);

  // 2. Short video post
  sentMessages.length = 0;
  await sendRichPostSafe({
    chatId: '@theNews_Persian',
    postHtml: '🔹 <b>دموی ویدیویی مدل جدید OpenAI</b>',
    videoUrl: 'https://cdn4.telesco.pe/file/openai_demo.mp4',
    imageUrl: 'https://techcrunch.com/uploads/cover.jpg',
    buttons: null,
  });

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].action, 'sendVideo');
  assert.equal(sentMessages[0].video, 'https://cdn4.telesco.pe/file/openai_demo.mp4');
  assert.equal(sentMessages[0].caption.includes('دموی ویدیویی'), true);
});

test('runScanForUser: updates lastScannedAt for round-robin rotation and flushes queued drafts when autoPublish is ON', async () => {
  resetMockDb();
  sentMessages.length = 0;

  await db.insert(users).values({
    id: 20,
    tgId: 900,
    name: 'RotationUser',
    channelId: '@theNews_Persian',
    autoPublish: true,
  }).run();

  await db.insert(aiKeys).values({
    id: 20,
    userId: 900,
    provider: 'gemini',
    apiKey: 'gem_key_900',
    status: 'active',
  }).run();

  // Source 1 was scanned recently (ts = 5000), Source 2 was never scanned (ts = null)
  await db.insert(sources).values({
    id: 201,
    userId: 900,
    name: 'RecentlyScannedRss',
    type: 'rss',
    urlOrHandle: 'https://mock.com/recent_rss',
    lastScannedAt: 5000,
    enabled: true,
  }).run();

  await db.insert(sources).values({
    id: 202,
    userId: 900,
    name: 'UnscannedRss',
    type: 'rss',
    urlOrHandle: 'https://mock.com/unscanned_rss',
    lastScannedAt: null,
    enabled: true,
  }).run();

  // Also insert a queued overnight draft
  await db.insert(posts).values({
    id: 501,
    userId: 900,
    sourceName: 'OpenAI News',
    sourceUrl: 'https://openai.com/news/1',
    originalTitle: 'Overnight Draft',
    originalHash: 'hash_overnight_1',
    aiTitle: 'خبر شبانه در صف انتشار',
    aiSummary: 'خلاصه خبر شبانه',
    formattedHtml: '🔹 <b>خبر شبانه در صف انتشار</b>\n\nخلاصه خبر شبانه',
    status: 'draft',
  }).run();

  const scannedUrls = [];
  setMockFetch(async (url) => {
    scannedUrls.push(url);
    return {
      ok: true,
      status: 200,
      async text() { return '<?xml version="1.0"?><rss><channel></channel></rss>'; },
    };
  });

  // Scan with maxSources: 1 -> must pick UnscannedRss (id 202) first AND flush the queued draft!
  await runScanForUser(900, null, { draftOnly: false, maxSources: 1 });
  setMockFetch(null);

  assert.equal(scannedUrls.includes('https://mock.com/unscanned_rss'), true, 'Must prioritize least-recently scanned source');
  const updatedSrc = await db.select().from(sources).where((r) => r.id === 202).get();
  assert.ok(updatedSrc.lastScannedAt > 0, 'lastScannedAt must be updated after scanning');

  const flushedPost = await db.select().from(posts).where((r) => r.id === 501).get();
  assert.equal(flushedPost.status, 'published', 'Queued overnight draft must be auto-published during daytime scan');
});
