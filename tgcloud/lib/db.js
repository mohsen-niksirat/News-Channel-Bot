import { db } from 'sdk';
import { eq, and, or, desc, asc, gte, sql } from 'sdk/db';
import { users, sources, customProviders, aiKeys, tokenUsage, posts } from 'schema';
import { calculateTokenCost, formatCostUsd, PRICING_DISCLAIMER, PRICING_LAST_UPDATED } from 'lib/pricing';

export const ADMIN_ID = 65807806; // Mohsen Niksirat

export const DEFAULT_SOURCE_CATEGORIES = JSON.stringify([
  'tech', 'economy', 'sport', 'world', 'social', 'culture', 'science', 'other'
]);

export const DEFAULT_GLOBAL_SOURCES = [
  { name: 'Zoomit', type: 'rss', urlOrHandle: 'https://zoomit.ir/feed/', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'TechCrunch', type: 'rss', urlOrHandle: 'https://techcrunch.com/feed/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'TechCrunch AI', type: 'rss', urlOrHandle: 'https://techcrunch.com/category/artificial-intelligence/feed/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'The Verge', type: 'rss', urlOrHandle: 'https://www.theverge.com/rss/index.xml', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'OpenAI News', type: 'rss', urlOrHandle: 'https://openai.com/news/rss.xml', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Google AI Blog', type: 'rss', urlOrHandle: 'https://blog.google/technology/ai/rss/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Hugging Face Blog', type: 'rss', urlOrHandle: 'https://huggingface.co/blog/feed.xml', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'MarkTechPost (AI Models)', type: 'rss', urlOrHandle: 'https://www.marktechpost.com/feed/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'The Decoder (AI)', type: 'rss', urlOrHandle: 'https://the-decoder.com/feed/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'VentureBeat AI', type: 'rss', urlOrHandle: 'https://venturebeat.com/category/ai/feed/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'MIT Technology Review (AI)', type: 'rss', urlOrHandle: 'https://www.technologyreview.com/topic/artificial-intelligence/feed', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Ars Technica', type: 'rss', urlOrHandle: 'https://feeds.arstechnica.com/arstechnica/index', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Google DeepMind', type: 'rss', urlOrHandle: 'https://deepmind.google/blog/rss.xml', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'NVIDIA Blog', type: 'rss', urlOrHandle: 'https://blogs.nvidia.com/feed/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'GitHub Blog', type: 'rss', urlOrHandle: 'https://github.blog/feed/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Cloudflare Blog', type: 'rss', urlOrHandle: 'https://blog.cloudflare.com/rss/', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'MIT News AI', type: 'rss', urlOrHandle: 'https://news.mit.edu/topic/mitartificial-intelligence2-rss.xml', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'IEEE Spectrum AI', type: 'rss', urlOrHandle: 'https://spectrum.ieee.org/feeds/topic/artificial-intelligence.rss', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Vercel Blog', type: 'rss', urlOrHandle: 'https://vercel.com/atom', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'GadgetNews', type: 'rss', urlOrHandle: 'https://gadgetnews.net/feed/', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: '@AiNewsChannel', type: 'telegram', urlOrHandle: '@AiNewsChannel', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: '@rss_ai_ir', type: 'telegram', urlOrHandle: '@rss_ai_ir', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  // Curated Persian Tech/AI Telegram Channels (from tgexplorer)
  { name: 'دیجیاتو', type: 'telegram', urlOrHandle: '@digiato', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'تکنولایف', type: 'telegram', urlOrHandle: '@technolife', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'گجت نیوز', type: 'telegram', urlOrHandle: '@gadgetnews', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'هوش مصنوعی | AI', type: 'telegram', urlOrHandle: '@AI_University', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'ArchiveTel', type: 'telegram', urlOrHandle: '@ArchiveTell', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'هوش مصنوعی | یادگیری ماشین | علم داده', type: 'telegram', urlOrHandle: '@ai_tv', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'APPXA', type: 'telegram', urlOrHandle: '@appxa', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'هوش مصنوعی و تکنولوژی | آیدین داریان', type: 'telegram', urlOrHandle: '@brandUpp', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'DevTwitter | توییت برنامه نویسی', type: 'telegram', urlOrHandle: '@devtwitter', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'هوش نو | AI', type: 'telegram', urlOrHandle: '@hoosheno_com', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'آقای هوش مصنوعی', type: 'telegram', urlOrHandle: '@mraiir', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'اتومیشن و هوش مصنوعی (n8n)', type: 'telegram', urlOrHandle: '@n8n_files', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'One-api.ir | وان سرویس', type: 'telegram', urlOrHandle: '@one_apis', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'روید بِست | تکنولوژی و هوش مصنوعی', type: 'telegram', urlOrHandle: '@roidbest', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'یک برنامه نویس تنبل', type: 'telegram', urlOrHandle: '@theraymonddev', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'AI for free', type: 'telegram', urlOrHandle: '@ai4free', lang: 'fa', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  // Curated English Tech/AI/Science Telegram Channels (from tgexplorer)
  { name: 'GitHub Community', type: 'telegram', urlOrHandle: '@github', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'JavaScript', type: 'telegram', urlOrHandle: '@javascript', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Google', type: 'telegram', urlOrHandle: '@google', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Microsoft', type: 'telegram', urlOrHandle: '@microsoft', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Tech News', type: 'telegram', urlOrHandle: '@technews', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'SpaceX', type: 'telegram', urlOrHandle: '@spacex', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Science', type: 'telegram', urlOrHandle: '@science', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Nature', type: 'telegram', urlOrHandle: '@nature', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Astronomy', type: 'telegram', urlOrHandle: '@astronomy', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Physics', type: 'telegram', urlOrHandle: '@physics', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Biology', type: 'telegram', urlOrHandle: '@biology', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Chemistry', type: 'telegram', urlOrHandle: '@chemistry', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Lex Fridman', type: 'telegram', urlOrHandle: '@lexfridman', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'The Verge (TG)', type: 'telegram', urlOrHandle: '@verge', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Quanta Magazine', type: 'telegram', urlOrHandle: '@quantamag', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Scientific American', type: 'telegram', urlOrHandle: '@scientificamerican', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Rocket Lab', type: 'telegram', urlOrHandle: '@rocketlab', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Hugging Face (TG)', type: 'telegram', urlOrHandle: '@huggingface', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Go (Golang)', type: 'telegram', urlOrHandle: '@golang', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Figma', type: 'telegram', urlOrHandle: '@figma', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Gizmodo', type: 'telegram', urlOrHandle: '@gizmodo', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'NASA APOD', type: 'telegram', urlOrHandle: '@nasa_apod', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Telegram Tips', type: 'telegram', urlOrHandle: '@telegramtips', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Pavel Durov', type: 'telegram', urlOrHandle: '@durov', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Telegram News', type: 'telegram', urlOrHandle: '@telegram', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'StackOverflow', type: 'telegram', urlOrHandle: '@stackoverflow', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Linux Foundation', type: 'telegram', urlOrHandle: '@linuxfoundation', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Xiaomi Global News', type: 'telegram', urlOrHandle: '@xiaomi', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Qualcomm', type: 'telegram', urlOrHandle: '@qualcomm', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Unfiltered AI (ISRA)', type: 'telegram', urlOrHandle: '@AiwithISRA', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'AI Tools & Prompts', type: 'telegram', urlOrHandle: '@Best_AI_tools', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Daily Writeups', type: 'telegram', urlOrHandle: '@Daily_Writeups', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'DevZoneX', type: 'telegram', urlOrHandle: '@DevZoneX_channel', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'DevsDoCode', type: 'telegram', urlOrHandle: '@DevsDoCode', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Ethio Coders', type: 'telegram', urlOrHandle: '@Ethio_Coders_channel', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Programmer', type: 'telegram', urlOrHandle: '@Freelancer', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'AI Agents', type: 'telegram', urlOrHandle: '@GPT3_Demos', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'NeuralZone | AI Apps', type: 'telegram', urlOrHandle: '@NeuralZone', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Prompt | AI News', type: 'telegram', urlOrHandle: '@Prompt', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'APMIX.AI', type: 'telegram', urlOrHandle: '@apmix_ai', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Artificial Intelligence', type: 'telegram', urlOrHandle: '@artificial_intelligence_in', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Code Stars', type: 'telegram', urlOrHandle: '@code_stars', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Curious Scan', type: 'telegram', urlOrHandle: '@curiousscan', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Generative AI', type: 'telegram', urlOrHandle: '@generativeai_gpt', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'GitHub Repos', type: 'telegram', urlOrHandle: '@github_repos', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Developer Hub', type: 'telegram', urlOrHandle: '@merntech', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'haxshadow', type: 'telegram', urlOrHandle: '@mr0rh', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Mr ChatGPT', type: 'telegram', urlOrHandle: '@mrchatgpt_ir', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Programming Resources', type: 'telegram', urlOrHandle: '@pythony', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'WABetaInfo', type: 'telegram', urlOrHandle: '@wabetainfo', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
  { name: 'Telegram Contests', type: 'telegram', urlOrHandle: '@contest', lang: 'en', category: 'tech', categories: DEFAULT_SOURCE_CATEGORIES },
];

export async function getOrCreateUser(tgUser) {
  let user = await db.select().from(users).where(eq(users.tgId, tgUser.id)).get();
  if (user) {
    return { user, isNew: false };
  }

  const [created] = await db
    .insert(users)
    .values({
      tgId: tgUser.id,
      name: tgUser.first_name || '',
      username: tgUser.username || '',
      state: 'idle',
      channelId: null,
      footerText: null,
      routingPolicy: 'fallback',
    })
    .returning()
    .run();

  // Populate default sources for new user
  for (const s of DEFAULT_GLOBAL_SOURCES) {
    await db.insert(sources).values({
      userId: created.id,
      name: s.name,
      type: s.type,
      urlOrHandle: s.urlOrHandle,
      lang: s.lang,
      category: s.category,
      categories: s.categories || DEFAULT_SOURCE_CATEGORIES,
      enabled: true,
    }).run();
  }

  return { user: created, isNew: true };
}

export async function getUser(tgIdOrId) {
  if (!tgIdOrId) return null;
  const num = parseInt(tgIdOrId, 10);
  if (!num) return null;
  if (num > 10000) {
    return await db.select().from(users).where(eq(users.tgId, num)).get();
  }
  let user = await db.select().from(users).where(eq(users.id, num)).get();
  if (!user) {
    user = await db.select().from(users).where(eq(users.tgId, num)).get();
  }
  return user || null;
}

export async function updateUser(tgId, patch) {
  await db.update(users).set(patch).where(eq(users.tgId, tgId)).run();
  return getUser(tgId);
}

export async function setUserState(tgId, state, stateData = null) {
  const patch = { state };
  if (stateData !== undefined) {
    patch.stateData = stateData ? JSON.stringify(stateData) : null;
  }
  await db.update(users).set(patch).where(eq(users.tgId, tgId)).run();
}

// ---------------- Sources ----------------
export async function getUserSources(userId) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  return await db
    .select()
    .from(sources)
    .where(or(eq(sources.userId, userId), eq(sources.userId, targetId)))
    .orderBy(sources.id)
    .all();
}

export async function addSource(userId, { name, type, urlOrHandle, lang = 'fa', category = 'general' }) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const [created] = await db
    .insert(sources)
    .values({
      userId: targetId,
      name,
      type,
      urlOrHandle,
      lang,
      category,
      enabled: true,
    })
    .returning()
    .run();
  return created;
}

export async function toggleSource(sourceId, userId) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const row = await db.select().from(sources).where(and(eq(sources.id, sourceId), or(eq(sources.userId, userId), eq(sources.userId, targetId)))).get();
  if (!row) return null;
  const newEnabled = !row.enabled;
  await db.update(sources).set({ enabled: newEnabled }).where(eq(sources.id, sourceId)).run();
  return newEnabled;
}

