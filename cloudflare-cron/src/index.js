const DEFAULT_MANAGE_BASE = 'https://cloud.telegram.org';
const MAX_ARTICLE_AGE_MS = 5 * 24 * 60 * 60 * 1000; // 5 days max freshness

const DEFAULT_MODELS = {
  gemini: 'gemini-3.1-flash-lite',
  groq: 'llama-3.3-70b-versatile',
  deepseek: 'deepseek-chat',
  openai: 'gpt-4o-mini',
  openrouter: 'google/gemini-2.0-flash-lite-001',
};

const TRACKING_PARAMS = new Set(['ref', 'fbclid', 'gclid', 'at_medium', 'at_campaign']);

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

function canonicalizeUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const port = parsed.port ? `:${parsed.port}` : '';
    const kept = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      const lk = k.toLowerCase();
      if (lk.startsWith('utm_') || TRACKING_PARAMS.has(lk)) continue;
      kept.push([k, v]);
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]));
    const search = kept.length
      ? '?' + kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
      : '';
    const pathname = parsed.pathname.replace(/\/+$/, '');
    return `${protocol}//${hostname}${port}${pathname}${search}`;
  } catch {
    return trimmed.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  }
}

function cleanMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let cleaned = rawUrl.replace(/&amp;/g, '&').trim();
  if (cleaned.startsWith('//')) cleaned = 'https:' + cleaned;
  if (cleaned.includes('googleusercontent.com') || cleaned.includes('translate.google')) {
    const m = cleaned.match(/[?&]u=([^&]+)/);
    if (m) {
      try { cleaned = decodeURIComponent(m[1]); } catch {}
    }
  }
  return cleaned;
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

function unescapeEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function isValidImageUrl(url) {
  if (!url || typeof url !== 'string' || url.length < 15) return false;
  const lower = url.toLowerCase();
  if (/\/emoji|sticker|\.tgs|user_photo|\/avatar|profile_photo|userpic|site_icon|favicon|\.ico|\.svg|1x1|pixel|logo|icon|gravatar|32x32|64x64|100x100|150x150|tc-logo|badge/.test(lower)) {
    return false;
  }
  return /^https?:\/\//i.test(url.trim());
}

function isValidVideoUrl(url) {
  if (!url || typeof url !== 'string' || url.length < 15) return false;
  const lower = url.toLowerCase();
  if (/\/emoji|sticker|\.tgs|user_photo|\/avatar/.test(lower)) return false;
  return /^https?:\/\//i.test(url.trim()) && (lower.includes('.mp4') || lower.includes('.webm') || lower.includes('.mov'));
}

