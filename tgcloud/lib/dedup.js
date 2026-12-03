/**
 * Pure-JS URL Canonicalization, Pre-LLM Ad/Spam Filter, and Fuzzy Deduplication
 * (No WebCrypto, no dynamic import, tgcloud-compatible)
 */

const TRACKING_PARAMS = new Set(['ref', 'fbclid', 'gclid']);

/**
 * Normalizes a URL for deduplication:
 * - Lowercases scheme & host
 * - Strips leading `www.`
 * - Strips `utm_*`, `ref`, `fbclid`, `gclid` query params
 * - Strips URL hash (`#...`)
 * - Strips trailing slash from pathname
 */
export function canonicalizeUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const port = parsed.port ? `:${parsed.port}` : '';

    // Filter out tracking parameters
    const keptParams = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_PARAMS.has(lowerKey)) continue;
      keptParams.push([key, value]);
    }
    keptParams.sort((a, b) => a[0].localeCompare(b[0]));

    const search = keptParams.length > 0
      ? '?' + keptParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
      : '';

    const pathname = parsed.pathname.replace(/\/+$/, '');

    return `${protocol}//${hostname}${port}${pathname}${search}`;
  } catch {
    return trimmed
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

const AD_SPAM_PATTERNS = [
  // VPN / Proxy ads (Persian & English)
  /فیلتر\s*شکن/i,
  /پروکسی\s*(?:رایگان|پرسرعت|جدید|قوی|تلگرام)/i,
  /(?:خرید|فروش|دانلود|کانفیگ)\s*(?:رایگان\s*)?(?:vpn|v2ray|فیلترشکن|پروکسی)/i,
  /(?:وی\s*پی\s*ان|وی‌پی‌ان)\s*(?:رایگان|پرسرعت|قوی|نامحدود|تست)/i,
  /\b(?:free|cheap|buy|best)\s+(?:vpn|proxy)\b/i,

  // VIP channel / paid membership ads
  /کانال\s*(?:ویژه|vip)/i,
  /عضویت\s*(?:ویژه|vip|در\s*کانال\s*ویژه)/i,
  /\bvip\s*(?:channel|group|signals?|membership)\b/i,
  /\bjoin\s+(?:our\s+)?vip\b/i,

  // Dollar income / get-rich-quick ads
  /درآمد\s*دلاری/i,
  /کسب\s*درآمد\s*(?:دلاری|میلیونی|در\s*منزل)/i,
  /\bdollar\s+income\b/i,

  // Explicit advertising / course discount / store & subscription promos
  /سفارش\s*تبلیغ/i,
  /تعرفه\s*تبلیغ/i,
  /پذیرش\s*تبلیغ/i,
  /تبلیغات\s*(?:ارزان|در\s*کانال|پذیرفته)/i,
  /#تبلیغ(?:ات)?(?:\s|$)/i,
  /تخفیف\s*ویژه/i,
  /ثبت\s*نام\s*دوره\s*(?:با\s*تخفیف|ویژه)/i,
  /کد\s*تخفیف/i,
  /خرید\s*اشتراک/i,
  /اکانت\s*پلاس/i,
  /فروشگاه/i,
  /brandup\s*store/i,
];

/**
 * Pure-JS pre-LLM filter returning true for obvious Telegram promotional ads & spam.
 */
export function isLikelyAdOrSpam(title = '', content = '') {
  const combined = `${title || ''}\n${content || ''}`.trim();
  if (!combined) return false;

  for (const pattern of AD_SPAM_PATTERNS) {
    if (pattern.test(combined)) {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes Persian + English text for similarity comparison.
 */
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

/**
 * Extracts word tokens (length >= 2) as a Set.
 */
function extractWordSet(normalized) {
  if (!normalized) return new Set();
  const words = normalized.split(' ').filter((w) => w.length >= 2);
  return new Set(words);
}

/**
 * Extracts character 3-grams from normalized text as a Set.
 */
function extractTrigramSet(normalized) {
  const compact = normalized.replace(/\s+/g, ' ');
  const trigrams = new Set();
  if (compact.length < 3) {
    if (compact.length > 0) trigrams.add(compact);
    return trigrams;
  }
  for (let i = 0; i <= compact.length - 3; i++) {
    trigrams.add(compact.slice(i, i + 3));
  }
  return trigrams;
}

function jaccard(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const item of smaller) {
    if (larger.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Computes normalized Persian+English word-token & 3-gram Jaccard similarity in [0, 1].
 */
export function computeTextSimilarity(textA, textB) {
  const normA = normalizeText(textA);
  const normB = normalizeText(textB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const wordSim = jaccard(extractWordSet(normA), extractWordSet(normB));
  const trigramSim = jaccard(extractTrigramSet(normA), extractTrigramSet(normB));

  return 0.55 * wordSim + 0.45 * trigramSim;
}

/**
 * Checks whether a candidate item is a duplicate of any recent post by:
 * 1. Canonical URL match
 * 2. Text similarity of candidate title/content against recent post's originalTitle or aiTitle >= threshold
 */
export function isDuplicateOfRecentPosts(candidate, recentPosts, threshold = 0.42) {
  if (!candidate || !Array.isArray(recentPosts) || recentPosts.length === 0) {
    return false;
  }

  const candidateUrl = canonicalizeUrl(candidate.url);
  const candidateTitle = candidate.title || '';
  const candidateContent = candidate.content ? candidate.content.slice(0, 220) : '';

  for (const post of recentPosts) {
    if (!post) continue;

    // 1. Canonical URL match
    if (candidateUrl) {
      const postUrl = canonicalizeUrl(post.url || post.sourceUrl || post.originalUrl || '');
      if (postUrl && postUrl === candidateUrl) {
        return true;
      }
    }

    // 2. Fuzzy title/content similarity against originalTitle & aiTitle
    const targets = [post.originalTitle, post.aiTitle].filter(Boolean);
    for (const target of targets) {
      if (candidateTitle && computeTextSimilarity(candidateTitle, target) >= threshold) {
        return true;
      }
      if (candidateContent && computeTextSimilarity(candidateContent, target) >= threshold) {
        return true;
      }
    }
  }

  return false;
}