export async function deleteSource(sourceId, userId) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  await db.delete(sources).where(and(eq(sources.id, sourceId), or(eq(sources.userId, userId), eq(sources.userId, targetId)))).run();
}

export async function getSourceById(sourceId) {
  return await db.select().from(sources).where(eq(sources.id, sourceId)).get();
}

export async function updateSourceCategories(sourceId, categories) {
  const jsonStr = typeof categories === 'string' ? categories : JSON.stringify(categories);
  await db.update(sources).set({ categories: jsonStr }).where(eq(sources.id, sourceId)).run();
  return getSourceById(sourceId);
}

export async function updateSourceLastScanned(sourceId, timestamp = null) {
  if (!sourceId) return;
  const ts = timestamp || Math.floor(Date.now() / 1000);
  await db.update(sources).set({ lastScannedAt: ts }).where(eq(sources.id, sourceId)).run().catch(() => {});
}

export async function updateUserScheduleWindows(tgId, scheduleWindows) {
  const jsonStr = Array.isArray(scheduleWindows)
    ? (scheduleWindows.length > 0 ? JSON.stringify(scheduleWindows) : null)
    : (scheduleWindows || null);
  await db.update(users).set({ scheduleWindows: jsonStr }).where(eq(users.tgId, tgId)).run();
  return getUser(tgId);
}