function isValidExternalLink(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.trim().toLowerCase();
  if (!/^https?:\/\//i.test(lower)) return false;
  if (/t\.me\/|telegram\.me\/|telegram\.org\/|telesco\.pe\/|translate\.google\.|googleusercontent\.com|doubleclick\.net|googlesyndication\.com|feedproxy\.google\.com|feeds\.feedburner\.com|wsrv\.nl|w3\.org\/|purl\.org\/|schemas\.google\.com|search\.yahoo\.com\/mrss|\.(?:jpg|jpeg|png|gif|webp|svg|ico|mp4|webm|mov|mp3|wav|tgs|css|js|woff2?)(\?|$)/.test(lower)) {
    return false;
  }
  return true;
}

function extractExternalLinks(rawHtml) {
  if (!rawHtml) return [];
  const unescaped = unescapeEntities(rawHtml);
  const out = [];
  const seen = new Set();
  const add = (u) => {
    const cleaned = cleanMediaUrl(String(u || '').replace(/[.,;:!?)\]]+$/, ''));
    if (!cleaned || !isValidExternalLink(cleaned)) return;
    const k = canonicalizeUrl(cleaned);
    if (!k || seen.has(k) || out.length >= 5) return;
    seen.add(k);
    out.push(cleaned);
  };
  for (const m of unescaped.matchAll(/<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["'][^>]*>/gi)) add(m[1]);
  for (const m of unescaped.matchAll(/(^|[^!])\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/gi)) add(m[2]);
  for (const m of unescaped.matchAll(/https?:\/\/[^\s<>"')\]،؛]+/gi)) add(m[0]);
  return out;
}

function isFreshEnough(dateStr, nowMs = Date.now(), maxAgeMs = MAX_ARTICLE_AGE_MS) {
  if (!dateStr) return true; // Keep if feed omits date
  const ts = Date.parse(dateStr);
  if (!Number.isFinite(ts)) return true;
  if (ts > nowMs + 24 * 3600 * 1000) return false;
  return nowMs - ts <= maxAgeMs;
}

function isLikelyAd(title, content) {
  const txt = `${title || ''}\n${content || ''}`;
  return /فیلتر\s*شکن|پروکسی\s*(?:رایگان|پرسرعت|جدید|قوی|تلگرام)|(?:خرید|فروش|دانلود|کانفیگ)\s*(?:رایگان\s*)?(?:vpn|v2ray|فیلترشکن|پروکسی)|(?:وی\s*پی\s*ان|وی‌پی‌ان)\s*(?:رایگان|پرسرعت|قوی|نامحدود|تست)|\b(?:free|cheap|buy|best)\s+(?:vpn|proxy)\b|کانال\s*(?:ویژه|vip)|عضویت\s*(?:ویژه|vip)|vip\s*(?:channel|group|signals?|membership)|درآمد\s*دلاری|سفارش\s*تبلیغ|تعرفه\s*تبلیغ|پذیرش\s*تبلیغ|#تبلیغ|تخفیف\s*ویژه|کد\s*تخفیف|خرید\s*اشتراک|اکانت\s*پلاس|فروشگاه|brandup\s*store|scrokroad\.com/i.test(txt);
}

function normalizeText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .toLowerCase()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u200c\u200d]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function jaccard(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  const [sm, lg] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const x of sm) if (lg.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function computeTextSimilarity(textA, textB) {
  const normA = normalizeText(textA);
  const normB = normalizeText(textB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const wA = new Set(normA.split(' ').filter((w) => w.length >= 2));
  const wB = new Set(normB.split(' ').filter((w) => w.length >= 2));
  const tA = new Set();
  const tB = new Set();
  for (let i = 0; i <= normA.length - 3; i++) tA.add(normA.slice(i, i + 3));
  for (let i = 0; i <= normB.length - 3; i++) tB.add(normB.slice(i, i + 3));
  if (tA.size === 0 && normA.length) tA.add(normA);
  if (tB.size === 0 && normB.length) tB.add(normB);
  return 0.55 * jaccard(wA, wB) + 0.45 * jaccard(tA, tB);
}

function isDuplicateCandidate(candidate, recentUrlSet, recentTitles, extraItems = [], threshold = 0.42) {
  const candUrls = [candidate.url, candidate.sourceUrl, candidate.resourceUrl, ...(candidate.externalLinks || [])]
    .map(canonicalizeUrl)
    .filter((u) => u && !/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\//i.test(u));
  const candSrcUrl = canonicalizeUrl(candidate.url || candidate.sourceUrl || '');
  if (candSrcUrl && recentUrlSet.has(candSrcUrl)) return true;
  for (const u of candUrls) {
    if (recentUrlSet.has(u)) return true;
  }

  const titlesMatch = (a, b) => {
    const ta = String(a || '').trim();
    const tb = String(b || '').trim();
    if (!ta || !tb) return false;
    if (ta.length < 15 || tb.length < 15) return ta.toLowerCase() === tb.toLowerCase();
    return computeTextSimilarity(ta, tb) >= threshold;
  };

  const candTitles = [candidate.title, candidate.originalTitle, candidate.aiTitle].filter(Boolean);
  for (const rt of recentTitles) {
    const rtSrc = canonicalizeUrl(rt.sourceUrl || '');
    if (candSrcUrl && rtSrc && candSrcUrl === rtSrc) return true;
    const targets = [rt.originalTitle, rt.aiTitle].filter(Boolean);
    for (const ct of candTitles) {
      for (const tg of targets) {
        if (titlesMatch(ct, tg)) return true;
      }
    }
  }
  for (const ex of extraItems) {
    const exSrc = canonicalizeUrl(ex.url || ex.sourceUrl || '');
    if (candSrcUrl && exSrc && candSrcUrl === exSrc) return true;
    const exTitles = [ex.title, ex.originalTitle, ex.aiTitle].filter(Boolean);
    for (const ct of candTitles) {
      for (const et of exTitles) {
        if (titlesMatch(ct, et)) return true;
      }
    }
  }
  return false;
}

async function harvestRss(feedUrl, sourceName, maxItems = 4) {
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
    const rssBlocks = xml.split(/<item[\s>]/i);
    const isAtom = rssBlocks.length <= 1 && /<entry[\s>]/i.test(xml);
    const blocks = isAtom ? xml.split(/<entry[\s>]/i) : rssBlocks;
    const endTagRegex = isAtom ? /<\/entry>/i : /<\/item>/i;
    const items = [];
    const nowMs = Date.now();

    for (let i = 1; i < blocks.length && items.length < maxItems; i++) {
      const chunk = blocks[i].split(endTagRegex)[0];
      const titleMatch = chunk.match(/<title(?:\s+[^>]*)?>([\s\S]*?)<\/title>/i);
      let link = '';
      if (isAtom) {
        const alt = chunk.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i)
          || chunk.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["'][^>]*\/?>/i)
          || chunk.match(/<link[^>]+href=["']([^"']+)["'][^>]*\/?>/i);
        link = alt ? alt[1].replace(/&amp;/g, '&').trim() : '';
      } else {
        const lm = chunk.match(/<link(?:\s+[^>]*)?>([\s\S]*?)<\/link>/i);
        link = lm ? cleanText(lm[1]) : '';
      }
      const dateMatch = chunk.match(/<(?:pubDate|published|updated|dc:date)(?:\s+[^>]*)?>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/i);
      const dateStr = dateMatch ? cleanText(dateMatch[1]) : null;
      if (!isFreshEnough(dateStr, nowMs)) continue;

      const descMatch = chunk.match(/<description(?:\s+[^>]*)?>([\s\S]*?)<\/description>/i)
        || chunk.match(/<content:encoded(?:\s+[^>]*)?>([\s\S]*?)<\/content:encoded>/i)
        || chunk.match(/<summary(?:\s+[^>]*)?>([\s\S]*?)<\/summary>/i)
        || chunk.match(/<content(?:\s+[^>]*)?>([\s\S]*?)<\/content>/i);
      const encContentMatch = chunk.match(/<content:encoded(?:\s+[^>]*)?>([\s\S]*?)<\/content:encoded>/i)
        || chunk.match(/<content(?:\s+[^>]*)?>([\s\S]*?)<\/content>/i);

      const title = cleanText(titleMatch ? titleMatch[1] : '');
      const rawDesc = [descMatch ? descMatch[1] : '', encContentMatch ? encContentMatch[1] : ''].join('\n');
      const desc = cleanText(descMatch ? descMatch[1] : '');
      if (!title || !link) continue;

      const imageUrls = [];
      let videoUrl = null;
      const addImg = (raw) => {
        const u = cleanMediaUrl(raw);
        if (u && isValidImageUrl(u) && !imageUrls.includes(u) && imageUrls.length < 6) imageUrls.push(u);
      };
      const unescapedChunk = unescapeEntities(chunk);
      for (const m of unescapedChunk.matchAll(/<enclosure[^>]+url=["']([^"']+)["'][^>]*>/gi)) {
        if (m[0].toLowerCase().includes('video') || /\.mp4(\?|$)/i.test(m[1])) {
          if (!videoUrl && isValidVideoUrl(m[1])) videoUrl = cleanMediaUrl(m[1]);
        } else {
          addImg(m[1]);
        }
      }
      for (const m of unescapedChunk.matchAll(/<media:(?:content|thumbnail)[^>]+url=["']([^"']+)["'][^>]*>/gi)) {
        if (m[0].toLowerCase().includes('video') || /\.mp4(\?|$)/i.test(m[1])) {
          if (!videoUrl && isValidVideoUrl(m[1])) videoUrl = cleanMediaUrl(m[1]);
        } else {
          addImg(m[1]);
        }
      }
      for (const m of unescapedChunk.matchAll(/<img[^>]+src=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/gi)) {
        addImg(m[1]);
      }

      const externalLinks = extractExternalLinks(rawDesc);
      if (isValidExternalLink(link) && !externalLinks.some((u) => canonicalizeUrl(u) === canonicalizeUrl(link))) {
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
        videoUrl,
        externalLinks: externalLinks.slice(0, 5),
        date: dateStr,
        hash: hashString(`${canonicalizeUrl(link) || link}_${title}`),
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
    const nowMs = Date.now();
    for (let i = 1; i < widgets.length; i++) {
      const chunk = widgets[i];
      const dpMatch = chunk.match(/data-post="([^"/]+)\/(\d+)"/i);
      if (!dpMatch) continue;
      const dateMatch = chunk.match(/datetime="([^"]+)"/);
      const dateStr = dateMatch ? dateMatch[1] : null;
      if (!isFreshEnough(dateStr, nowMs)) continue;

      const postUrl = `https://t.me/${dpMatch[1]}/${dpMatch[2]}`;
      const textMatch = chunk.match(/<div class="tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
      const rawText = textMatch ? textMatch[1] : '';
      const plain = cleanText(rawText);
      if (!plain || plain.length < 25) continue;

      const imageUrls = [];
      const addImg = (raw) => {
        const u = cleanMediaUrl(raw);
        if (u && isValidImageUrl(u) && !imageUrls.includes(u) && imageUrls.length < 10) imageUrls.push(u);
      };
      for (const m of chunk.matchAll(/class="[^"]*tgme_widget_message_photo_wrap[^"]*"[^>]*style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)/gi)) addImg(m[1]);
      for (const m of chunk.matchAll(/style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)[^"]*class="[^"]*tgme_widget_message_photo_wrap/gi)) addImg(m[1]);
      if (imageUrls.length === 0) {
        const vp = chunk.match(/<video[^>]+poster=["']([^"']+)["']/i)
          || chunk.match(/class="[^"]*tgme_widget_message_video_thumb[^"]*"[^>]*style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)/i)
          || chunk.match(/class="[^"]*link_preview_image[^"]*"[^>]*style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)/i);
        if (vp?.[1]) addImg(vp[1]);
      }

      let videoUrl = null;
      if (!/tgme_widget_message_roundvideo|tgme_widget_message_sticker/i.test(chunk)) {
        const vs = chunk.match(/<video[^>]+src=["']([^"']+)["']/i);
        if (vs?.[1] && isValidVideoUrl(cleanMediaUrl(vs[1]))) videoUrl = cleanMediaUrl(vs[1]);
      }

      const previewLink = chunk.match(/<a[^>]*class="[^"]*tgme_widget_message_link_preview[^"]*"[^>]*href="([^"]+)"/i)
        || chunk.match(/<a[^>]*href="([^"]+)"[^>]*class="[^"]*tgme_widget_message_link_preview[^"]*"/i);
      const linkScope = previewLink ? `${rawText}\n<a href="${previewLink[1]}">preview</a>` : rawText;
      const externalLinks = extractExternalLinks(linkScope);

      items.push({
        sourceType: 'telegram',
        sourceName: `@${cleanHandle}`,
        url: postUrl,
        title: plain.slice(0, 75).split('\n')[0],
        originalTitle: plain.slice(0, 75).split('\n')[0],
        content: plain.slice(0, 1500),
        imageUrl: imageUrls[0] || null,
        imageUrls,
        videoUrl,
        externalLinks,
        date: dateStr,
        hash: hashString(`${cleanHandle}_${dpMatch[2]}_${plain.slice(0, 50)}`),
      });
    }
    return items.slice(-maxPosts);
  } catch {
    return [];
  }
}

async function extractArticleMedia(articleUrl) {
  const out = { imageUrl: null, imageUrls: [], videoUrl: null };
  if (!articleUrl || !/^https?:\/\//i.test(articleUrl) || articleUrl.includes('t.me/')) return out;
  try {
    const res = await fetch(articleUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return out;
    const html = await res.text();
    const addImg = (raw) => {
      const u = cleanMediaUrl(raw);
      if (u && isValidImageUrl(u) && !out.imageUrls.includes(u) && out.imageUrls.length < 4) out.imageUrls.push(u);
    };
    for (const m of html.matchAll(/property=["']og:image["']\s+content=["']([^"']+)["']/gi)) addImg(m[1]);
    for (const m of html.matchAll(/content=["']([^"']+)["']\s+property=["']og:image["']/gi)) addImg(m[1]);
    for (const m of html.matchAll(/name=["']twitter:image["']\s+content=["']([^"']+)["']/gi)) addImg(m[1]);
    const ogVid = html.match(/property=["']og:video(?::secure_url|:url)?["']\s+content=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
    if (ogVid?.[1] && isValidVideoUrl(ogVid[1])) out.videoUrl = cleanMediaUrl(ogVid[1]);
    out.imageUrl = out.imageUrls[0] || null;
  } catch {}
  return out;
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
  const { user, keys, customProviders, nowSec } = userBundle;
  const now = nowSec || Math.floor(Date.now() / 1000);
  const cpMap = new Map(customProviders.map((cp) => [cp.slug, cp]));
  const nonDead = keys.filter((k) => k.status !== 'dead');

  // Prefer ACTIVE keys first (by sortOrder ASC), then expired cooldown keys, and skip still-cooling keys unless none left
  const activeKeys = nonDead
    .filter((k) => k.status === 'active' || !k.cooldownUntil || k.cooldownUntil <= now)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || (a.id - b.id));
  const coolingKeys = nonDead
    .filter((k) => k.status === 'cooldown' && k.cooldownUntil > now)
    .sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0));
  const orderedKeys = activeKeys.length > 0 ? activeKeys : coolingKeys.slice(0, 1);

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
          max_tokens: 800,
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
        if (keyRow.status !== 'active') {
          await runTg({ mode: 'mark_key_result', keyId: keyRow.id, success: true, statusCode: 200 }).catch(() => {});
        }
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

    // Step 1: Fast DB snapshot from tgcloud (14-day hashes, 30-day active URLs/titles, auto-recovered keys)
    const prep = await runTg({ mode: 'prepare_scan', maxSources: 6 });
    const userBundles = prep?.users || [];
    if (userBundles.length === 0) return;

    for (const bundle of userBundles) {
      const { user, draftOnly, sources: userSources, recentHashes, recentUrls, recentTitles, todayStats } = bundle;
      const hashSet = new Set(recentHashes || []);
      const urlSet = new Set((recentUrls || []).map(canonicalizeUrl).filter(Boolean));
      const workingTitles = [...(recentTitles || [])];

      // Step 2: Harvest all 6 sources IN PARALLEL (with strict 5-day freshness filter!)
      const harvestLists = await Promise.all(
        userSources.map((src) =>
          src.type === 'rss'
            ? harvestRss(src.urlOrHandle, src.name, 4)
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
          if (isDuplicateCandidate(item, urlSet, workingTitles, candidates, 0.42)) {
            await runTg({ mode: 'publish_item', userId: user.tgId, item: { ...item, rejected: true }, draftOnly }).catch(() => {});
            hashSet.add(item.hash);
            continue;
          }
          candidates.push(item);
          hashSet.add(item.hash);
        }
      }

      // If no fresh items found, try flushing 1 eligible queued draft during daytime to keep regular hourly cadence
      if (candidates.length === 0) {
        if (!draftOnly && user.autoPublish) {
          await runTg({ mode: 'flush_draft', userId: user.tgId }).catch(() => {});
        }
        continue;
      }

      // Step 3: Enrich missing photos/videos with og:image right inside Cloudflare Worker!
      await Promise.allSettled(
        candidates
          .filter((item) => !item.imageUrl && item.url && !item.url.includes('t.me/'))
          .map(async (item) => {
            const media = await extractArticleMedia(item.url);
            if (media.videoUrl && !item.videoUrl) item.videoUrl = media.videoUrl;
            if (media.imageUrls.length > 0) {
              item.imageUrls = media.imageUrls;
              item.imageUrl = media.imageUrls[0];
            }
          })
      );

      // Step 4: Rewrite candidates via AI in Cloudflare Worker + strict post-rewrite dedup
      let publishedThisTick = false;
      const systemPrompt = 'تو سردبیر حرفه‌ای کانال خبری هوش مصنوعی و تکنولوژی فارسی هستی. دقیق، روان، واقعی و آماده برای ترجمه خودکار تلگرام بنویس.';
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
قوانین مهم:
- importance=5 و viralScore>=9 فقط برای عرضه مدل‌های بزرگ یا خبرهای واقعاً فوری (خبرهای معمولی 3 یا 4).
- تبلیغات، فروش اکانت/اشتراک، لینک‌های کوتاه‌شده مشکوک، و اخبار نامرتبط مثل سیاهچاله، سفر/کشور، قیمت طلا یا سیاست آمریکا را isAd/isOffTopic=true کن.
- فقط از لینک‌های بالا برای resourceUrl استفاده کن و هیچ لینکی از خودت نساز.`;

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
        if (parsed.resourceUrl && (item.externalLinks || []).some((l) => canonicalizeUrl(l) === canonicalizeUrl(parsed.resourceUrl))) {
          resourceUrl = parsed.resourceUrl;
        }

        // Post-rewrite dedup check on AI title + resourceUrl (catches same story across different sources/titles!)
        if (isDuplicateCandidate({ url: item.url, sourceUrl: item.url, resourceUrl, title: item.title, originalTitle: item.originalTitle, aiTitle: parsed.title }, urlSet, workingTitles, [], 0.42)) {
          await runTg({
            mode: 'publish_item',
            userId: user.tgId,
            item: { ...item, rejected: true },
            draftOnly,
          }).catch(() => {});
          continue;
        }

        const pubRes = await runTg({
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

        workingTitles.push({ originalTitle: item.originalTitle, aiTitle: parsed.title, sourceUrl: item.url });
        if (resourceUrl) urlSet.add(canonicalizeUrl(resourceUrl));
        if (item.url) urlSet.add(canonicalizeUrl(item.url));
        if (pubRes?.status === 'published') publishedThisTick = true;
      }

      // If no fresh post published this tick during daytime, flush 1 eligible queued draft to keep hourly cadence steady
      if (!publishedThisTick && !draftOnly && user.autoPublish) {
        const nowSec = bundle.nowSec || Math.floor(Date.now() / 1000);
        if (!todayStats?.lastPublishedAt || nowSec - todayStats.lastPublishedAt >= 2700) {
          await runTg({ mode: 'flush_draft', userId: user.tgId }).catch(() => {});
        }
      }
    }
  },
};
