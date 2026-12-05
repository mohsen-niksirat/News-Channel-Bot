/**
 * Channel Tone Profiles (Channel Personality Engine)
 * Defines built-in writing styles and instructions appended to AI prompts.
 */

export const TONE_PROFILES = {
  standard: {
    id: 'standard',
    name: 'خبری روان',
    icon: '📰',
    desc: 'سبک روزنامه‌نگاری حرفه‌ای، روان، شیوا و خوانا برای عموم مخاطبان.',
    promptInstruction: 'Write in a fluent, journalistic, and clear Persian tone. Balance neutrality with engaging narrative flow. Avoid overly dense academic phrasing.',
  },
  formal: {
    id: 'formal',
    name: 'رسمی و تحلیلی',
    icon: '🏛️',
    desc: 'سبک رسمی، دقیق و تحلیل‌محور با واژگان دقیق و موقر.',
    promptInstruction: 'Write in a formal, highly authoritative, and analytical Persian tone. Use dignified and precise vocabulary suitable for technical and economic analysis.',
  },
  energetic: {
    id: 'energetic',
    name: 'پرانرژی و جذاب',
    icon: '⚡',
    desc: 'سبک هیجان‌انگیز، جذاب و پرانرژی با تیترهای داغ و تعاملی.',
    promptInstruction: 'Write in an energetic, exciting, and highly engaging Persian tone. Use dynamic verbs, strong narrative hooks, and captivating modern phrasing.',
  },
  concise: {
    id: 'concise',
    name: 'فشرده و تیترمحور',
    icon: '🎯',
    desc: 'سبک بسیار کوتاه، سریع و تیترمحور مناسب مطالعه در ۳۰ ثانیه.',
    promptInstruction: 'Write in an ultra-concise, rapid-fire bullet-point Persian tone. Strip away all fluff. Deliver the core facts and numbers immediately.',
  },
  custom: {
    id: 'custom',
    name: 'شخصی‌سازی‌شده (دلخواه)',
    icon: '✏️',
    desc: 'دستور اختصاصی تعریف‌شده توسط کاربر (تا ۳۰۰ کاراکتر).',
    promptInstruction: null,
  },
};

export function getToneSystemPrompt(user) {
  const profileKey = user?.toneProfile || 'standard';
  const profile = TONE_PROFILES[profileKey] || TONE_PROFILES.standard;

  if (profileKey === 'custom' && user?.toneCustom && user.toneCustom.trim().length > 0) {
    const safeCustom = user.toneCustom.trim().slice(0, 300);
    return `\n\nStyle and Tone Directive: ${safeCustom}`;
  }

  if (profile.promptInstruction) {
    return `\n\nStyle and Tone Directive: ${profile.promptInstruction}`;
  }

  return `\n\nStyle and Tone Directive: ${TONE_PROFILES.standard.promptInstruction}`;
}

function validateAiResourceUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const clean = rawUrl.trim();
  if (!/^https?:\/\/[^\s<>"')]+$/i.test(clean)) return '';
  if (clean.length < 12 || clean.length > 500) return '';
  const lower = clean.toLowerCase();
  if (/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me|telegram\.org|telesco\.pe)(?:\/|$|\?|#)/i.test(lower)) {
    return '';
  }
  const pathPart = lower.split(/[?#]/)[0];
  if (/\.(?:jpg|jpeg|png|gif|webp|svg|ico|mp4|webm|mov|mp3|wav|tgs)$/i.test(pathPart)) {
    return '';
  }
  return clean;
}

/**
 * Robust JSON & Legacy parser for AI rewritten news.
 * Extracts JSON blocks, cleans Markdown fences, and supports legacy fallback.
 */
export function parseAiNewsJson(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return {
      success: false,
      title: '',
      summary: '',
      details: '',
      importance: null,
      viralScore: null,
      category: null,
      isAd: false,
      isOffTopic: false,
      whyItMatters: '',
      discussionPrompt: '',
      tags: [],
      resourceUrl: '',
      resourceLabel: '',
      mode: 'empty',
    };
  }

  // 1. Clean thinking tags if model outputs <thought>...</thought>
  const clean = rawText.replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();

  // 2. Try extracting JSON block {...}
  let jsonStr = null;
  const fencedMatch = clean.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fencedMatch) {
    const candidate = fencedMatch[1].trim();
    const braceMatch = candidate.match(/\{[\s\S]*\}/);
    jsonStr = braceMatch ? braceMatch[0] : candidate;
  } else {
    const braceMatch = clean.match(/\{[\s\S]*\}/);
    if (braceMatch) {
      jsonStr = braceMatch[0];
    }
  }

  if (jsonStr) {
    try {
      const parsed = JSON.parse(jsonStr);
      if (parsed && typeof parsed === 'object') {
        const title = (parsed.title || '').trim();
        const summary = (parsed.summary || '').trim();

        if (title || summary) {
          let detailsText = '';
          if (Array.isArray(parsed.details)) {
            detailsText = parsed.details
              .map((d) => String(d).replace(/^[•\-\*]\s*/, '').trim())
              .filter(Boolean)
              .map((d) => `• ${d}`)
              .join('\n');
          } else if (parsed.details) {
            detailsText = String(parsed.details).trim();
          }

          let importance = null;
          if (parsed.importance !== undefined && parsed.importance !== null) {
            const num = parseInt(parsed.importance, 10);
            if (!isNaN(num)) {
              importance = Math.max(1, Math.min(5, num));
            }
          }

          let viralScore = null;
          const rawViral = parsed.viralScore !== undefined ? parsed.viralScore : parsed.viral_score;
          if (rawViral !== undefined && rawViral !== null) {
            const vNum = parseInt(rawViral, 10);
            if (!isNaN(vNum)) {
              viralScore = Math.max(1, Math.min(10, vNum));
            }
          }
          if (viralScore === null && importance !== null) {
            viralScore = Math.max(1, Math.min(10, importance * 2));
          }

          let category = null;
          if (parsed.category && typeof parsed.category === 'string') {
            const cleanCat = parsed.category.toLowerCase().trim();
            const valid = ['tech', 'economy', 'sport', 'world', 'social', 'culture', 'science', 'other'];
            if (valid.includes(cleanCat)) {
              category = cleanCat;
            }
          }

          const isAd = Boolean(parsed.isAd || parsed.is_ad);
          const isOffTopic = Boolean(parsed.isOffTopic || parsed.is_off_topic);
          const whyItMatters = typeof parsed.whyItMatters === 'string'
            ? parsed.whyItMatters.trim()
            : (typeof parsed.why_it_matters === 'string' ? parsed.why_it_matters.trim() : '');
          const discussionPrompt = typeof parsed.discussionPrompt === 'string'
            ? parsed.discussionPrompt.trim()
            : (typeof parsed.discussion_prompt === 'string' ? parsed.discussion_prompt.trim() : '');
          const tags = Array.isArray(parsed.tags)
            ? parsed.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
            : [];
          const rawResourceUrl = parsed.resourceUrl !== undefined ? parsed.resourceUrl : parsed.resource_url;
          const resourceUrl = validateAiResourceUrl(rawResourceUrl);
          const rawResourceLabel = parsed.resourceLabel !== undefined ? parsed.resourceLabel : parsed.resource_label;
          const resourceLabel = resourceUrl && typeof rawResourceLabel === 'string'
            ? rawResourceLabel.trim().slice(0, 60)
            : '';

          return {
            success: true,
            title,
            summary,
            details: detailsText,
            importance,
            viralScore,
            category,
            isAd,
            isOffTopic,
            whyItMatters,
            discussionPrompt,
            tags,
            resourceUrl,
            resourceLabel,
            mode: 'json',
          };
        }
      }
    } catch (e) {
      // JSON parse failed, proceed to legacy regex
    }
  }

  // 3. Legacy Regex Fallback: [TITLE]: / [SUMMARY]: / [DETAILS]:
  const tMatch = clean.match(/\[TITLE\]:?\s*([^\n]+)/i);
  const sMatch = clean.match(/\[SUMMARY\]:?\s*([\s\S]*?)(?=\[DETAILS\]|$)/i);
  const dMatch = clean.match(/\[DETAILS\]:?\s*([\s\S]*?)$/i);

  if (tMatch) {
    const title = tMatch[1].trim();
    const summary = sMatch ? sMatch[1].trim() : clean.slice(0, 180);
    const details = dMatch ? dMatch[1].trim() : '';

    return {
      success: true,
      title,
      summary,
      details,
      importance: null,
      viralScore: null,
      category: null,
      isAd: false,
      isOffTopic: false,
      whyItMatters: '',
      discussionPrompt: '',
      tags: [],
      resourceUrl: '',
      resourceLabel: '',
      mode: 'legacy',
    };
  }

  // 4. Raw text fallback
  const firstLine = clean.split('\n')[0].replace(/^[#*>\-\s]+/, '').trim();
  return {
    success: false,
    title: firstLine.length > 5 ? firstLine.slice(0, 80) : clean.slice(0, 80),
    summary: clean.slice(0, 200),
    details: '',
    importance: null,
    category: null,
    isAd: false,
    isOffTopic: false,
    whyItMatters: '',
    discussionPrompt: '',
    tags: [],
    resourceUrl: '',
    resourceLabel: '',
    mode: 'raw',
  };
}