// ---------------- Custom Providers ----------------
export async function getCustomProviders(userId) {
  if (!userId) return [];
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  return await db
    .select()
    .from(customProviders)
    .where(or(eq(customProviders.userId, userId), eq(customProviders.userId, targetId)))
    .orderBy(customProviders.id)
    .all();
}

export async function getCustomProviderById(id) {
  return await db.select().from(customProviders).where(eq(customProviders.id, id)).get();
}

export async function getCustomProviderBySlug(slug, userId = null) {
  if (userId) {
    return await db.select().from(customProviders).where(and(eq(customProviders.slug, slug), eq(customProviders.userId, userId))).get();
  }
  return await db.select().from(customProviders).where(eq(customProviders.slug, slug)).get();
}

export async function addCustomProvider(userId, { name, baseUrl, defaultModel = null, models = [] }) {
  const slug = `c_${Date.now()}`;
  const [created] = await db
    .insert(customProviders)
    .values({
      userId,
      name,
      slug,
      baseUrl: baseUrl.replace(/\/+$/, ''),
      defaultModel: defaultModel || (models[0] || 'default'),
      models: JSON.stringify(models),
    })
    .returning()
    .run();
  return created;
}

export async function updateCustomProviderModels(id, models, userId = null) {
  const conditions = [eq(customProviders.id, id)];
  if (userId) conditions.push(eq(customProviders.userId, userId));
  await db.update(customProviders).set({
    models: JSON.stringify(models),
    defaultModel: models[0] || null,
  }).where(and(...conditions)).run();
}

