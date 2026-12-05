/**
 * Rich Post Studio Engine (Inspired by RasaRichBot & Telegram Bot API 10.3)
 * Produces editorial-grade channel posts with expandable quotes, spoiler tags, and fail-safe publishing.
 */

import { api } from 'sdk';
import { isValidNewsImageUrl, isValidNewsVideoUrl, isValidExternalResourceUrl } from 'lib/harvester';

/**
 * Escapes characters for Telegram HTML parse mode
 */
export function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Strips HTML tags down to safe basic tags or plain text for fallback retry
 */
export function stripToBasicHtml(html) {
  return String(html || '')
    .replace(/<blockquote expandable>/gi, '<blockquote>')
    .replace(/<\/?(tg-spoiler|tg-emoji|tg-button|tg-button-row|mark|figure|figcaption)[^>]*>/gi, '');
}

export function stripAllHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/**
 * Builds an editorial magazine-style post from AI summary
 */
export function buildEditorialPost({
  title,
  summary,
  deepDive = '',
  sourceName = '',
  sourceUrl = '',
  footerText = '📢 @MyLeitner',
  useExpandable = true,
}) {
  const safeTitle = escHtml(title);
  const safeSummary = escHtml(summary);
  const safeDeepDive = escHtml(deepDive);
  const safeSource = escHtml(sourceName || 'منبع');
  const safeFooter = escHtml(footerText);

  let post = `⚡ <b>${safeTitle}</b>\n\n`;
  post += `${safeSummary}\n\n`;

  if (safeDeepDive) {
    if (useExpandable) {
      post += `<blockquote expandable><b>🔍 جزئیات تکمیلی:</b>\n${safeDeepDive}</blockquote>\n\n`;
    } else {
      post += `<blockquote><b>🔍 جزئیات تکمیلی:</b>\n${safeDeepDive}</blockquote>\n\n`;
    }
  }

  if (safeFooter) {
    post += `──────────────\n${safeFooter}`;
  }

  return post.trim();
}

/**
 * Builds an aggregated hourly news bulletin when multiple news items arrive
 */
export function buildBulletinPost({
  bulletinTitle = '',
  items = [],
  footerText = '📢 @MyLeitner',
  useExpandable = true,
  showSourceLink = true,
}) {
  const nowStr = new Date().toLocaleTimeString('fa-IR', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit' });
  const dateStr = new Date().toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran' });
  const safeTitle = escHtml(bulletinTitle || `🗞️ گزیده مهم‌ترین رویدادها (ساعت ${nowStr})`);
  const includeSource = showSourceLink !== false && showSourceLink !== 0;

  let post = `<b>${safeTitle}</b>\n`;
  post += `📅 <i>${dateStr}</i>\n`;
  post += `──────────────────\n\n`;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const safeItemTitle = escHtml(item.aiTitle || item.originalTitle || item.title);
    const safeSummary = escHtml(item.aiSummary || item.summary || '');
    const safeSrc = escHtml(item.sourceName || 'منبع خبر');
    const link = item.sourceUrl || item.url || '';
    const rawResUrl = (item.resourceUrl || '').trim();
    const validResUrl = (rawResUrl && isValidExternalResourceUrl(rawResUrl)) ? rawResUrl : '';
    const sameAsSource = Boolean(includeSource && link && validResUrl && validResUrl.replace(/\/+$/, '') === link.replace(/\/+$/, ''));

    post += `🔹 <b>${safeItemTitle}</b>\n`;
    if (safeSummary) {
      post += `${safeSummary}\n`;
    }
    if (validResUrl && !sameAsSource) {
      post += `🔗 <a href="${validResUrl}">${escHtml(item.resourceLabel || 'لینک دسترسی به پروژه / ابزار')}</a>\n`;
    }
    if (includeSource && link) {
      post += `🔗 <a href="${link}">مطالعه متن کامل در ${safeSrc}</a>\n\n`;
    } else {
      post += `\n`;
    }
  }

  post += `──────────────────\n`;
  if (footerText) {
    const safeFooter = (footerText.includes('<') && footerText.includes('>'))
      ? footerText
      : escHtml(footerText);
    post += `${safeFooter}`;
  }

  return post.trim();
}

