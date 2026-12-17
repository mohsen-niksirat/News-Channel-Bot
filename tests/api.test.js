import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { db, resetMockDb } from 'sdk';
import { users, posts, aiKeys, sources, tokenUsage } from 'schema';
import apiHandler, {
  validateApiAuth,
  setBotTokenForTests,
  computeSignedToken,
} from '../tgcloud/endpoints/api.js';
import addSourcesHandler from '../tgcloud/endpoints/add_sources.js';
import { ADMIN_ID } from '../tgcloud/lib/db.js';
import { buildMiniAppUrl } from '../tgcloud/lib/keyboards.js';
import { hashString } from '../tgcloud/lib/harvester.js';

const TEST_BOT_TOKEN = '123456789:ABCdefGHIjklMNOpqrsTUVwxyz_TEST_TOKEN';

test('api.js: validateApiAuth handles cryptographic HMAC initData, HMAC tokens, and rejects forged requests', () => {
  setBotTokenForTests(TEST_BOT_TOKEN);
  const uid = 12345678;

  // 1. Unauthenticated request without token/initData
  const unauth = validateApiAuth({ action: 'draft/action', id: 1 }, {});
  assert.strictEqual(unauth.authenticated, false);
  assert.strictEqual(unauth.userId, null);

  // 2. Forged initData (wrong hash) -> Rejected
  const forgedInitData = `auth_date=1700000000&query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=${encodeURIComponent(JSON.stringify({ id: uid, first_name: 'Tester' }))}&hash=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef`;
  const authWithForgedInit = validateApiAuth({ initData: forgedInitData }, {});
  assert.strictEqual(authWithForgedInit.authenticated, false);

  // 3. Correctly HMAC-signed initData -> Accepted
  const userJson = JSON.stringify({ id: uid, first_name: 'Tester' });
  const dataCheckString = `auth_date=1700000000\nquery_id=AAHdF6IQAAAAAN0XohDhrOrc\nuser=${userJson}`;
  const secretKey = createHmac('sha256', 'WebAppData').update(TEST_BOT_TOKEN).digest();
  const validHash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  const validInitData = `auth_date=1700000000&query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=${encodeURIComponent(userJson)}&hash=${validHash}`;

  const authWithValidInit = validateApiAuth({ initData: validInitData }, {});
  assert.strictEqual(authWithValidInit.authenticated, true);
  assert.strictEqual(authWithValidInit.userId, uid);
  assert.strictEqual(authWithValidInit.source, 'raw_init_data');

  // 4. Forged old-style unkeyed hashString token -> Rejected
  const oldStyleForgedToken = `${uid}:${hashString(`newsstudio_auth_${uid}`)}`;
  const authWithOldToken = validateApiAuth({ token: oldStyleForgedToken }, {});
  assert.strictEqual(authWithOldToken.authenticated, false);

  // 5. Correctly HMAC-SHA256 signed token -> Accepted
  const validHmacToken = computeSignedToken(uid, TEST_BOT_TOKEN);
  const authWithValidToken = validateApiAuth({ token: validHmacToken }, {});
  assert.strictEqual(authWithValidToken.authenticated, true);
  assert.strictEqual(authWithValidToken.userId, uid);
  assert.strictEqual(authWithValidToken.source, 'signed_token');

  // 6. Invalid token signature -> Rejected
  const badHmacToken = `${uid}:${'f'.repeat(64)}`;
  const authWithBadToken = validateApiAuth({ token: badHmacToken }, {});
  assert.strictEqual(authWithBadToken.authenticated, false);

  // 7. Read-only fallback for Mini App dashboard load
  const readOnlyAuth = validateApiAuth({ action: 'overview', userId: uid }, {});
  assert.strictEqual(readOnlyAuth.authenticated, false); // bare uid is no longer trusted
});

function signInit(userId) {
  const userJson = JSON.stringify({ id: userId, first_name: 'U' });
  const dcs = `auth_date=1700000000\nquery_id=Q\nuser=${userJson}`;
  const sk = createHmac('sha256', 'WebAppData').update(TEST_BOT_TOKEN).digest();
  const h = createHmac('sha256', sk).update(dcs).digest('hex');
  return `auth_date=1700000000&query_id=Q&user=${encodeURIComponent(userJson)}&hash=${h}`;
}

test('identity: initData of user B never yields user A, mismatching uid/token rejected', () => {
  setBotTokenForTests(TEST_BOT_TOKEN);
  const a = ADMIN_ID;
  const b = 777000111;
  const ok = validateApiAuth({ initData: signInit(b) }, {});
  assert.strictEqual(ok.userId, b);
  const withAdminUid = validateApiAuth({ initData: signInit(b), userId: a }, {});
  assert.strictEqual(withAdminUid.authenticated, false);
  const withAdminToken = validateApiAuth({ initData: signInit(b), token: computeSignedToken(a, TEST_BOT_TOKEN) }, {});
  assert.strictEqual(withAdminToken.authenticated, false);
});