export async function deleteCustomProvider(id, userId) {
  const p = await db.select().from(customProviders).where(and(eq(customProviders.id, id), eq(customProviders.userId, userId))).get();
  if (p) {
    await db.delete(aiKeys).where(and(eq(aiKeys.provider, p.slug), eq(aiKeys.userId, userId))).run();
    await db.delete(customProviders).where(and(eq(customProviders.id, id), eq(customProviders.userId, userId))).run();
  }
}

// ---------------- AI Keys & Priority ----------------
export async function addAiKey({ userId = null, provider, apiKey, label, baseUrl = null }) {
  const query = db
    .select({ sortOrder: aiKeys.sortOrder })
    .from(aiKeys);

  const lastKey = userId
    ? await query.where(eq(aiKeys.userId, userId)).orderBy(desc(aiKeys.sortOrder)).limit(1).get()
    : await query.orderBy(desc(aiKeys.sortOrder)).limit(1).get();

  const nextOrder = (lastKey?.sortOrder || 0) + 1;

  const [created] = await db
    .insert(aiKeys)
    .values({
      userId,
      provider,
      apiKey,
      label: label || `${provider.toUpperCase()} Key`,
      baseUrl,
      status: 'active',
      sortOrder: nextOrder,
    })
    .returning()
    .run();
  return created;
}

export async function getAiKeys(userId) {
  if (!userId) return [];
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  return await db
    .select()
    .from(aiKeys)
    .where(or(eq(aiKeys.userId, userId), eq(aiKeys.userId, targetId)))
    .orderBy(asc(aiKeys.sortOrder), asc(aiKeys.id))
    .all();
}

export async function deleteAiKey(keyId, userId) {
  if (!userId || !keyId) return;
  await db.delete(aiKeys).where(and(eq(aiKeys.id, keyId), eq(aiKeys.userId, userId))).run();
}

export async function moveAiKeyPriority(keyId, direction, userId) {
  if (!userId || !keyId) return;
  const all = await getAiKeys(userId);
  const idx = all.findIndex((k) => k.id === keyId);
  if (idx === -1) return;

  if (direction === 'up' && idx > 0) {
    const prev = all[idx - 1];
    const curr = all[idx];
    const prevOrder = prev.sortOrder !== undefined ? prev.sortOrder : (idx - 1);
    const currOrder = curr.sortOrder !== undefined ? curr.sortOrder : idx;
    const targetOrder = prevOrder <= currOrder ? prevOrder - 1 : prevOrder;
    await db.update(aiKeys).set({ sortOrder: targetOrder }).where(and(eq(aiKeys.id, curr.id), eq(aiKeys.userId, userId))).run();
    await db.update(aiKeys).set({ sortOrder: currOrder + 1 }).where(and(eq(aiKeys.id, prev.id), eq(aiKeys.userId, userId))).run();
  } else if (direction === 'down' && idx < all.length - 1) {
    const next = all[idx + 1];
    const curr = all[idx];
    const nextOrder = next.sortOrder !== undefined ? next.sortOrder : (idx + 1);
    const currOrder = curr.sortOrder !== undefined ? curr.sortOrder : idx;
    const targetOrder = nextOrder >= currOrder ? nextOrder + 1 : nextOrder;
    await db.update(aiKeys).set({ sortOrder: targetOrder }).where(and(eq(aiKeys.id, curr.id), eq(aiKeys.userId, userId))).run();
    await db.update(aiKeys).set({ sortOrder: currOrder - 1 }).where(and(eq(aiKeys.id, next.id), eq(aiKeys.userId, userId))).run();
  }
}

// ---------------- Token Usage Analytics ----------------
export async function recordTokenUsage({
  userId,
  keyId = null,
  provider,
  model = null,
  promptTokens = 0,
  completionTokens = 0,
  action = 'news_rewrite',
}) {
  const total = (promptTokens || 0) + (completionTokens || 0);
  await db.insert(tokenUsage).values({
    userId,
    keyId,
    provider,
    model,
    promptTokens,
    completionTokens,
    totalTokens: total,
    action,
  }).run();

  if (keyId && total > 0) {
    await db.update(aiKeys).set({
      totalTokens: sql`COALESCE(total_tokens, 0) + ${total}`,
    }).where(eq(aiKeys.id, keyId)).run();
  }
}

