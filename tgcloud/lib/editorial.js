/**
 * Smart Editorial & Engagement Gatekeeper
 * Evaluates whether a news item should be auto-published based on:
 * - Weighted composite score (importance, viralScore, media & primary source bonuses)
 * - Dynamic daily pacing (raises required score as daily quota fills)
 * - Per-source diversity cap (max 3 published posts per source per day)
 * - Minimum spacing between non-breaking posts (45 minutes between separate cron runs,
 *   with daytime catch-up allowance of up to 2 posts/run or 3 if >3h since last post)
 * - Breaking news override (importance >= 5 && viralScore >= 9)
 */

const PRIMARY_TECH_SOURCES = [
  'openai',
  'google ai',
  'blog.google',
  'deepmind',
  'anthropic',
  'hugging face',
  'huggingface',
  'meta ai',
  'nvidia',
  'microsoft',
  'techcrunch',
  'the verge',
  'theverge',
  'ars technica',
  'arstechnica',
  'mit technology review',
  'technologyreview',
  'the decoder',
  'the-decoder',
  'venturebeat',
  'marktechpost',
  'wired',
  'zoomit',
];

function getMediaRichnessBonus(item) {
  if (!item) return 0;
  if (item.videoUrl) return 0.75; // Short video has highest stop-rate in Telegram Explore ("For You")
  let photoCount = 0;
  if (Array.isArray(item.imageUrls) && item.imageUrls.length > 0) {
    photoCount = item.imageUrls.length;
  } else if (Array.isArray(item.mediaUrls) && item.mediaUrls.length > 0) {
    photoCount = item.mediaUrls.length;
  } else if (typeof item.mediaUrls === 'string') {
    const trimmed = item.mediaUrls.trim();
    if (trimmed.startsWith('[') && trimmed.length > 2) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) photoCount = parsed.length;
      } catch {
        photoCount = 1;
      }
    }
  }
  if (photoCount >= 2) return 0.6; // Multi-photo album
  if (photoCount === 1 || item.imageUrl) return 0.5; // Single cover photo
  return 0;
}

function isPrimaryTechSource(item) {
  if (!item) return false;
  const hay = `${item.sourceName || ''} ${item.sourceUrl || ''} ${item.url || ''}`.toLowerCase();
  if (!hay.trim()) return false;
  return PRIMARY_TECH_SOURCES.some((kw) => hay.includes(kw));
}

function getSourceCountToday(bySource, sourceName) {
  if (!bySource || typeof bySource !== 'object' || !sourceName) return 0;
  const key = String(sourceName).trim().toLowerCase();
  if (typeof bySource[key] === 'number') return bySource[key];
  if (typeof bySource[sourceName] === 'number') return bySource[sourceName];
  for (const [k, v] of Object.entries(bySource)) {
    if (k.trim().toLowerCase() === key && typeof v === 'number') {
      return v;
    }
  }
  return 0;
}

/**
 * Evaluates whether a candidate post should be published right now.
 * @param {object} params
 * @param {object} params.item - News item or draft post
 * @param {number|null} params.importance - 1..5 editorial importance
 * @param {number|null} params.viralScore - 1..10 engagement/viral potential
 * @param {object} params.todayStats - { totalToday, lastPublishedAt, bySource }
 * @param {object} params.user - User record with maxPostsPerDay, minEditorialScore
 * @param {number} [params.nowSec] - Current unix timestamp in seconds
 * @param {number} [params.batchPublishedCount=0] - Number of posts already published in this scan run
 * @param {number|null} [params.preRunLastPublishedAt=null] - lastPublishedAt captured before this scan run started
 * @returns {{ shouldPublish: boolean, compositeScore: number, requiredScore: number, reason: string }}
 */
