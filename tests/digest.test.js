import test from 'node:test';
import assert from 'node:assert/strict';
import { db, resetMockDb } from 'sdk';
import { users, posts } from 'schema';
import {
  getTopDigestPostsForUser,
  buildDailyDigestBulletin,
  shouldPublishDailyDigestNow,
  hasDailyDigestPublishedToday,
  getTehranDateString,
  sendDailyDigestForUser,
} from '../tgcloud/lib/digest.js';

test('digest.js: getTopDigestPostsForUser selects top 8 posts ordered by importance DESC, then recency DESC', async () => {
  resetMockDb();

  const now = Math.floor(Date.now() / 1000);

  // Setup user
  await db.insert(users).values({
    id: 10,
    tgId: 1000,
    name: 'DigestTester',
    channelId: '@my_digest_chan',
  }).run();

  // Create 10 posts with varying importance and timestamps
  // P1: importance 5, older (now - 3000)
  // P2: importance 5, newer (now - 1000) -> should be first!
  // P3: importance 4, now - 500
  // P4: importance 3, now - 200
  // P5: importance 2, now - 100
  // P6: importance 1, now - 50
  // P7: importance 4, now - 600
  // P8: importance 5, now - 2000
  // P9: importance 1, now - 10
  // P10: older than 24h (now - 100000) -> must be excluded!
  // P11: status 'rejected' -> must be excluded!

  const testPosts = [
    { id: 1, userId: 10, originalTitle: 'Post 1', originalHash: 'h1', importance: 5, createdAt: now - 3000, status: 'published' },
    { id: 2, userId: 10, originalTitle: 'Post 2 (Top)', originalHash: 'h2', importance: 5, createdAt: now - 1000, status: 'published' },
    { id: 3, userId: 10, originalTitle: 'Post 3', originalHash: 'h3', importance: 4, createdAt: now - 500, status: 'published' },
    { id: 4, userId: 10, originalTitle: 'Post 4', originalHash: 'h4', importance: 3, createdAt: now - 200, status: 'draft' },
    { id: 5, userId: 10, originalTitle: 'Post 5', originalHash: 'h5', importance: 2, createdAt: now - 100, status: 'published' },
    { id: 6, userId: 10, originalTitle: 'Post 6', originalHash: 'h6', importance: 1, createdAt: now - 50, status: 'draft' },
    { id: 7, userId: 10, originalTitle: 'Post 7', originalHash: 'h7', importance: 4, createdAt: now - 600, status: 'published' },
    { id: 8, userId: 10, originalTitle: 'Post 8', originalHash: 'h8', importance: 5, createdAt: now - 2000, status: 'published' },
    { id: 9, userId: 10, originalTitle: 'Post 9', originalHash: 'h9', importance: 1, createdAt: now - 10, status: 'published' },
    { id: 10, userId: 10, originalTitle: 'Post 10 (Too Old)', originalHash: 'h10', importance: 5, createdAt: now - 100000, status: 'published' },
    { id: 11, userId: 10, originalTitle: 'Post 11 (Rejected)', originalHash: 'h11', importance: 5, createdAt: now - 100, status: 'rejected' },
  ];

  for (const p of testPosts) {
    await db.insert(posts).values(p).run();
  }

  const selected = await getTopDigestPostsForUser(10, 8);

  // Maximum 8 posts returned
  assert.strictEqual(selected.length, 8);

  // Too old and rejected posts must not be in selected
  assert.strictEqual(selected.some((p) => p.id === 10), false);
  assert.strictEqual(selected.some((p) => p.id === 11), false);

  // Ordering check: All importance 5 posts must come before importance 4
  const imp5Posts = selected.filter((p) => p.importance === 5);
  assert.strictEqual(imp5Posts.length, 3);
  // Among importance 5: Post 2 (now - 1000) > Post 8 (now - 2000) > Post 1 (now - 3000)
  assert.strictEqual(selected[0].id, 2);
  assert.strictEqual(selected[1].id, 8);
  assert.strictEqual(selected[2].id, 1);

  // Next: importance 4: Post 3 (now - 500) > Post 7 (now - 600)
  assert.strictEqual(selected[3].id, 3);
  assert.strictEqual(selected[4].id, 7);
});

test('digest.js: buildDailyDigestBulletin returns graceful empty message when no posts exist', () => {
  const user = { channelId: '@test_channel', footerText: '📢 @MyLeitner' };
  const emptyDigest = buildDailyDigestBulletin({ user, posts: [] });

  assert.strictEqual(emptyDigest.empty, true);
  assert.strictEqual(emptyDigest.count, 0);
  assert.ok(emptyDigest.html.includes('اخبار صبحگاهی'));
  assert.ok(emptyDigest.html.includes('خبر مهمی برای انتشار در بسته اخبار صبحگاهی ثبت نشده است'));
});