export async function getTokenUsageStats(userId) {
  if (!userId) {
    return {
      today: { total: 0, prompt: 0, completion: 0 },
      week: 0,
      month: 0,
      allTime: 0,
      byProvider: {},
      providerCosts: {},
      cost: {
        today: 0,
        todayFormatted: '$0.00',
        week: 0,
        weekFormatted: '$0.00',
        month: 0,
        monthFormatted: '$0.00',
        allTime: 0,
        allTimeFormatted: '$0.00',
        disclaimer: PRICING_DISCLAIMER,
        lastUpdated: PRICING_LAST_UPDATED,
      },
    };
  }
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const now = Math.floor(Date.now() / 1000);
  const dayStart = now - (now % 86400); // Today midnight
  const weekAgo = now - 7 * 86400;
  const monthAgo = now - 30 * 86400;

  const all = await db
    .select()
    .from(tokenUsage)
    .where(or(eq(tokenUsage.userId, userId), eq(tokenUsage.userId, targetId)))
    .all();

  let todayTokens = 0;
  let todayPrompt = 0;
  let todayComp = 0;
  let weekTokens = 0;
  let monthTokens = 0;
  let allTimeTokens = 0;

  let todayCost = 0;
  let weekCost = 0;
  let monthCost = 0;
  let allTimeCost = 0;

  const providerStats = {};
  const providerCosts = {};

  for (const row of all) {
    const t = row.totalTokens || 0;
    const p = row.promptTokens || 0;
    const c = row.completionTokens || 0;
    const created = row.createdAt || 0;
    const provRaw = (row.provider || 'gemini').toLowerCase();
    const cost = calculateTokenCost(provRaw, p, c);

    allTimeTokens += t;
    allTimeCost += cost;

    if (created >= monthAgo) {
      monthTokens += t;
      monthCost += cost;
    }
    if (created >= weekAgo) {
      weekTokens += t;
      weekCost += cost;
    }
    if (created >= dayStart) {
      todayTokens += t;
      todayPrompt += p;
      todayComp += c;
      todayCost += cost;
    }

    const prov = provRaw.toUpperCase();
    providerStats[prov] = (providerStats[prov] || 0) + t;
    providerCosts[provRaw] = Number(((providerCosts[provRaw] || 0) + cost).toFixed(6));
  }

  return {
    today: { total: todayTokens, prompt: todayPrompt, completion: todayComp },
    week: weekTokens,
    month: monthTokens,
    allTime: allTimeTokens,
    byProvider: providerStats,
    providerCosts,
    cost: {
      today: Number(todayCost.toFixed(6)),
      todayFormatted: formatCostUsd(todayCost),
      week: Number(weekCost.toFixed(6)),
      weekFormatted: formatCostUsd(weekCost),
      month: Number(monthCost.toFixed(6)),
      monthFormatted: formatCostUsd(monthCost),
      allTime: Number(allTimeCost.toFixed(6)),
      allTimeFormatted: formatCostUsd(allTimeCost),
      disclaimer: PRICING_DISCLAIMER,
      lastUpdated: PRICING_LAST_UPDATED,
    },
  };
}

// ---------------- Posts & Queue ----------------
export async function isPostAlreadyHarvested(userId, originalHash) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const existing = await db
    .select({ id: posts.id })
    .from(posts)
    .where(and(or(eq(posts.userId, userId), eq(posts.userId, targetId)), eq(posts.originalHash, originalHash)))
    .get();
  return Boolean(existing);
}

export async function saveDraftPost({
  userId,
  sourceName,
  sourceUrl,
  originalTitle,
  originalHash,
  aiTitle,
  aiSummary,
  formattedHtml,
  imageUrl,
  imageUrls = null,
  mediaUrls = null,
  videoUrl = null,
  category = 'tech',
  importance = null,
}) {
  let serializedMedia = mediaUrls;
  if (!serializedMedia && Array.isArray(imageUrls) && imageUrls.length > 0) {
    serializedMedia = JSON.stringify(imageUrls);
  } else if (Array.isArray(serializedMedia)) {
    serializedMedia = JSON.stringify(serializedMedia);
  }
  const [created] = await db
    .insert(posts)
    .values({
      userId,
      sourceName,
      sourceUrl,
      originalTitle,
      originalHash,
      aiTitle,
      aiSummary,
      formattedHtml,
      imageUrl,
      mediaUrls: serializedMedia || null,
      videoUrl: videoUrl || null,
      category,
      importance,
      status: 'draft',
    })
    .returning()
    .run();
  return created;
}