/**
 * Normalizes URLs for inline buttons.
 * Accepts full https?:// URLs, @handles (converted to t.me/handle), or t.me paths.
 * Rejects invalid strings to prevent Telegram BUTTON_URL_INVALID errors.
 */
export function normalizeButtonUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return trimmed;
  if (trimmed.startsWith('@')) return `https://t.me/${trimmed.replace('@', '')}`;
  if (trimmed.startsWith('t.me/')) return `https://${trimmed}`;
  return null;
}

/**
 * Safely truncates HTML text to a target length while guaranteeing:
 * 1. Tags are never sliced in half.
 * 2. All open tags are closed in proper reverse order (LIFO).
 * 3. Resulting string length is strictly <= maxLen.
 */
export function truncateHtmlPreservingTags(html, maxLen = 1024) {
  if (!html || typeof html !== 'string') return '';
  if (html.length <= maxLen) return html;

  const tagRegex = /<(\/?)([a-zA-Z0-9_\-]+)(?:\s+[^>]*)?>/g;
  const tokens = [];
  let lastIdx = 0;
  let match;

  while ((match = tagRegex.exec(html)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ type: 'text', content: html.slice(lastIdx, match.index) });
    }
    tokens.push({
      type: 'tag',
      raw: match[0],
      isClose: match[1] === '/',
      tag: match[2].toLowerCase(),
    });
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < html.length) {
    tokens.push({ type: 'text', content: html.slice(lastIdx) });
  }

  let result = '';
  const stack = [];
  const reserveEllipsis = '...';

  for (const token of tokens) {
    if (token.type === 'tag') {
      if (token.isClose) {
        const idx = stack.lastIndexOf(token.tag);
        if (idx !== -1) {
          stack.splice(idx, 1);
        }
        result += token.raw;
      } else {
        const closingTagsLen = stack.reduce((acc, t) => acc + t.length + 3, 0) + (token.tag.length + 3);
        if (result.length + token.raw.length + closingTagsLen + reserveEllipsis.length > maxLen) {
          result += reserveEllipsis;
          break;
        }
        stack.push(token.tag);
        result += token.raw;
      }
    } else {
      const closingTagsLen = stack.reduce((acc, t) => acc + t.length + 3, 0);
      const remainingBudget = maxLen - result.length - closingTagsLen - reserveEllipsis.length;

      if (remainingBudget <= 0) {
        result += reserveEllipsis;
        break;
      }

      if (token.content.length > remainingBudget) {
        let sliceIdx = remainingBudget;
        const lastSpace = token.content.lastIndexOf(' ', remainingBudget);
        if (lastSpace > remainingBudget * 0.7) {
          sliceIdx = lastSpace;
        }
        result += token.content.slice(0, sliceIdx) + reserveEllipsis;
        break;
      } else {
        result += token.content;
      }
    }
  }

  // Close all unclosed tags in reverse order
  while (stack.length > 0) {
    const t = stack.pop();
    result += `</${t}>`;
  }

  return result;
}

/**
 * Creates inline buttons for the post (original source link, fast-copy, channel)
 */
export function buildPostButtons({ sourceUrl, sourceName, summaryToCopy, channelUsername = 'MyLeitner' }) {
  const buttons = [];

  const row1 = [];
  const validUrl = normalizeButtonUrl(sourceUrl);
  if (validUrl) {
    row1.push({
      text: `🌐 منبع: ${sourceName || 'لینک خبر'}`,
      url: validUrl,
    });
  }
  if (summaryToCopy) {
    // Telegram Bot API limit: copy_text.text MUST be 1-256 characters!
    const cleanCopy = stripAllHtml(summaryToCopy).trim();
    if (cleanCopy.length > 0) {
      const truncated = cleanCopy.length > 250 ? cleanCopy.slice(0, 247) + '...' : cleanCopy;
      row1.push({
        text: '📋 کپی خلاصه',
        copy_text: { text: truncated },
      });
    }
  }
  if (row1.length > 0) buttons.push(row1);

  if (channelUsername) {
    const cleanCh = channelUsername.replace('@', '');
    buttons.push([
      { text: `📢 عضویت در کانال @${cleanCh}`, url: `https://t.me/${cleanCh}` },
    ]);
  }

  return { inline_keyboard: buttons };
}