test('digest.js: buildDailyDigestBulletin builds formatted morning digest «🗞️ اخبار صبحگاهی» and respects showSourceLink', () => {
  const user = { channelId: '@tech_today', footerText: '📢 کانال خبر: @tech_today', showSourceLink: true };
  const fakePosts = [
    { aiTitle: 'رونمایی از محصول فضایی', aiSummary: 'یک شرکت فضایی نسل جدید راکت خود را پرتاب کرد.', sourceName: 'Zoomit', sourceUrl: 'https://zoomit.ir/space' },
    { aiTitle: 'رشد چشمگیر اقتصاد دیجیتال', aiSummary: 'گزارش سالانه اقتصاد دیجیتال منتشر شد.', sourceName: 'Digiato', sourceUrl: 'https://digiato.com/fintech' },
  ];

  const fixedDate = new Date('2026-10-31T03:30:00Z');
  const digest = buildDailyDigestBulletin({ user, posts: fakePosts, date: fixedDate });

  assert.strictEqual(digest.empty, false);
  assert.strictEqual(digest.count, 2);
  assert.ok(digest.html.includes('<b>🗞️ اخبار صبحگاهی</b>'));
  assert.ok(digest.html.includes('رونمایی از محصول فضایی'));
  assert.ok(digest.html.includes('رشد چشمگیر اقتصاد دیجیتال'));
  assert.ok(digest.html.includes('📢 کانال خبر: @tech_today'));
  assert.ok(digest.html.includes('مطالعه متن کامل در Zoomit'));

  // With showSourceLink: false, source links must be hidden
  const digestNoSource = buildDailyDigestBulletin({
    user: { ...user, showSourceLink: false },
    posts: fakePosts,
    date: fixedDate,
  });
  assert.strictEqual(digestNoSource.html.includes('مطالعه متن کامل'), false);
  assert.strictEqual(digestNoSource.html.includes('https://zoomit.ir/space'), false);
});

test('digest.js: shouldPublishDailyDigestNow allows 07:00-22:00 Tehran window and respects scheduleWindows', () => {
  // Case 1: No scheduleWindows -> true during 07:00 to 22:00 Tehran time, false before 07:00 and after 22:00
  const userNoSchedule = { scheduleWindows: null };
  const beforeSeven = new Date('2026-06-15T03:29:00Z'); // 06:59 Tehran -> false
  const exactSeven = new Date('2026-06-15T03:30:00Z');  // 07:00 Tehran -> true
  const morningDate = new Date('2026-06-15T05:30:00Z'); // 09:00 Tehran -> true
  const noonDate = new Date('2026-06-15T08:30:00Z');    // 12:00 Tehran -> true
  const afternoonDate = new Date('2026-06-15T12:30:00Z'); // 16:00 Tehran -> true
  const tenPmDate = new Date('2026-06-15T18:30:00Z');   // 22:00 Tehran -> true
  const afterTenPm = new Date('2026-06-15T18:31:00Z');  // 22:01 Tehran -> false
  const midnightDate = new Date('2026-06-15T21:00:00Z'); // 00:30 Tehran -> false

  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, beforeSeven), false);
  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, exactSeven), true);
  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, morningDate), true);
  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, noonDate), true);
  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, afternoonDate), true);
  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, tenPmDate), true);
  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, afterTenPm), false);
  assert.strictEqual(shouldPublishDailyDigestNow(userNoSchedule, midnightDate), false);

  // Case 2: User with multiple scheduleWindows (e.g. 09:00 and 18:00)
  // Daily digest publishes at the FIRST window of the day (09:00 Tehran)
  const userWithSchedule = { scheduleWindows: JSON.stringify(['09:00', '18:00']) };

  // 09:00 Tehran is 05:30 UTC
  const atFirstWindow = new Date('2026-06-15T05:30:00Z');
  assert.strictEqual(shouldPublishDailyDigestNow(userWithSchedule, atFirstWindow), true);

  // Outside first window (e.g. at 14:00 Tehran = 10:30 UTC)
  const outsideFirstWindow = new Date('2026-06-15T10:30:00Z');
  assert.strictEqual(shouldPublishDailyDigestNow(userWithSchedule, outsideFirstWindow), false);
});