export async function getDraftPosts(userId, limit = 10) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  return await db
    .select()
    .from(posts)
    .where(and(or(eq(posts.userId, userId), eq(posts.userId, targetId)), eq(posts.status, 'draft')))
    .orderBy(desc(posts.id))
    .limit(limit)
    .all();
}

export async function getPostById(postId) {
  return await db.select().from(posts).where(eq(posts.id, postId)).get();
}

export async function markPostPublished(postId, publishedMessageId) {
  await db
    .update(posts)
    .set({
      status: 'published',
      publishedMessageId,
      publishedAt: Math.floor(Date.now() / 1000),
    })
    .where(eq(posts.id, postId))
    .run();
}

export async function markPostRejected(postId) {
  await db.update(posts).set({ status: 'rejected' }).where(eq(posts.id, postId)).run();
}

export async function getRecentPosts(userId, hours = 48, limit = 100) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const since = Math.floor(Date.now() / 1000) - Math.max(1, Number(hours) || 48) * 3600;
  return await db
    .select()
    .from(posts)
    .where(
      and(
        or(eq(posts.userId, userId), eq(posts.userId, targetId)),
        gte(posts.createdAt, since)
      )
    )
    .orderBy(desc(posts.id))
    .limit(limit)
    .all();
}

export async function getRecentHashes(userId, days = 14, limit = 500) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const since = Math.floor(Date.now() / 1000) - Math.max(1, Number(days) || 14) * 86400;
  return await db
    .select({
      originalHash: posts.originalHash,
    })
    .from(posts)
    .where(
      and(
        or(eq(posts.userId, userId), eq(posts.userId, targetId)),
        gte(posts.createdAt, since)
      )
    )
    .orderBy(desc(posts.id))
    .limit(limit)
    .all();
}

export async function getRecentActivePosts(userId, days = 30, limit = 250) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const since = Math.floor(Date.now() / 1000) - Math.max(1, Number(days) || 30) * 86400;
  const rows = await db
    .select({
      id: posts.id,
      originalHash: posts.originalHash,
      sourceName: posts.sourceName,
      sourceUrl: posts.sourceUrl,
      originalTitle: posts.originalTitle,
      aiTitle: posts.aiTitle,
      formattedHtml: posts.formattedHtml,
      status: posts.status,
      createdAt: posts.createdAt,
    })
    .from(posts)
    .where(
      and(
        or(eq(posts.userId, userId), eq(posts.userId, targetId)),
        gte(posts.createdAt, since)
      )
    )
    .orderBy(desc(posts.id))
    .limit(limit * 2)
    .all();
  return rows.filter((r) => r.status !== 'rejected' && r.sourceName !== 'newspaper').slice(0, limit);
}

export async function getTodayPublishedStats(userId, nowSec = Math.floor(Date.now() / 1000)) {
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  // Asia/Tehran is UTC+3:30 (12600s)
  const tehranOffset = 12600;
  const tehranNow = nowSec + tehranOffset;
  const tehranDayStartSec = tehranNow - (tehranNow % 86400) - tehranOffset;

  const rows = await db
    .select({
      id: posts.id,
      sourceName: posts.sourceName,
      publishedAt: posts.publishedAt,
      publishedMessageId: posts.publishedMessageId,
    })
    .from(posts)
    .where(
      and(
        or(eq(posts.userId, userId), eq(posts.userId, targetId)),
        eq(posts.status, 'published'),
        gte(posts.publishedAt, tehranDayStartSec)
      )
    )
    .all();

  let lastPublishedAt = 0;
  const bySource = {};
  const seenMessageIds = new Set();
  let totalToday = 0;
  for (const row of rows) {
    if (row.publishedAt && row.publishedAt > lastPublishedAt) {
      lastPublishedAt = row.publishedAt;
    }
    const msgId = row.publishedMessageId;
    if (msgId !== null && msgId !== undefined) {
      if (!seenMessageIds.has(msgId)) {
        seenMessageIds.add(msgId);
        totalToday += 1;
      }
    } else {
      totalToday += 1;
    }
    const srcKey = (row.sourceName || '').trim().toLowerCase();
    if (srcKey && srcKey !== 'newspaper') {
      bySource[srcKey] = (bySource[srcKey] || 0) + 1;
    }
  }

  return {
    totalToday,
    lastPublishedAt,
    bySource,
  };
}

export async function saveRejectedPostHash({
  userId,
  sourceName = null,
  sourceUrl = null,
  originalTitle = null,
  originalHash,
  category = 'other',
}) {
  if (!userId || !originalHash) return null;
  const [created] = await db
    .insert(posts)
    .values({
      userId,
      sourceName,
      sourceUrl,
      originalTitle,
      originalHash,
      category,
      status: 'rejected',
    })
    .returning()
    .run();
  return created;
}