/**
 * Normalizes and secures image URLs for Telegram Bot API delivery.
 * Telegram Bot API download servers refuse direct downloads from telesco.pe CDN ('failed to get HTTP URL content').
 * Routing telesco.pe URLs through wsrv.nl image proxy delivers clean, optimized JPEGs reliably.
 */
export function normalizeSafeImageUrl(url) {
  if (!url || typeof url !== 'string') return null;
  let clean = url.trim();
  if (clean.startsWith('//')) clean = 'https:' + clean;
  if (!isValidNewsImageUrl(clean)) return null;

  if (clean.includes('telesco.pe')) {
    return `https://wsrv.nl/?url=${encodeURIComponent(clean)}&output=jpg`;
  }
  return clean;
}

/**
 * Normalizes and validates video URLs for Telegram Bot API delivery.
 */
export function normalizeSafeVideoUrl(url) {
  if (!url || typeof url !== 'string') return null;
  let clean = url.trim();
  if (clean.startsWith('//')) clean = 'https:' + clean;
  if (!isValidNewsVideoUrl(clean)) return null;
  return clean;
}

/**
 * Parses mediaUrls (either array or JSON string) into a clean array of safe photo URLs.
 */
export function parseSafeMediaUrls(imageUrlsOrJson, fallbackImageUrl = null) {
  let rawList = [];
  if (Array.isArray(imageUrlsOrJson)) {
    rawList = imageUrlsOrJson;
  } else if (typeof imageUrlsOrJson === 'string' && imageUrlsOrJson.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(imageUrlsOrJson);
      if (Array.isArray(parsed)) rawList = parsed;
    } catch {}
  }
  if (fallbackImageUrl && !rawList.includes(fallbackImageUrl)) {
    rawList = [fallbackImageUrl, ...rawList];
  }
  const safeList = [];
  for (const u of rawList) {
    const s = normalizeSafeImageUrl(u);
    if (s && !safeList.includes(s) && safeList.length < 10) {
      safeList.push(s);
    }
  }
  return safeList;
}

/**
 * Fail-Safe publisher to channel or private chat.
 * Supports:
 * 1. Short Videos (sendVideo)
 * 2. Multi-Photo Albums (sendMediaGroup for 2..10 photos when no inline keyboard is attached)
 * 3. Single Cover Photo (sendPhoto)
 * 4. Rich HTML Text (sendMessage)
 * Retries with simplified markup if Telegram rejects advanced tags, and gracefully falls back across media types.
 */