test('digest.js: getTopDigestPostsForUser prioritizes 01:00-07:00 Tehran overnight posts and falls back to last 12h when <2', async () => {
  resetMockDb();

  await db.insert(users).values({
    id: 30,
    tgId: 3000,
    name: 'OvernightTester',
    channelId: '@overnight_chan',
  }).run();

  // Reference time: 2026-06-15 07:05 Tehran = 2026-06-15T03:35:00Z
  // Overnight window: 01:00 Tehran (2026-06-14T21:30:00Z) to 07:00 Tehran (2026-06-15T03:30:00Z)
  const refDate = new Date('2026-06-15T03:35:00Z');
  const at0200Tehran = Math.floor(Date.parse('2026-06-14T22:30:00Z') / 1000);
  const at0500Tehran = Math.floor(Date.parse('2026-06-15T01:30:00Z') / 1000);
  const at2300PrevDay = Math.floor(Date.parse('2026-06-14T19:30:00Z') / 1000); // within last 12h, outside 01:00-07:00

  await db.insert(posts).values({ id: 101, userId: 30, originalTitle: 'Overnight 1', originalHash: 'ov1', importance: 4, createdAt: at0200Tehran, status: 'draft' }).run();
  await db.insert(posts).values({ id: 102, userId: 30, originalTitle: 'Overnight 2', originalHash: 'ov2', importance: 5, createdAt: at0500Tehran, status: 'draft' }).run();
  await db.insert(posts).values({ id: 103, userId: 30, originalTitle: 'Evening High', originalHash: 'ev1', importance: 5, createdAt: at2300PrevDay, status: 'published' }).run();

  // Since >= 2 overnight posts exist, ONLY overnight posts are selected
  const selected = await getTopDigestPostsForUser(30, 8, null, refDate);
  assert.strictEqual(selected.length, 2);
  assert.strictEqual(selected[0].id, 102);
  assert.strictEqual(selected[1].id, 101);
});

test('digest.js: sendDailyDigestForUser marks included draft posts as published when sent to channel', async () => {
  resetMockDb();

  const now = Math.floor(Date.now() / 1000);
  await db.insert(users).values({
    id: 40,
    tgId: 4000,
    name: 'PublishDigestTester',
    channelId: '@digest_pub_chan',
  }).run();

  await db.insert(posts).values({
    id: 201,
    userId: 40,
    sourceName: 'OpenAI News',
    sourceUrl: 'https://openai.com/news/1',
    originalTitle: 'Overnight Draft 1',
    originalHash: 'od1',
    aiTitle: 'خبر شبانه اول',
    aiSummary: 'خلاصه خبر شبانه اول',
    importance: 4,
    createdAt: now - 1200,
    status: 'draft',
  }).run();

  await db.insert(posts).values({
    id: 202,
    userId: 40,
    sourceName: 'TechCrunch',
    sourceUrl: 'https://techcrunch.com/2',
    originalTitle: 'Overnight Draft 2',
    originalHash: 'od2',
    aiTitle: 'خبر شبانه دوم',
    aiSummary: 'خلاصه خبر شبانه دوم',
    importance: 5,
    createdAt: now - 600,
    status: 'draft',
  }).run();

  const res = await sendDailyDigestForUser(40, null, true);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.published, true);
  assert.strictEqual(res.count, 2);

  // Verify included drafts were marked published
  const allPosts = await db.select().from(posts).all();
  const p201 = allPosts.find((p) => p.id === 201);
  const p202 = allPosts.find((p) => p.id === 202);
  assert.strictEqual(p201.status, 'published');
  assert.strictEqual(p202.status, 'published');
  assert.ok(p201.publishedMessageId);
  assert.ok(p202.publishedMessageId);
});

test('digest.js: hasDailyDigestPublishedToday correctly identifies already-published daily digests', async () => {
  resetMockDb();

  const userId = 25;
  await db.insert(users).values({
    id: userId,
    tgId: 2500,
    name: 'DigestTester2',
    channelId: '@my_test_chan',
  }).run();

  const dateStr = getTehranDateString();
  assert.strictEqual(await hasDailyDigestPublishedToday(userId), false);

  // Record a published digest
  await db.insert(posts).values({
    userId,
    sourceName: 'newspaper',
    originalTitle: 'روزنامه صبحگاهی',
    originalHash: `digest_${userId}_${dateStr}`,
    status: 'published',
    publishedAt: Math.floor(Date.now() / 1000),
  }).run();

  assert.strictEqual(await hasDailyDigestPublishedToday(userId), true);
});