// ---------------- Platform Admin Statistics ----------------
export async function getAdminPlatformStats() {
  const now = Math.floor(Date.now() / 1000);
  const dayStart = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
  const weekAgo = now - 7 * 86400;

  // 1. Users
  const allUsers = await db.select().from(users).all();
  const totalUsers = allUsers.length;
  const connectedChannels = allUsers.filter((u) => u.channelId && u.channelId.trim().length > 0).length;
  const autoPublishCount = allUsers.filter((u) => Boolean(u.autoPublish)).length;
  const joinedToday = allUsers.filter((u) => (u.createdAt || 0) >= dayStart).length;
  const totalPublishedPosts = allUsers.reduce((sum, u) => sum + (u.postsPublishedCount || 0), 0);

  // 2. Posts
  const allPosts = await db.select({ id: posts.id, status: posts.status, createdAt: posts.createdAt }).from(posts).all();
  const totalPosts = allPosts.length;
  const publishedPosts = allPosts.filter((p) => p.status === 'published').length;
  const draftPosts = allPosts.filter((p) => p.status === 'draft').length;
  const rejectedPosts = allPosts.filter((p) => p.status === 'rejected').length;
  const postsToday = allPosts.filter((p) => (p.createdAt || 0) >= dayStart).length;

  // 3. Sources
  const allSources = await db.select().from(sources).all();
  const totalSources = allSources.length;
  const enabledSources = allSources.filter((s) => Boolean(s.enabled)).length;
  const rssSources = allSources.filter((s) => s.type === 'rss').length;
  const telegramSources = allSources.filter((s) => s.type === 'telegram').length;

  // 4. AI Keys
  const allKeys = await db.select().from(aiKeys).all();
  const totalKeys = allKeys.length;
  const activeKeys = allKeys.filter((k) => k.status === 'active').length;
  const cooldownKeys = allKeys.filter((k) => k.status === 'cooldown').length;
  const deadKeys = allKeys.filter((k) => k.status === 'dead').length;
  const keysByProvider = {};
  for (const k of allKeys) {
    const p = (k.provider || 'other').toUpperCase();
    keysByProvider[p] = (keysByProvider[p] || 0) + 1;
  }

  // 5. Tokens
  const allTokens = await db.select().from(tokenUsage).all();
  let tokensToday = 0;
  let promptToday = 0;
  let completionToday = 0;
  let tokensWeek = 0;
  let tokensAllTime = 0;
  const tokensByProvider = {};

  for (const row of allTokens) {
    const t = row.totalTokens || 0;
    const p = row.promptTokens || 0;
    const c = row.completionTokens || 0;
    const created = row.createdAt || 0;
    tokensAllTime += t;
    if (created >= weekAgo) tokensWeek += t;
    if (created >= dayStart) {
      tokensToday += t;
      promptToday += p;
      completionToday += c;
    }
    const prov = (row.provider || 'other').toUpperCase();
    tokensByProvider[prov] = (tokensByProvider[prov] || 0) + t;
  }

  return {
    users: {
      total: totalUsers,
      connectedChannels,
      autoPublishCount,
      joinedToday,
      totalPublishedPosts,
    },
    posts: {
      total: totalPosts,
      published: publishedPosts,
      drafts: draftPosts,
      rejected: rejectedPosts,
      today: postsToday,
    },
    sources: {
      total: totalSources,
      enabled: enabledSources,
      rss: rssSources,
      telegram: telegramSources,
    },
    keys: {
      total: totalKeys,
      active: activeKeys,
      cooldown: cooldownKeys,
      dead: deadKeys,
      byProvider: keysByProvider,
    },
    tokens: {
      today: tokensToday,
      promptToday,
      completionToday,
      week: tokensWeek,
      allTime: tokensAllTime,
      byProvider: tokensByProvider,
    },
  };
}