test('identity: user B (never started) gets empty data, not admin data', async () => {
  setBotTokenForTests(TEST_BOT_TOKEN);
  resetMockDb();
  await db.insert(users).values({ tgId: ADMIN_ID, name: 'Admin', channelId: '@admin_chan' });
  const res = await apiHandler({ action: 'get_data', initData: signInit(777000111) }, {});
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.user.tgId, 777000111);
  assert.strictEqual(res.user.channelId, '');
  assert.deepStrictEqual(res.keys, []);
  assert.deepStrictEqual(res.sources, []);
});

test('keyboards: buildMiniAppUrl() without id embeds no uid/token', () => {
  const bare = buildMiniAppUrl();
  assert.ok(!bare.includes('uid=') && !bare.includes('token='));
  assert.ok(!buildMiniAppUrl(0).includes('uid='));
  assert.ok(buildMiniAppUrl(777000111, TEST_BOT_TOKEN).includes('uid=777000111'));
});

test('api.js: endpoint overview, drafts, and keys/sources return structured data', async () => {
  resetMockDb();
  setBotTokenForTests(TEST_BOT_TOKEN);
  const testUid = 88889999;
  const token = computeSignedToken(testUid, TEST_BOT_TOKEN);

  // Insert user
  await db.insert(users).values({
    id: 1,
    tgId: testUid,
    name: 'DashboardUser',
    channelId: '@my_test_channel',
    footerText: '📢 @my_test_channel',
    autoPublish: false,
    toneProfile: 'analytical',
  }).run();

  // Insert an AI key
  await db.insert(aiKeys).values({
    id: 1,
    userId: 1,
    provider: 'gemini',
    apiKey: 'AIzaSyFakeKeyForTest1234567890',
    label: 'Primary Gemini',
    status: 'active',
  }).run();

  // Insert a source
  await db.insert(sources).values({
    id: 1,
    userId: 1,
    name: 'TechCrunch',
    type: 'rss',
    urlOrHandle: 'https://techcrunch.com/feed/',
    categories: '["tech","ai"]',
    enabled: true,
  }).run();

  // Insert posts: 1 draft, 1 published today
  const now = Math.floor(Date.now() / 1000);
  await db.insert(posts).values({
    id: 101,
    userId: 1,
    sourceName: 'TechCrunch',
    sourceUrl: 'https://techcrunch.com/post-1',
    originalTitle: 'Draft Article',
    originalHash: 'hash101',
    aiTitle: 'عنوان پیش‌نویس',
    aiSummary: 'خلاصه تست پیش‌نویس برای داشبورد',
    formattedHtml: '🔹 <b>عنوان پیش‌نویس</b>\nخلاصه',
    status: 'draft',
    createdAt: now,
    importance: 4,
    category: 'tech',
  }).run();

  await db.insert(posts).values({
    id: 102,
    userId: 1,
    sourceName: 'TechCrunch',
    sourceUrl: 'https://techcrunch.com/post-2',
    originalTitle: 'Published Article',
    originalHash: 'hash102',
    aiTitle: 'پست منتشر شده',
    aiSummary: 'خلاصه پست منتشر شده',
    status: 'published',
    createdAt: now,
    importance: 5,
    category: 'ai',
  }).run();

  // Test action: 'overview'
  const overviewRes = await apiHandler({ action: 'overview', token }, {});
  assert.strictEqual(overviewRes.ok, true);
  assert.strictEqual(overviewRes.stats.draftsCount, 1);
  assert.strictEqual(overviewRes.stats.publishedToday, 1);
  assert.strictEqual(overviewRes.stats.channelId, '@my_test_channel');
  assert.strictEqual(overviewRes.stats.toneProfile, 'analytical');
  assert.strictEqual(overviewRes.stats.keysHealth.active, 1);
  assert.strictEqual(overviewRes.stats.keysHealth.total, 1);

  // Test action: 'drafts'
  const draftsRes = await apiHandler({ action: 'drafts', token }, {});
  assert.strictEqual(draftsRes.ok, true);
  assert.strictEqual(draftsRes.drafts.length, 1);
  assert.strictEqual(draftsRes.drafts[0].id, 101);
  assert.strictEqual(draftsRes.drafts[0].title, 'عنوان پیش‌نویس');
  assert.strictEqual(draftsRes.drafts[0].importance, 4);
  assert.strictEqual(draftsRes.drafts[0].category, 'tech');

  // Test action: 'keys/sources'
  const keysSourcesRes = await apiHandler({ action: 'keys/sources', token }, {});
  assert.strictEqual(keysSourcesRes.ok, true);
  assert.strictEqual(keysSourcesRes.keys.length, 1);
  // Masked key must hide full secret
  assert.match(keysSourcesRes.keys[0].maskedKey, /\.\.\./);
  assert.strictEqual(keysSourcesRes.sources.length, 1);
  assert.strictEqual(keysSourcesRes.sources[0].name, 'TechCrunch');
});

