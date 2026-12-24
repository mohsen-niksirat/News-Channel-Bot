const DEFAULT_MANAGE_BASE = 'https://cloud.telegram.org';

const DEFAULT_MODELS = {
  gemini: 'gemini-3.1-flash-lite',
  groq: 'llama-3.3-70b-versatile',
  deepseek: 'deepseek-chat',
  openai: 'gpt-4o-mini',
  openrouter: 'google/gemini-2.0-flash-lite-001',
};

function extractAppId(token) {
  const idx = token.indexOf(':');
  if (idx <= 0) {
    throw new Error('Invalid TGCLOUD_TOKEN format (expected "app<id>:<secret>")');
  }
  return token.slice(0, idx);
}

function hashString(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c64e6d;
  const s = str || '';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

function cleanText(rawHtml) {
  if (!rawHtml) return '';
  return String(rawHtml)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isValidImageUrl(url) {
  if (!url || typeof url !== 'string' || url.length < 15) return false;
  const lower = url.toLowerCase();
  if (/\/emoji|sticker|\.tgs|user_photo|\/avatar|profile_photo|userpic|site_icon|favicon|\.ico|\.svg|1x1|pixel|logo|icon|gravatar|32x32|64x64|100x100|150x150|badge/.test(lower)) {
    return false;
  }
  return /^https?:\/\//i.test(url.trim());
}

function isValidExternalLink(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.trim().toLowerCase();
  if (!/^https?:\/\//i.test(lower)) return false;
  if (/t\.me\/|telegram\.me\/|telegram\.org\/|\.(?:jpg|jpeg|png|webp|gif|mp4|svg)(\?|$)/.test(lower)) return false;
  return true;
}

function extractExternalLinks(rawHtml) {
  if (!rawHtml) return [];
  const out = [];
  const add = (u) => {
    let cleaned = String(u || '').replace(/&amp;/g, '&').trim();
    if (cleaned.includes('googleusercontent.com') || cleaned.includes('translate.google')) {
      const m = cleaned.match(/[?&]u=([^&]+)/);
      if (m) {
        try { cleaned = decodeURIComponent(m[1]); } catch {}
      }
    }
    if (isValidExternalLink(cleaned) && !out.includes(cleaned) && out.length < 5) {
      out.push(cleaned);
    }
  };
  for (const m of rawHtml.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)) add(m[1]);
  for (const m of rawHtml.matchAll(/(https?:\/\/[^\s"'<>)]+)/gi)) add(m[1]);
  return out;
}

function isLikelyAd(title, content) {
  const txt = `${title || ''} ${content || ''}`.toLowerCase();
  return /فیلترشکن|خرید vpn|پروکسی اختصاصی|کانال ویژه|عضویت vip|درآمد دلاری|کد تخفیف|خرید اشتراک|اکانت پلاس|تخفیف ویژه|brandup store|سفارش تبلیغ/.test(txt);
}

function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function isSimilarTitle(titleA, titleB, threshold = 0.45) {
  const a = tokenize(titleA);
  const b = tokenize(titleB);
  if (a.size === 0 || b.size === 0) return false;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 && inter / union >= threshold;
}

async function harvestRss(feedUrl, sourceName, maxItems = 3) {
  try {
    const res = await fetch(feedUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) NewsStudio/1.0',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const isAtom = /<entry[\s>]/i.test(xml) && !/<item[\s>]/i.test(xml);
    const blocks = isAtom ? xml.split(/<entry[\s>]/i) : xml.split(/<item[\s>]/i);
    const items = [];
    for (let i = 1; i < blocks.length && items.length < maxItems; i++) {
      const chunk = blocks[i].split(isAtom ? /<\/entry>/i : /<\/item>/i)[0];
      const titleMatch = chunk.match(/<title(?:\s+[^>]*)?>([\s\S]*?)<\/title>/i);
      const linkMatch = isAtom
        ? chunk.match(/<link[^>]+href=["']([^"']+)["'][^>]*>/i)
        : chunk.match(/<link(?:\s+[^>]*)?>([\s\S]*?)<\/link>/i);
      const descMatch = chunk.match(/<description(?:\s+[^>]*)?>([\s\S]*?)<\/description>/i)
        || chunk.match(/<content:encoded(?:\s+[^>]*)?>([\s\S]*?)<\/content:encoded>/i)
        || chunk.match(/<summary(?:\s+[^>]*)?>([\s\S]*?)<\/summary>/i)
        || chunk.match(/<content(?:\s+[^>]*)?>([\s\S]*?)<\/content>/i);

      const title = cleanText(titleMatch ? titleMatch[1] : '');
      const link = cleanText(linkMatch ? linkMatch[1] : '');
      const rawDesc = descMatch ? descMatch[1] : '';
      const desc = cleanText(rawDesc);
      if (!title || !link) continue;

      const imageUrls = [];
      for (const m of chunk.matchAll(/(?:url|src)=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/gi)) {
        const u = m[1].replace(/&amp;/g, '&').trim();
        if (isValidImageUrl(u) && !imageUrls.includes(u) && imageUrls.length < 6) imageUrls.push(u);
      }
      const externalLinks = extractExternalLinks(rawDesc);
      if (isValidExternalLink(link) && !externalLinks.includes(link)) {
        externalLinks.unshift(link);
      }

      items.push({
        sourceType: 'rss',
        sourceName,
        url: link,
        title,
        originalTitle: title,
        content: (desc || title).slice(0, 1500),
        imageUrl: imageUrls[0] || null,
        imageUrls,
        videoUrl: null,
        externalLinks: externalLinks.slice(0, 5),
        hash: hashString(`${link}_${title}`),
      });
    }
    return items;
  } catch {
    return [];
  }
}

async function harvestTelegram(handle, maxPosts = 3) {
  const cleanHandle = String(handle || '').replace(/^@/, '').replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?/i, '').trim();
  if (!cleanHandle) return [];
  const gUrl = `https://translate.google.com/translate?sl=auto&tl=fa&u=https://t.me/s/${cleanHandle}`;
  try {
    const res = await fetch(gUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const widgets = html.split('<div class="tgme_widget_message_wrap');
    const items = [];
    for (let i = 1; i < widgets.length; i++) {
      const chunk = widgets[i];
      const dpMatch = chunk.match(/data-post="([^"/]+)\/(\d+)"/i);
      if (!dpMatch) continue;
      const postUrl = `https://t.me/${dpMatch[1]}/${dpMatch[2]}`;
      const textMatch = chunk.match(/<div class="tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
      const rawText = textMatch ? textMatch[1] : '';
      const plain = cleanText(rawText);
      if (!plain || plain.length < 25) continue;

      const imageUrls = [];
      for (const m of chunk.matchAll(/tgme_widget_message_photo_wrap[^"]*"[^>]*style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)/gi)) {
        let u = m[1].replace(/&amp;/g, '&').trim();
        if (u.startsWith('//')) u = 'https:' + u;
        if (u.includes('googleusercontent.com') || u.includes('translate.google')) {
          const um = u.match(/[?&]u=([^&]+)/);
          if (um) { try { u = decodeURIComponent(um[1]); } catch {} }
        }
        if (isValidImageUrl(u) && !imageUrls.includes(u) && imageUrls.length < 10) imageUrls.push(u);
      }

      const externalLinks = extractExternalLinks(rawText);
      items.push({
        sourceType: 'telegram',
        sourceName: `@${cleanHandle}`,
        url: postUrl,
        title: plain.slice(0, 75).split('\n')[0],
        originalTitle: plain.slice(0, 75).split('\n')[0],
        content: plain.slice(0, 1500),
        imageUrl: imageUrls[0] || null,
        imageUrls,
        videoUrl: null,
        externalLinks,
        hash: hashString(`${cleanHandle}_${dpMatch[2]}_${plain.slice(0, 50)}`),
      });
    }
    return items.slice(-maxPosts);
  } catch {
    return [];
  }
}

function parseAiJson(rawText) {
  const txt = String(rawText || '').replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return { success: false };
  try {
    const obj = JSON.parse(candidate.slice(start, end + 1));
    const importance = Math.min(5, Math.max(1, parseInt(obj.importance, 10) || 3));
    const viralScore = Math.min(10, Math.max(1, parseInt(obj.viralScore ?? obj.viral_score, 10) || importance * 2));
    return {
      success: Boolean(obj.title && obj.summary),
      title: String(obj.title || '').trim(),
      summary: String(obj.summary || '').trim(),
      details: Array.isArray(obj.details) ? obj.details.map((d) => String(d).trim()).filter(Boolean).slice(0, 3) : [],
      importance,
      viralScore,
      category: String(obj.category || 'tech').trim(),
      isAd: Boolean(obj.isAd || obj.is_ad),
      isOffTopic: Boolean(obj.isOffTopic || obj.is_off_topic),
      whyItMatters: String(obj.whyItMatters || obj.why_it_matters || '').trim(),
      discussionPrompt: String(obj.discussionPrompt || obj.discussion_prompt || '').trim(),
      tags: Array.isArray(obj.tags) ? obj.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4) : [],
      resourceUrl: typeof (obj.resourceUrl || obj.resource_url) === 'string' ? (obj.resourceUrl || obj.resource_url).trim() : '',
      resourceLabel: typeof (obj.resourceLabel || obj.resource_label) === 'string' ? (obj.resourceLabel || obj.resource_label).trim() : '',
    };
  } catch {
    return { success: false };
  }
}

async function callAiWithKeys(userBundle, systemPrompt, userPrompt, runTg) {
  const { user, keys, customProviders } = userBundle;
  const cpMap = new Map(customProviders.map((cp) => [cp.slug, cp]));
  const orderedKeys = [...keys]
    .filter((k) => k.status !== 'dead')
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || (a.id - b.id));

  for (const keyRow of orderedKeys) {
    const prov = keyRow.provider;
    const cp = cpMap.get(prov);
    let url;
    let model;

    if (prov === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
      model = user.preferredModel && !user.preferredModel.includes('1.5') && !user.preferredModel.includes('2.0')
        ? user.preferredModel
        : 'gemini-3.1-flash-lite';
    } else {
      let baseUrl = keyRow.baseUrl || (cp ? cp.baseUrl : null);
      if (!baseUrl) {
        if (prov === 'groq') baseUrl = 'https://api.groq.com/openai/v1';
        else if (prov === 'deepseek') baseUrl = 'https://api.deepseek.com';
        else if (prov === 'openrouter') baseUrl = 'https://openrouter.ai/api/v1';
        else baseUrl = 'https://api.openai.com/v1';
      }
      url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
      model = cp ? (cp.defaultModel || 'gpt-4o-mini') : (DEFAULT_MODELS[prov] || 'gpt-4o-mini');
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${keyRow.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.3,
          max_tokens: 750,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        await runTg({ mode: 'mark_key_result', keyId: keyRow.id, success: false, statusCode: res.status }).catch(() => {});
        continue;
      }
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content || '';
      if (text) {
        return text;
      }
    } catch {
      await runTg({ mode: 'mark_key_result', keyId: keyRow.id, success: false, statusCode: 503 }).catch(() => {});
    }
  }
  return null;
}

export default {
  async scheduled(event, env) {
    const token = env.TGCLOUD_TOKEN;
    if (!token) throw new Error('Missing TGCLOUD_TOKEN secret');

    const appId = extractAppId(token);
    const baseUrl = (env.TGCLOUD_MANAGE_BASE || DEFAULT_MANAGE_BASE).replace(/\/+$/, '');
    const authHeaders = {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    const getRes = await fetch(`${baseUrl}/${appId}/manage/get`, {
      method: 'GET',
      headers: authHeaders,
      signal: AbortSignal.timeout(8000),
    });
    if (!getRes.ok) {
      throw new Error(`tgcloud manage/get failed (${getRes.status})`);
    }
    const getData = await getRes.json();
    const sources = getData?.result?.canonical_modules;
    if (!sources || !sources['endpoints/cron']) {
      throw new Error('tgcloud manage/get did not return endpoints/cron module');
    }

    const runTg = async (args) => {
      const r = await fetch(`${baseUrl}/${appId}/manage/run`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ module: 'endpoints/cron', sources, args, ctx: {} }),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        throw new Error(`tgcloud manage/run failed (${r.status}): ${t.slice(0, 150)}`);
      }
      const d = await r.json();
      return d?.result?.result ?? d?.result ?? d;
    };

    // 07:00:00 Asia/Tehran daily morning digest
    if (event.cron === '30 3 * * *') {
      await runTg({ mode: 'digest' });
      return;
    }

    // Step 1: Fast DB read on tgcloud (<100ms)
    const prep = await runTg({ mode: 'prepare_scan', maxSources: 6 });
    const userBundles = prep?.users || [];
    if (userBundles.length === 0) return;

    for (const bundle of userBundles) {
      const { user, draftOnly, sources: userSources, recentHashes, recentTitles } = bundle;
      const hashSet = new Set(recentHashes || []);

      // Step 2: Harvest all 6 sources IN PARALLEL inside Cloudflare Worker (30s+ wall time!)
      const harvestLists = await Promise.all(
        userSources.map((src) =>
          src.type === 'rss'
            ? harvestRss(src.urlOrHandle, src.name, 3)
            : harvestTelegram(src.urlOrHandle, 3)
        )
      );

      const candidates = [];
      for (const list of harvestLists) {
        for (const item of list) {
          if (candidates.length >= 3) break;
          if (hashSet.has(item.hash)) continue;
          if (isLikelyAd(item.title, item.content)) {
            await runTg({ mode: 'publish_item', userId: user.tgId, item: { ...item, rejected: true }, draftOnly }).catch(() => {});
            hashSet.add(item.hash);
            continue;
          }
          const dupTitle = (recentTitles || []).some((rt) =>
            isSimilarTitle(item.title, rt.originalTitle) || isSimilarTitle(item.title, rt.aiTitle)
          );
          if (dupTitle || candidates.some((c) => isSimilarTitle(item.title, c.title))) {
            hashSet.add(item.hash);
            continue;
          }
          candidates.push(item);
          hashSet.add(item.hash);
        }
      }

      if (candidates.length === 0) continue;

      // Step 3: Rewrite candidates via AI in Cloudflare Worker (no 3s wall-timer!)
      const systemPrompt = 'تو سردبیر حرفه‌ای کانال خبری هوش مصنوعی و تکنولوژی فارسی هستی. دقیق، روان و آماده برای ترجمه خودکار تلگرام بنویس.';
      for (const item of candidates) {
        const linksLine = item.externalLinks?.length
          ? `\nلینک‌های موجود در متن خبر: ${item.externalLinks.join(', ')}`
          : '';
        const userPrompt = `این خبر را به یک پست جذاب و کوتاه فارسی برای کانال تلگرام (و مناسب اکسپلور تلگرام) بازنویسی کن:
منبع: ${item.sourceName}
عنوان: ${item.title}
متن: ${item.content}${linksLine}

پاسخ را فقط به صورت یک JSON معتبر بازگردان:
{
  "title": "تیتر دقیق و قلاب‌دار فارسی (حداکثر ۱۲ کلمه، بدون کلیک‌بیت)",
  "summary": "خلاصه روان در ۲ تا ۳ جمله",
  "details": ["نکته کلیدی ۱", "نکته کلیدی ۲"],
  "whyItMatters": "۱ جمله کوتاه چرا این خبر مهم است",
  "discussionPrompt": "۱ سوال کوتاه و طبیعی برای تعامل مخاطب",
  "tags": ["#هوش_مصنوعی", "#تکنولوژی"],
  "importance": 3,
  "viralScore": 7,
  "category": "tech",
  "isAd": false,
  "isOffTopic": false,
  "resourceUrl": "",
  "resourceLabel": ""
}
(importance=5 فقط برای عرضه مدل‌های بزرگ یا خبرهای واقعاً فوری. تبلیغات و اخبار نامرتبط مثل قیمت طلا یا سیاست آمریکا را isAd/isOffTopic=true کن. resourceUrl را فقط از لینک‌های بالا انتخاب کن.)`;

        const rawAi = await callAiWithKeys(bundle, systemPrompt, userPrompt, runTg);
        if (!rawAi) continue;
        const parsed = parseAiJson(rawAi);
        if (!parsed.success) continue;

        if (parsed.isAd || parsed.isOffTopic) {
          await runTg({
            mode: 'publish_item',
            userId: user.tgId,
            item: { ...item, rejected: true },
            draftOnly,
          }).catch(() => {});
          continue;
        }

        // Anti-hallucination guard on resourceUrl
        let resourceUrl = '';
        if (parsed.resourceUrl && (item.externalLinks || []).includes(parsed.resourceUrl)) {
          resourceUrl = parsed.resourceUrl;
        }

        await runTg({
          mode: 'publish_item',
          userId: user.tgId,
          draftOnly,
          item: {
            sourceName: item.sourceName,
            sourceUrl: item.url,
            originalTitle: item.originalTitle,
            originalHash: item.hash,
            aiTitle: parsed.title,
            aiSummary: parsed.summary,
            details: parsed.details,
            whyItMatters: parsed.whyItMatters,
            discussionPrompt: parsed.discussionPrompt,
            tags: parsed.tags,
            importance: parsed.importance,
            viralScore: parsed.viralScore,
            category: parsed.category,
            resourceUrl,
            resourceLabel: resourceUrl ? parsed.resourceLabel : '',
            imageUrl: item.imageUrl,
            imageUrls: item.imageUrls,
            videoUrl: item.videoUrl,
          },
        });
      }
    }
  },
};