export function formatAdminStatsMessage(stats) {
  const fNum = (n) => Number(n || 0).toLocaleString('fa-IR');
  const nowStr = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const dateStr = new Date().toLocaleDateString('fa-IR');

  const provEntries = Object.entries(stats.tokens.byProvider);
  const provLines = provEntries.length > 0
    ? provEntries.map(([p, c]) => `  ├ <b>${p}</b>: <code>${fNum(c)}</code> توکن`).join('\n')
    : '  └ <i>هنوز مصرفی ثبت نشده است</i>';

  const keyEntries = Object.entries(stats.keys.byProvider);
  const keyLines = keyEntries.length > 0
    ? keyEntries.map(([p, c]) => `  ├ <b>${p}</b>: <code>${fNum(c)}</code> کلید`).join('\n')
    : '  └ <i>کلیدی ثبت نشده است</i>';

  return (
    `👑 <b>مرکز کنترل و آمار جامع پلتفرم (Admin Panel)</b>\n` +
    `📅 <i>تاریخ: ${dateStr} | ساعت: ${nowStr}</i>\n` +
    `──────────────────────────\n\n` +
    `👥 <b>وضعیت کاربران و شبکه:</b>\n` +
    `• کل کاربران پلتفرم: <b>${fNum(stats.users.total)} نفر</b>\n` +
    `• کانال‌های متصل فعال: <b>${fNum(stats.users.connectedChannels)} کانال</b>\n` +
    `• انتشار خودکار روشن: <b>${fNum(stats.users.autoPublishCount)} کاربر</b>\n` +
    `• کاربران ملحق‌شده امروز: <b>${fNum(stats.users.joinedToday)} نفر</b>\n\n` +
    `📰 <b>مدیریت محتوا و انتشارات:</b>\n` +
    `• کل اخبار پردازش‌شده: <b>${fNum(stats.posts.total)} خبر</b>\n` +
    `• پست‌های منتشرشده در کانال‌ها: <b>${fNum(stats.posts.published)} پست</b>\n` +
    `• پیش‌نویس‌های در صف بررسی: <b>${fNum(stats.posts.drafts)} مورد</b>\n` +
    `• خبرهای رد شده: <b>${fNum(stats.posts.rejected)} مورد</b>\n` +
    `• اخبار تولیدی امروز: <b>${fNum(stats.posts.today)} خبر</b>\n\n` +
    `🤖 <b>مصرف توکن‌های هوش مصنوعی (کل سیستم):</b>\n` +
    `• مصرف امروز: <b>${fNum(stats.tokens.today)}</b> (ورودی: ${fNum(stats.tokens.promptToday)} | خروجی: ${fNum(stats.tokens.completionToday)})\n` +
    `• مصرف ۷ روز اخیر: <b>${fNum(stats.tokens.week)}</b> توکن\n` +
    `• مجموع مصرف از ابتدا: <b>${fNum(stats.tokens.allTime)}</b> توکن\n` +
    `تفکیک مصرف به ازای سرویس‌دهنده‌ها:\n${provLines}\n\n` +
    `📡 <b>پایش و منابع خبری فعال:</b>\n` +
    `• کل منابع: <b>${fNum(stats.sources.enabled)} از ${fNum(stats.sources.total)} منبع فعال</b>\n` +
    `• فیدهای RSS وب: <b>${fNum(stats.sources.rss)}</b> | کانال‌های تلگرام: <b>${fNum(stats.sources.telegram)}</b>\n\n` +
    `🔑 <b>استخر کلیدهای هوش مصنوعی:</b>\n` +
    `• کلیدهای فعال و آماده: <b>${fNum(stats.keys.active)} از ${fNum(stats.keys.total)} کلید</b>\n` +
    (stats.keys.cooldown > 0 ? `• در حال خنک‌سازی (Cooldown): <b>${fNum(stats.keys.cooldown)}</b>\n` : '') +
    (stats.keys.dead > 0 ? `• کلیدهای منقضی/غیرفعال: <b>${fNum(stats.keys.dead)}</b>\n` : '') +
    `توزیع کلیدها:\n${keyLines}\n` +
    `──────────────────────────\n` +
    `🛡️ <i>دسترسی انحصاری شناسه مدیریت: <code>${ADMIN_ID}</code></i>`
  );
}

// ---------------- Full Account Data Wipe (/delete) ----------------
export async function wipeUserData(userId) {
  if (!userId) return false;
  const u = await getUser(userId);
  const targetId = u ? u.id : userId;
  const tgId = u ? u.tgId : (typeof userId === 'number' ? userId : null);

  // 1. Delete all sources
  await db.delete(sources).where(or(eq(sources.userId, userId), eq(sources.userId, targetId))).run().catch(() => {});

  // 2. Delete all custom providers
  await db.delete(customProviders).where(or(eq(customProviders.userId, userId), eq(customProviders.userId, targetId))).run().catch(() => {});

  // 3. Delete all ai keys
  await db.delete(aiKeys).where(or(eq(aiKeys.userId, userId), eq(aiKeys.userId, targetId))).run().catch(() => {});

  // 4. Delete all token usage records
  await db.delete(tokenUsage).where(or(eq(tokenUsage.userId, userId), eq(tokenUsage.userId, targetId))).run().catch(() => {});

  // 5. Delete all posts
  await db.delete(posts).where(or(eq(posts.userId, userId), eq(posts.userId, targetId))).run().catch(() => {});

  // 6. Delete user row
  if (u) {
    await db.delete(users).where(eq(users.id, u.id)).run().catch(() => {});
  } else if (tgId) {
    await db.delete(users).where(eq(users.tgId, tgId)).run().catch(() => {});
  }

  return true;
}