export async function sendRichPostSafe({
  chatId,
  postHtml,
  imageUrl = null,
  imageUrls = null,
  mediaUrls = null,
  videoUrl = null,
  buttons = null,
  disableWebPagePreview = true,
  disableNotification = false,
}) {
  const safePhotos = parseSafeMediaUrls(imageUrls || mediaUrls, imageUrl);
  const safeImageUrl = safePhotos[0] || normalizeSafeImageUrl(imageUrl);
  const safeVideoUrl = normalizeSafeVideoUrl(videoUrl);
  const isMedia = Boolean(safeVideoUrl || safeImageUrl || safePhotos.length > 0);
  const maxLen = isMedia ? 1024 : 4090;

  // Safe truncation that NEVER breaks tags and always closes open tags
  const safeContent = truncateHtmlPreservingTags(postHtml, maxLen);

  // Strictly disable web link previews so images never show as preview cards
  const linkPreviewOpt = { is_disabled: true };
  const silent = Boolean(disableNotification);
  let currentButtons = buttons;

  // 0A. Short Video Mode (if videoUrl is available and valid)
  if (safeVideoUrl && typeof api.sendVideo === 'function') {
    try {
      return await api.sendVideo({
        chat_id: chatId,
        video: safeVideoUrl,
        caption: safeContent,
        parse_mode: 'HTML',
        supports_streaming: true,
        disable_notification: silent,
        reply_markup: currentButtons || undefined,
      });
    } catch (vidErr) {
      console.warn(`sendRichPostSafe: sendVideo failed (${vidErr.message}), falling back to photo/text...`);
      try {
        const basicVidHtml = truncateHtmlPreservingTags(stripToBasicHtml(safeContent), 1024);
        return await api.sendVideo({
          chat_id: chatId,
          video: safeVideoUrl,
          caption: basicVidHtml,
          parse_mode: 'HTML',
          supports_streaming: true,
          disable_notification: silent,
          reply_markup: currentButtons || undefined,
        });
      } catch (vidErr2) {
        console.warn(`sendRichPostSafe: sendVideo basic retry failed (${vidErr2.message}), falling back to photo...`);
      }
    }
  }

  // 0B. Multi-Photo Album Mode (2 to 10 photos, when publishing to channel without inline buttons)
  if (!currentButtons && safePhotos.length >= 2 && typeof api.sendMediaGroup === 'function') {
    try {
      const mediaPayload = safePhotos.slice(0, 10).map((url, idx) => ({
        type: 'photo',
        media: url,
        ...(idx === 0 ? { caption: safeContent, parse_mode: 'HTML' } : {}),
      }));
      const groupRes = await api.sendMediaGroup({
        chat_id: chatId,
        media: mediaPayload,
        disable_notification: silent,
      });
      if (Array.isArray(groupRes) && groupRes[0]) {
        return groupRes[0];
      }
      if (groupRes && groupRes.message_id) {
        return groupRes;
      }
    } catch (albumErr) {
      console.warn(`sendRichPostSafe: sendMediaGroup failed (${albumErr.message}), falling back to single photo...`);
    }
  }

  const isPhoto = Boolean(safeImageUrl);

  // Attempt 1: Full Rich HTML
  try {
    if (isPhoto) {
      return await api.sendPhoto({
        chat_id: chatId,
        photo: safeImageUrl,
        caption: safeContent,
        parse_mode: 'HTML',
        disable_notification: silent,
        reply_markup: currentButtons || undefined,
      });
    } else {
      return await api.sendMessage({
        chat_id: chatId,
        text: safeContent,
        parse_mode: 'HTML',
        disable_notification: silent,
        reply_markup: currentButtons || undefined,
        disable_web_page_preview: true,
        link_preview_options: linkPreviewOpt,
      });
    }
  } catch (err1) {
    console.warn(`sendRichPostSafe: First attempt failed (${err1.message}), retrying...`);

    // If buttons caused failure (e.g. BUTTON_URL_INVALID), drop them on retry
    if (err1.message && err1.message.includes('BUTTON_')) {
      currentButtons = undefined;
    }

    // Attempt 2: Basic HTML (strip expandable blockquote / complex tags)
    try {
      const basicHtml = truncateHtmlPreservingTags(stripToBasicHtml(safeContent), maxLen);
      if (isPhoto) {
        return await api.sendPhoto({
          chat_id: chatId,
          photo: safeImageUrl,
          caption: basicHtml,
          parse_mode: 'HTML',
          disable_notification: silent,
          reply_markup: currentButtons || undefined,
        });
      } else {
        return await api.sendMessage({
          chat_id: chatId,
          text: basicHtml,
          parse_mode: 'HTML',
          disable_notification: silent,
          reply_markup: currentButtons || undefined,
          disable_web_page_preview: true,
          link_preview_options: linkPreviewOpt,
        });
      }
    } catch (err2) {
      console.warn(`sendRichPostSafe: Second attempt failed (${err2.message}), retrying with plain text...`);

      if (err2.message && err2.message.includes('BUTTON_')) {
        currentButtons = undefined;
      }

      // Attempt 3: Plain text without HTML tags, but PRESERVING BUTTONS!
      const plain = stripAllHtml(safeContent);
      if (isPhoto) {
        try {
          return await api.sendPhoto({
            chat_id: chatId,
            photo: safeImageUrl,
            caption: plain.slice(0, 1020),
            disable_notification: silent,
            reply_markup: currentButtons || undefined,
          });
        } catch (photoErr) {
          console.warn(`sendRichPostSafe: Plain photo attempt failed (${photoErr.message}), falling back to text`);
        }
      }
      return await api.sendMessage({
        chat_id: chatId,
        text: plain.slice(0, 4090),
        disable_notification: silent,
        reply_markup: currentButtons || undefined,
        disable_web_page_preview: true,
        link_preview_options: linkPreviewOpt,
      });
    }
  }
}