export function evaluateEditorialDecision({
  item = {},
  importance = null,
  viralScore = null,
  todayStats = {},
  user = {},
  nowSec = Math.floor(Date.now() / 1000),
  batchPublishedCount = 0,
  preRunLastPublishedAt = null,
} = {}) {
  const rawImp = importance !== null && importance !== undefined ? Number(importance) : Number(item?.importance);
  const imp = Number.isFinite(rawImp) && rawImp >= 1 ? Math.min(5, Math.max(1, rawImp)) : 3;

  const rawViral = viralScore !== null && viralScore !== undefined ? Number(viralScore) : NaN;
  const viral = Number.isFinite(rawViral) && rawViral >= 1 ? Math.min(10, Math.max(1, rawViral)) : imp * 2;

  const maxPostsPerDay = Number(user?.maxPostsPerDay) > 0 ? Number(user.maxPostsPerDay) : 10;
  const baseMinScore = Number(user?.minEditorialScore) > 0 ? Number(user.minEditorialScore) : 6;

  const totalToday = Number(todayStats?.totalToday) || 0;
  const ratio = maxPostsPerDay > 0 ? totalToday / maxPostsPerDay : 0;

  const mediaBonus = getMediaRichnessBonus(item);
  const textOnlyExplorePenalty = mediaBonus === 0 && ratio >= 0.5 ? -0.5 : 0;
  const sourceBonus = isPrimaryTechSource(item) ? 0.5 : 0;

  const rawComposite = (imp * 2) * 0.5 + viral * 0.4 + mediaBonus + textOnlyExplorePenalty + sourceBonus;
  const compositeScore = Math.round(Math.min(10, Math.max(1, rawComposite)) * 100) / 100;

  let requiredScore = baseMinScore;
  if (ratio >= 0.8) {
    requiredScore += 1;
  } else if (ratio >= 0.5) {
    requiredScore += 0.5;
  }
  requiredScore = Math.round(requiredScore * 100) / 100;

  const lastPublishedAt = Number(todayStats?.lastPublishedAt) || 0;
  const effectivePreRunLastPub =
    preRunLastPublishedAt !== null && preRunLastPublishedAt !== undefined
      ? Number(preRunLastPublishedAt) || 0
      : lastPublishedAt;
  const isBreaking = imp >= 5 && viral >= 9;

  // Breaking news (importance >= 5 && viralScore >= 9) bypasses daily cap, per-source cap, and 45-min spacing,
  // but still enforces a minimum 5-minute (300s) burst-protection spacing.
  if (isBreaking) {
    if (lastPublishedAt > 0 && nowSec - lastPublishedAt < 300) {
      return {
        shouldPublish: false,
        compositeScore,
        requiredScore,
        reason: 'breaking_min_spacing',
      };
    }
    return {
      shouldPublish: true,
      compositeScore,
      requiredScore,
      reason: 'breaking_override',
    };
  }

  // 1. Daily budget cap
  if (totalToday >= maxPostsPerDay) {
    return {
      shouldPublish: false,
      compositeScore,
      requiredScore,
      reason: 'daily_cap_reached',
    };
  }

  // 2. Per-source diversity cap (max 3 per source per day)
  const sourceCount = getSourceCountToday(todayStats?.bySource, item?.sourceName);
  if (sourceCount >= 3) {
    return {
      shouldPublish: false,
      compositeScore,
      requiredScore,
      reason: 'source_cap_reached',
    };
  }

  // 3. Minimum 45-minute (2700s) spacing between separate cron runs,
  //    with daytime batch catch-up allowance: up to 2 posts per run (or 3 if >3h since last post before run).
  const isCatchUp = effectivePreRunLastPub === 0 || nowSec - effectivePreRunLastPub > 3 * 3600;
  const maxBatchAllowance = isCatchUp ? 3 : 2;
  const inBatchCatchUp =
    batchPublishedCount > 0 &&
    batchPublishedCount < maxBatchAllowance &&
    (effectivePreRunLastPub === 0 || nowSec - effectivePreRunLastPub >= 2700);

  if (!inBatchCatchUp) {
    const refLastPub = batchPublishedCount === 0 ? effectivePreRunLastPub : lastPublishedAt;
    if (refLastPub > 0 && nowSec - refLastPub < 2700) {
      return {
        shouldPublish: false,
        compositeScore,
        requiredScore,
        reason: 'min_spacing',
      };
    }
  }

  // 4. Dynamic editorial score threshold
  if (compositeScore < requiredScore) {
    return {
      shouldPublish: false,
      compositeScore,
      requiredScore,
      reason: 'below_editorial_threshold',
    };
  }

  return {
    shouldPublish: true,
    compositeScore,
    requiredScore,
    reason: 'approved',
  };
}