test('api.js: action draft/action handles publish, reject, and edit with auth gate', async () => {
  resetMockDb();
  setBotTokenForTests(TEST_BOT_TOKEN);
  const testUid = 77778888;
  const token = computeSignedToken(testUid, TEST_BOT_TOKEN);

  await db.insert(users).values({
    id: 2,
    tgId: testUid,
    name: 'ActionTester',
    channelId: '@action_channel',
    footerText: '📢 @action_channel',
    autoPublish: false,
  }).run();

  const now = Math.floor(Date.now() / 1000);
  await db.insert(posts).values({
    id: 201,
    userId: 2,
    sourceName: 'The Verge',
    sourceUrl: 'https://theverge.com/item-201',
    originalTitle: 'Item to publish',
    originalHash: 'hash201',
    aiTitle: 'تیتر اولیه',
    aiSummary: 'متن خلاصه اولیه',
    formattedHtml: '🔹 <b>تیتر اولیه</b>\nمتن خلاصه اولیه',
    status: 'draft',
    createdAt: now,
  }).run();

  // 1. Unauthenticated draft/action is rejected with status 401
  const unauthRes = await apiHandler({ action: 'draft/action', id: 201, actionType: 'publish' }, {});
  assert.strictEqual(unauthRes.ok, false);
  assert.strictEqual(unauthRes.status, 401);

  // 2. Edit draft title and summary
  const editRes = await apiHandler({
    action: 'draft/action',
    actionType: 'edit',
    id: 201,
    title: 'تیتر ویرایش شده',
    summary: 'متن خلاصه بازنویسی شده',
    token,
  }, {});
  assert.strictEqual(editRes.ok, true);
  assert.strictEqual(editRes.action, 'edit');

  const editedPost = await db.select().from(posts).where((p) => p.id === 201).get();
  assert.strictEqual(editedPost.aiTitle, 'تیتر ویرایش شده');
  assert.strictEqual(editedPost.aiSummary, 'متن خلاصه بازنویسی شده');

  // 3. Publish draft
  const pubRes = await apiHandler({
    action: 'draft/action',
    actionType: 'publish',
    id: 201,
    token,
  }, {});
  assert.strictEqual(pubRes.ok, true);
  assert.strictEqual(pubRes.action, 'publish');

  const publishedPost = await db.select().from(posts).where((p) => p.id === 201).get();
  assert.strictEqual(publishedPost.status, 'published');

  // 4. Reject another draft
  await db.insert(posts).values({
    id: 202,
    userId: 2,
    sourceName: 'The Verge',
    sourceUrl: 'https://theverge.com/item-202',
    originalTitle: 'Item to reject',
    originalHash: 'hash202',
    aiTitle: 'تیتر رد شونده',
    aiSummary: 'خلاصه',
    status: 'draft',
    createdAt: now,
  }).run();

  const rejRes = await apiHandler({
    action: 'draft/action',
    actionType: 'reject',
    id: 202,
    token,
  }, {});
  assert.strictEqual(rejRes.ok, true);
  assert.strictEqual(rejRes.action, 'reject');

  const rejectedPost = await db.select().from(posts).where((p) => p.id === 202).get();
  assert.strictEqual(rejectedPost.status, 'rejected');
});

test('add_sources.js: requires authentication and restricts access strictly to admin', async () => {
  resetMockDb();
  setBotTokenForTests(TEST_BOT_TOKEN);

  // 1. Unauthenticated request -> 401 unauthorized
  const unauthRes = await addSourcesHandler({}, {});
  assert.strictEqual(unauthRes.ok, false);
  assert.strictEqual(unauthRes.status, 401);
  assert.strictEqual(unauthRes.error, 'unauthorized');

  // 2. Authenticated non-admin request -> 403 forbidden
  const nonAdminUid = 999111222;
  const nonAdminToken = computeSignedToken(nonAdminUid, TEST_BOT_TOKEN);
  const nonAdminRes = await addSourcesHandler({ token: nonAdminToken }, {});
  assert.strictEqual(nonAdminRes.ok, false);
  assert.strictEqual(nonAdminRes.status, 403);
  assert.strictEqual(nonAdminRes.error, 'forbidden');

  // 3. Authenticated admin request -> succeeds
  const adminToken = computeSignedToken(ADMIN_ID, TEST_BOT_TOKEN);
  // Ensure admin user exists in stub db
  await db.insert(users).values({
    id: 99,
    tgId: ADMIN_ID,
    name: 'AdminUser',
    channelId: '@admin_channel',
  }).run();

  const customSources = [
    {
      name: 'Custom Test Tech',
      type: 'rss',
      urlOrHandle: 'https://example.com/rss',
      lang: 'en',
      category: 'tech',
    },
  ];

  const adminRes = await addSourcesHandler({ token: adminToken, sources: customSources }, {});
  assert.strictEqual(adminRes.ok, true);
  assert.strictEqual(adminRes.count, 1);
  assert.strictEqual(adminRes.results[0].ok, true);
  assert.strictEqual(adminRes.results[0].name, 'Custom Test Tech');

  // Verify in db
  const insertedSources = await db.select().from(sources).where((s) => s.userId === 99).all();
  assert.strictEqual(insertedSources.length, 1);
  assert.strictEqual(insertedSources[0].name, 'Custom Test Tech');
});