/**
 * Fully formats a single post for channel publication.
 * Guarantees headline, summary, source link, divider line,
 * and the user's custom channel footer tags.
 */
export function preparePostForPublishing({ post, user, details = null }) {
  let title = (post?.aiTitle || post?.originalTitle || post?.title || '').trim();
  let summary = (post?.aiSummary || post?.summary || '').trim();
  const rawDetails = details || post?.details || post?.deepDive || post?.aiDetails;
  const sourceName = (post?.sourceName || 'منبع').trim();
  const sourceUrl = (post?.sourceUrl || post?.url || '').trim();
  const defaultFooter = '📢 کانال خبر : @theNews_Persian\n📢 کانال مرجع: @MyLeitner';
  const footerText = (user?.footerText || (user?.channelId ? `📢 کانال خبر : ${user.channelId}\n📢 کانال مرجع: @MyLeitner` : defaultFooter)).trim();

  // If title or summary is missing, parse out of formattedHtml if possible
  if ((!title || !summary) && post?.formattedHtml) {
    let raw = post.formattedHtml;
    // Strip existing dividers and footer
    if (raw.includes('──────────────') || raw.includes('──────────────────')) {
      raw = raw.split(/──────────────|──────────────────/)[0].trim();
    }
    // Strip existing source link if present
    raw = raw.replace(/🔗\s*<a\s+href="[^"]*">[^<]*<\/a>/gi, '').trim();

    if (!title) {
      const bMatch = raw.match(/<b>(.*?)<\/b>/i);
      if (bMatch) {
        title = stripAllHtml(bMatch[1]).trim();
        raw = raw.replace(/<b>.*?<\/b>/i, '').trim();
      }
    }
    if (!summary) {
      summary = stripAllHtml(raw).replace(/^[⚡🔹]\s*/, '').trim();
    }
  }

  // 1. Guaranteed Bottom Section (Resource Link + Source Link + Tags + Divider + Footer)
  let bottom = '';
  const showSource = user?.showSourceLink !== false && user?.showSourceLink !== 0;
  const validSourceLink = sourceUrl ? (normalizeButtonUrl(sourceUrl) || sourceUrl) : '';
  const rawResourceUrl = (post?.resourceUrl || '').trim();
  const validResourceUrl = (rawResourceUrl && isValidExternalResourceUrl(rawResourceUrl)) ? rawResourceUrl : '';
  const resourceMatchesSource = Boolean(
    showSource &&
    validSourceLink &&
    validResourceUrl &&
    validResourceUrl.replace(/\/+$/, '').toLowerCase() === validSourceLink.replace(/\/+$/, '').toLowerCase()
  );

  // Render direct resource/tool/repo link regardless of showSourceLink
  if (validResourceUrl && !resourceMatchesSource) {
    const resLabel = (typeof post?.resourceLabel === 'string' && post.resourceLabel.trim())
      ? post.resourceLabel.trim()
      : 'لینک دسترسی به پروژه / ابزار';
    bottom += `🔗 <a href="${validResourceUrl}">${escHtml(resLabel)}</a>\n\n`;
  }
  if (showSource && validSourceLink) {
    bottom += `🔗 <a href="${validSourceLink}">مطالعه متن کامل در ${escHtml(sourceName)}</a>\n\n`;
  }
  if (Array.isArray(post?.tags) && post.tags.length > 0) {
    const normalizedTags = post.tags
      .map((t) => String(t).trim().replace(/^#+/, '').replace(/\s+/g, '_'))
      .filter(Boolean)
      .slice(0, 4)
      .map((t) => `#${escHtml(t)}`);
    if (normalizedTags.length > 0) {
      bottom += `${normalizedTags.join(' ')}\n`;
    }
  }
  const safeFooter = (footerText.includes('<') && footerText.includes('>'))
    ? footerText
    : escHtml(footerText);
  bottom += `──────────────────\n${safeFooter}`;

  // 2. Title Section
  const breakingPrefix = Number(post?.importance) >= 5 ? '🚨 <b>خبر فوری</b>\n' : '';
  const titlePart = title ? `${breakingPrefix}🔹 <b>${escHtml(title)}</b>\n\n` : '';

  // 3. Middle Content Budgeting
  // Telegram photo/video caption maximum limit is 1024 characters.
  // We reserve budget so that title + summary + bullets + whyItMatters + bottom is strictly <= 900 chars,
  // ensuring the footer, source link, and review queue headers never exceed 1024 chars.
  const hasPhoto = Boolean(post?.imageUrl || post?.videoUrl || parseSafeMediaUrls(post?.mediaUrls || post?.imageUrls).length > 0);
  const targetMaxLen = hasPhoto ? 900 : 3800;
  const maxMiddleBudget = targetMaxLen - titlePart.length - bottom.length - 15;

  let bulletPart = '';
  if (rawDetails) {
    const rawList = Array.isArray(rawDetails)
      ? rawDetails.flatMap((d) => String(d).split('\n'))
      : String(rawDetails).split('\n');
    const detailList = rawList
      .map((d) => d.trim())
      .filter((d) => d.length > 0)
      .slice(0, hasPhoto ? 2 : 4);
    if (detailList.length > 0) {
      bulletPart = detailList
        .map((d) => `▫️ ${escHtml(d.replace(/^(?:▫️|[•\-\*])\s*/, ''))}`)
        .join('\n') + '\n\n';
    }
  }

  const whyItMattersRaw = typeof post?.whyItMatters === 'string' ? post.whyItMatters.trim() : '';
  const whyPart = whyItMattersRaw ? `💡 <b>چرا مهم است؟</b> ${escHtml(whyItMattersRaw)}\n\n` : '';

  const discussionRaw = typeof post?.discussionPrompt === 'string' ? post.discussionPrompt.trim() : '';
  let discussionPart = discussionRaw ? `💬 <i>${escHtml(discussionRaw.slice(0, 140))}</i>\n\n` : '';

  let cleanSummary = summary;
  if (!cleanSummary && post?.formattedHtml) {
    let clean = post.formattedHtml;
    if (clean.includes('──────────────') || clean.includes('──────────────────')) {
      clean = clean.split(/──────────────|──────────────────/)[0].trim();
    }
    clean = clean.replace(/🔗\s*<a\s+href="[^"]*">[^<]*<\/a>/gi, '').trim();
    clean = clean.replace(/^[⚡🔹]\s*/, '').trim();
    cleanSummary = clean;
  }

  let maxSummaryLen = maxMiddleBudget - bulletPart.length - whyPart.length - discussionPart.length;
  if (discussionPart && maxSummaryLen < 80) {
    discussionPart = '';
    maxSummaryLen = maxMiddleBudget - bulletPart.length - whyPart.length;
  }
  if (cleanSummary && cleanSummary.length > maxSummaryLen) {
    const trimmed = cleanSummary.slice(0, Math.max(50, maxSummaryLen - 4));
    const lastSpace = trimmed.lastIndexOf(' ');
    cleanSummary = (lastSpace > 50 ? trimmed.slice(0, lastSpace) : trimmed) + '...';
  }

  const safeSummaryText = (cleanSummary && cleanSummary.includes('<') && cleanSummary.includes('>'))
    ? cleanSummary
    : escHtml(cleanSummary);
  const summaryPart = cleanSummary ? `${safeSummaryText}\n\n` : '';

  const body = `${titlePart}${summaryPart}${bulletPart}${whyPart}${discussionPart}${bottom}`;
  return body.trim();
}
