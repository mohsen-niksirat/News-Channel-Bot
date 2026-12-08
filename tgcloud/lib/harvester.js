/**
 * Dual Harvester Engine:
 * 1. Telegram Public Channel Webview Extractor (t.me/s/...)
 * 2. Web & News RSS XML Parser
 */

import { fetch } from 'sdk';
import { cachedFetchText, globalJinaCache } from 'lib/cache';

/**
 * Validates that an image URL is a genuine news photo,
 * strictly rejecting Telegram emojis, stickers, user avatars, favicons, and SVGs.
 */
export function isValidNewsImageUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const clean = url.trim();
  if (clean.length < 15) return false;
  const lower = clean.toLowerCase();

  // Reject Telegram emojis, reactions, and stickers
  if (lower.includes('/emoji/') || lower.includes('telegram.org/img/emoji') || lower.includes('/emojis/')) return false;
  if (lower.includes('emoji.php') || lower.includes('/twemoji/') || lower.includes('sticker') || lower.includes('.tgs')) return false;

  // Reject channel avatars and user profile icons
  if (lower.includes('user_photo') || lower.includes('/avatar') || lower.includes('profile_photo') || lower.includes('userpic')) return false;

  // Reject website favicons and site icons
  if (lower.includes('site_icon') || lower.includes('favicon') || lower.includes('.ico')) return false;

  // Reject vector icons and tracking pixels
  if (lower.endsWith('.svg') || lower.includes('.svg?') || lower.includes('1x1') || lower.includes('pixel')) return false;

  // Reject tiny icon, logo, avatar, badge, and thumbnail artifacts
  if (
    lower.includes('logo') ||
    lower.includes('icon') ||
    lower.includes('gravatar') ||
    lower.includes('32x32') ||
    lower.includes('64x64') ||
    lower.includes('150x150') ||
    lower.includes('100x100') ||
    lower.includes('tc-logo') ||
    lower.includes('badge')
  ) {
    return false;
  }

  return true;
}

/**
 * Validates that a video URL is a genuine news/short video (.mp4 / .webm / .mov),
 * strictly rejecting animated stickers (.tgs), tiny emojis, and invalid URLs.
 */
export function isValidNewsVideoUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const clean = url.trim();
  if (clean.length < 15) return false;
  const lower = clean.toLowerCase();

  if (lower.includes('/emoji/') || lower.includes('sticker') || lower.includes('.tgs') || lower.includes('user_photo') || lower.includes('avatar')) {
    return false;
  }

  if (
    lower.includes('.mp4') ||
    lower.includes('.webm') ||
    lower.includes('.mov') ||
    lower.includes('telesco.pe/file/') ||
    lower.includes('video')
  ) {
    return /^https?:\/\//i.test(clean);
  }

  return false;
}

/**
 * Normalizes a harvested media URL (unwraps Google Translate proxy and protocol-relative URLs)
 */
export function cleanMediaUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let cleaned = rawUrl.replace(/&amp;/g, '&').trim();
  if (cleaned.startsWith('//')) {
    cleaned = 'https:' + cleaned;
  }
  if (cleaned.includes('googleusercontent.com') || cleaned.includes('translate.google')) {
    const uMatch = cleaned.match(/[?&]u=([^&]+)/);
    if (uMatch) {
      try { cleaned = decodeURIComponent(uMatch[1]); } catch {}
    }
  }
  return cleaned;
}

/**
 * Pure JS fast 64-bit hash (no WebCrypto / no crypto.subtle dependency)
 */
export function hashString(str) {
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

/**
 * Validates that a URL is a clean external resource link (GitHub, HuggingFace, arXiv, official tool/website, etc.),
 * strictly excluding Telegram links, tracking/ad redirects, and raw media/static files.
 */
export function isValidExternalResourceUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const clean = url.trim();
  if (!/^https?:\/\/[^\s<>"')]+$/i.test(clean)) return false;
  if (clean.length < 12 || clean.length > 500) return false;

  const lower = clean.toLowerCase();

  // Exclude Telegram domains & CDN
  if (/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me|telegram\.org|telesco\.pe)(?:\/|$|\?|#)/i.test(lower)) {
    return false;
  }

  // Exclude unresolved translation proxies, XML namespaces, and tracking/ad redirects
  if (
    lower.includes('translate.google.') ||
    lower.includes('.translate.goog') ||
    lower.includes('googleusercontent.com') ||
    lower.includes('doubleclick.net') ||
    lower.includes('googlesyndication.com') ||
    lower.includes('googleadservices.com') ||
    lower.includes('adservice.') ||
    lower.includes('clickserve.') ||
    lower.includes('taboola.com') ||
    lower.includes('outbrain.com') ||
    lower.includes('feedproxy.google.com') ||
    lower.includes('feeds.feedburner.com') ||
    lower.includes('wsrv.nl') ||
    lower.includes('w3.org/') ||
    lower.includes('purl.org/') ||
    lower.includes('schemas.google.com') ||
    lower.includes('search.yahoo.com/mrss')
  ) {
    return false;
  }

  // Exclude raw media and static asset files
  const pathPart = lower.split(/[?#]/)[0];
  if (/\.(?:jpg|jpeg|png|gif|webp|svg|ico|mp4|webm|mov|mp3|wav|tgs|css|js|woff2?)$/i.test(pathPart)) {
    return false;
  }

  return true;
}

const PRIMARY_RESOURCE_HOST_REGEX = /^https?:\/\/(?:www\.)?(?:github\.com|huggingface\.co|openai\.com|anthropic\.com|blog\.google|deepmind\.google|labs\.google|arxiv\.org|ai\.meta\.com|mistral\.ai|x\.ai|cohere\.com|ollama\.com|pytorch\.org|replicate\.com|cursor\.com|windsurf\.com|vercel\.com|cloudflare\.com|developer\.nvidia\.com|nvidia\.com)(?:\/|$)/i;

/**
 * Extracts up to `maxLinks` unique external http(s) resource URLs from raw HTML or Markdown,
 * unwrapping Google Translate proxy links and excluding Telegram, ad/tracking, and media URLs.
 */
export function extractExternalLinksFromHtml(rawHtml, maxLinks = 5) {
  if (!rawHtml || typeof rawHtml !== 'string') return [];

  const unescaped = rawHtml
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  const results = [];
  const seen = new Set();

  const tryAdd = (rawCandidate) => {
    if (!rawCandidate || results.length >= maxLinks) return;
    let cleaned = String(rawCandidate)
      .trim()
      .replace(/[.,;:!?)\]]+$/, '');
    cleaned = cleanMediaUrl(cleaned) || cleaned;
    if (!isValidExternalResourceUrl(cleaned)) return;
    const normKey = cleaned.replace(/\/+$/, '').toLowerCase();
    if (seen.has(normKey)) return;
    seen.add(normKey);
    results.push(cleaned);
  };

  // 1. HTML <a href="..."> tags
  const hrefRegex = /<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["'][^>]*>/gi;
  let m;
  while ((m = hrefRegex.exec(unescaped)) !== null) {
    tryAdd(m[1]);
    if (results.length >= maxLinks) return results;
  }

  // 2. Markdown [label](https://...) links (excluding image syntax ![...](...))
  const mdRegex = /(^|[^!])\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/gi;
  while ((m = mdRegex.exec(unescaped)) !== null) {
    tryAdd(m[2]);
    if (results.length >= maxLinks) return results;
  }

  // 3. Bare http(s):// URLs in text
  const bareRegex = /https?:\/\/[^\s<>"')\]،؛]+/gi;
  while ((m = bareRegex.exec(unescaped)) !== null) {
    tryAdd(m[0]);
    if (results.length >= maxLinks) return results;
  }

  return results;
}

/**
 * Strips HTML tags and unescapes standard entities
 */
export function cleanText(rawHtml) {
  if (!rawHtml) return '';
  return rawHtml
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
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

/**
 * Parses markdown output from Jina reader proxy for Telegram channels
 */
export function parseJinaTelegramMarkdown(md, cleanHandle) {
  if (!md) return [];
  const items = [];

  const pattern = /\[\]\((https:\/\/t\.me\/[^\/]+\/(\d+))\)/gi;
  const matches = [];
  let m;
  while ((m = pattern.exec(md)) !== null) {
    matches.push({
      postUrl: m[1],
      msgId: m[2],
      index: m.index,
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextIdx = matches[i + 1] ? matches[i + 1].index : md.length;
    const chunk = md.substring(cur.index, nextIdx);

    // Image & Video URL extraction (supports multi-photo albums & short videos)
    const preText = md.substring(Math.max(0, cur.index - 350), cur.index);
    const combinedScope = preText + chunk;
    const imageUrls = [];
    const allImgMatches = Array.from(combinedScope.matchAll(/!\[.*?\]\((https:\/\/[^\)]+\.(?:jpg|jpeg|png|webp)[^\)]*)\)/gi));
    for (const match of allImgMatches) {
      const cleaned = cleanMediaUrl(match[1]);
      if (cleaned && isValidNewsImageUrl(cleaned) && !imageUrls.includes(cleaned)) {
        imageUrls.push(cleaned);
      }
    }
    const imageUrl = imageUrls[0] || null;

    let videoUrl = null;
    const vidMatch = combinedScope.match(/(https?:\/\/[^\s"'<>)]+\.mp4[^\s"'<>)]*)/i);
    if (vidMatch) {
      const cleanedVid = cleanMediaUrl(vidMatch[1]);
      if (cleanedVid && isValidNewsVideoUrl(cleanedVid)) {
        videoUrl = cleanedVid;
      }
    }

    const externalLinks = extractExternalLinksFromHtml(chunk, 5);

    let plain = chunk
      .replace(/\[\]\(https:\/\/t\.me\/[^\)]+\)/g, '')
      .replace(/\[_!\[.*?\]\([^\)]+\)_\]\([^\)]+\)/g, '')
      .replace(/!\[.*?\]\([^\)]+\)/g, '')
      .replace(/_\*\*.*?\*\*_/g, '')
      .replace(/_+\s*\d+\s*_+/g, '')
      .replace(/\*\*/g, '')
      .replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1')
      .replace(/(?:October|November|December|January|February|March|April|May|June|July|August|September)\s+\d+/gi, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    plain = plain.replace(/@\w+\s*$/g, '').trim();
    if (!plain || plain.length < 25) continue;

    const firstLine = plain.split('\n')[0].trim();
    const title = firstLine.length > 5 ? firstLine.slice(0, 80) : plain.slice(0, 80);
    const hash = hashString(`${cleanHandle}_${cur.msgId}_${plain.slice(0, 50)}`);

    items.push({
      sourceType: 'telegram',
      sourceName: `@${cleanHandle}`,
      url: cur.postUrl,
      title,
      content: plain,
      imageUrl,
      imageUrls,
      videoUrl,
      externalLinks,
      hash,
    });
  }

  return items;
}

/**
 * Parses raw Telegram web preview HTML into structured items
 */
export function parseTelegramWebHtml(html, cleanHandle) {
  if (!html) return [];
  const items = [];
  const rawWidgets = html.split('<div class="tgme_widget_message_wrap');
  for (let i = 1; i < rawWidgets.length; i++) {
    const chunk = rawWidgets[i];

    let postUrl = '';
    let msgId = '';
    const dpMatch = chunk.match(/data-post="([^"/]+)\/(\d+)"/i);
    if (dpMatch) {
      msgId = dpMatch[2];
      postUrl = `https://t.me/${dpMatch[1]}/${msgId}`;
    } else {
      const linkMatch = chunk.match(/href="([^"]*t\.me\/([a-zA-Z0-9_]+)\/(\d+))"/i);
      if (linkMatch) {
        msgId = linkMatch[3];
        postUrl = `https://t.me/${linkMatch[2]}/${msgId}`;
      }
    }
    if (!postUrl || !msgId) continue;

    const textMatch = chunk.match(/<div class="tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
    const rawContent = textMatch ? textMatch[1] : '';
    const plain = cleanText(rawContent);
    if (!plain || plain.length < 20) continue;

    // Extract external resource links from message text AND Telegram link preview card (if any)
    const previewLinkMatch = chunk.match(/<a[^>]*class="[^"]*tgme_widget_message_link_preview[^"]*"[^>]*href="([^"]+)"/i) ||
                             chunk.match(/<a[^>]*href="([^"]+)"[^>]*class="[^"]*tgme_widget_message_link_preview[^"]*"/i);
    const linkScope = previewLinkMatch ? `${rawContent}\n<a href="${previewLinkMatch[1]}">preview</a>` : rawContent;
    const externalLinks = extractExternalLinksFromHtml(linkScope, 5);

    const imageUrls = [];
    // Extract ALL photos from Telegram message media wrappers (supports multi-photo albums up to 10 photos)
    const photoRegex1 = /class="[^"]*tgme_widget_message_photo_wrap[^"]*"[^>]*style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)/gi;
    const photoRegex2 = /style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)[^"]*class="[^"]*tgme_widget_message_photo_wrap/gi;

    let pm;
    while ((pm = photoRegex1.exec(chunk)) !== null) {
      const cleaned = cleanMediaUrl(pm[1]);
      if (cleaned && isValidNewsImageUrl(cleaned) && !imageUrls.includes(cleaned)) {
        imageUrls.push(cleaned);
      }
    }
    while ((pm = photoRegex2.exec(chunk)) !== null) {
      const cleaned = cleanMediaUrl(pm[1]);
      if (cleaned && isValidNewsImageUrl(cleaned) && !imageUrls.includes(cleaned)) {
        imageUrls.push(cleaned);
      }
    }

    const videoPosterMatch = chunk.match(/<video[^>]+poster=["']([^"']+)["']/i) ||
                             chunk.match(/class="[^"]*tgme_widget_message_video_thumb[^"]*"[^>]*style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)/i);
    const linkPreviewMatch = chunk.match(/class="[^"]*link_preview_image[^"]*"[^>]*style="[^"]*background-image:\s*url\(['"]?([^'")]+)['"]?\)/i);

    if (imageUrls.length === 0) {
      const fallbackImg = cleanMediaUrl(videoPosterMatch?.[1] || linkPreviewMatch?.[1] || null);
      if (fallbackImg && isValidNewsImageUrl(fallbackImg)) {
        imageUrls.push(fallbackImg);
      }
    }

    const imageUrl = imageUrls[0] || null;

    // Extract short video (<video src="...">) if not a sticker/GIF emoji
    let videoUrl = null;
    const isRoundOrSticker = /tgme_widget_message_roundvideo|tgme_widget_message_sticker/i.test(chunk);
    if (!isRoundOrSticker) {
      const videoSrcMatch = chunk.match(/<video[^>]+src=["']([^"']+)["']/i);
      if (videoSrcMatch && videoSrcMatch[1]) {
        const cleanedVid = cleanMediaUrl(videoSrcMatch[1]);
        if (cleanedVid && isValidNewsVideoUrl(cleanedVid)) {
          videoUrl = cleanedVid;
        }
      }
    }

    const dateMatch = chunk.match(/datetime="([^"]+)"/);
    const dateStr = dateMatch ? dateMatch[1] : null;

    const hash = hashString(`${cleanHandle}_${msgId}_${plain.slice(0, 50)}`);

    items.push({
      sourceType: 'telegram',
      sourceName: `@${cleanHandle}`,
      url: postUrl,
      title: plain.slice(0, 75).split('\n')[0],
      content: plain,
      imageUrl,
      imageUrls,
      videoUrl,
      externalLinks,
      date: dateStr,
      hash,
    });
  }
  return items;
}

/**
 * Extracts posts from a public Telegram channel (Google web proxy + Jina reader + direct t.me)
 */
export async function harvestTelegramChannel(channelHandle, maxPosts = 2, customCache = globalJinaCache) {
  const cleanHandle = channelHandle.replace(/^@/, '').replace(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?/i, '').trim();

  // Method 1: Google Translate HTML Proxy (Fast ~400ms, preserves full HTML for multi-photo albums & video tags)
  try {
    const gUrl = `https://translate.google.com/translate?sl=auto&tl=fa&u=https://t.me/s/${cleanHandle}`;
    const gHtml = await cachedFetchText(gUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      },
    }, fetch, customCache);

    if (gHtml) {
      const items = parseTelegramWebHtml(gHtml, cleanHandle);
      if (items.length > 0) {
        return items.slice(-maxPosts);
      }
    }
  } catch (gErr) {
    console.warn(`Google proxy harvest failed for @${cleanHandle}:`, gErr.message);
  }

  // Method 2: Jina Reader Proxy (Fallback for markdown extraction)
  try {
    const jinaUrl = `https://r.jina.ai/https://t.me/s/${cleanHandle}`;
    const text = await cachedFetchText(jinaUrl, {
      headers: {
        'Accept': 'text/plain',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) NewsStudio/1.0',
      },
    }, fetch, customCache);

    if (text) {
      const items = parseJinaTelegramMarkdown(text, cleanHandle);
      if (items.length > 0) {
        return items.slice(-maxPosts);
      }
    }
  } catch (jinaErr) {
    console.warn(`Jina proxy harvest failed for @${cleanHandle}:`, jinaErr.message);
  }

  // Method 3: Direct t.me/s web preview (Fallback for non-serverless environments)
  const url = `https://t.me/s/${cleanHandle}`;
  try {
    const html = await cachedFetchText(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      },
    }, fetch, customCache);

    if (!html) {
      return [];
    }

    const items = parseTelegramWebHtml(html, cleanHandle);
    return items.slice(-maxPosts);
  } catch (err) {
    console.error(`harvestTelegramChannel: direct exception for ${url}:`, err.message);
    return [];
  }
}

/**
 * Extracts items from standard RSS 2.0 and Atom feeds (Zoomit, TechCrunch, Verge, Hugging Face, Euronews, etc.)
 */
export async function harvestRssFeed(feedUrl, sourceName = 'RSS', maxItems = 2) {
  try {
    const fetchOptions = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) NewsStudio/1.0',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      },
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal?.timeout === 'function') {
      fetchOptions.signal = AbortSignal.timeout(5000);
    }

    const res = await fetch(feedUrl, fetchOptions);

    if (!res.ok) {
      return [];
    }

    const xml = await res.text();
    const items = [];

    const rssBlocks = xml.split(/<item[\s>]/i);
    const isAtom = rssBlocks.length <= 1 && /<entry[\s>]/i.test(xml);
    const blocks = isAtom ? xml.split(/<entry[\s>]/i) : rssBlocks;
    const endTagRegex = isAtom ? /<\/entry>/i : /<\/item>/i;

    for (let i = 1; i < blocks.length; i++) {
      const chunk = blocks[i].split(endTagRegex)[0];

      const titleMatch = chunk.match(/<title(?:\s+[^>]*)?>([\s\S]*?)<\/title>/i);
      let link = '';
      if (isAtom) {
        const altLinkMatch =
          chunk.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i) ||
          chunk.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["'][^>]*\/?>/i) ||
          chunk.match(/<link[^>]+href=["']([^"']+)["'][^>]*\/?>/i);
        if (altLinkMatch) {
          link = altLinkMatch[1].replace(/&amp;/g, '&').trim();
        } else {
          const textLinkMatch = chunk.match(/<link(?:\s+[^>]*)?>([\s\S]*?)<\/link>/i);
          link = (textLinkMatch ? textLinkMatch[1] : '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
        }
      } else {
        const linkMatch = chunk.match(/<link(?:\s+[^>]*)?>([\s\S]*?)<\/link>/i);
        link = (linkMatch ? linkMatch[1] : '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
      }

      const descMatch = isAtom
        ? (chunk.match(/<summary(?:\s+[^>]*)?>([\s\S]*?)<\/summary>/i) || chunk.match(/<content(?:\s+[^>]*)?>([\s\S]*?)<\/content>/i))
        : (chunk.match(/<description(?:\s+[^>]*)?>([\s\S]*?)<\/description>/i) || chunk.match(/<content:encoded(?:\s+[^>]*)?>([\s\S]*?)<\/content:encoded>/i));
      const contentEncodedMatch = isAtom
        ? chunk.match(/<content(?:\s+[^>]*)?>([\s\S]*?)<\/content>/i)
        : chunk.match(/<content:encoded(?:\s+[^>]*)?>([\s\S]*?)<\/content:encoded>/i);

      const title = cleanText(titleMatch ? titleMatch[1] : '');
      const desc = cleanText(descMatch ? descMatch[1] : '');

      if (!title || !link) continue;

      // Extract external resource links from RSS description/content + primary lab/repo/tool item URL
      const rawLinkBody = [descMatch ? descMatch[1] : '', contentEncodedMatch ? contentEncodedMatch[1] : ''].join('\n');
      const extractedBodyLinks = extractExternalLinksFromHtml(rawLinkBody, 5);
      const externalLinks = [];
      const seenExt = new Set();
      const pushExt = (u) => {
        if (!u || externalLinks.length >= 5) return;
        if (!isValidExternalResourceUrl(u)) return;
        const k = u.replace(/\/+$/, '').toLowerCase();
        if (seenExt.has(k)) return;
        seenExt.add(k);
        externalLinks.push(u);
      };
      if (PRIMARY_RESOURCE_HOST_REGEX.test(link)) {
        pushExt(link);
      }
      for (const u of extractedBodyLinks) {
        pushExt(u);
      }

      const imageUrls = [];
      let videoUrl = null;

      const addCandidateImage = (raw) => {
        const cleaned = cleanMediaUrl(raw);
        if (cleaned && isValidNewsImageUrl(cleaned) && !imageUrls.includes(cleaned) && imageUrls.length < 6) {
          imageUrls.push(cleaned);
        }
      };

      // 1. <enclosure> (image or video/mp4)
      const encRegex = /<enclosure[^>]+url=["']([^"']+)["'][^>]*>/gi;
      let em;
      while ((em = encRegex.exec(chunk)) !== null) {
        const tag = em[0].toLowerCase();
        const url = em[1];
        if (tag.includes('video') || /\.mp4(\?|$)/i.test(url)) {
          const cleanedVid = cleanMediaUrl(url);
          if (cleanedVid && isValidNewsVideoUrl(cleanedVid) && !videoUrl) {
            videoUrl = cleanedVid;
          }
        } else if (tag.includes('image') || /\.(?:jpg|jpeg|png|webp)/i.test(url)) {
          addCandidateImage(url);
        }
      }

      // 2. <media:content> (image or video)
      const mediaRegex = /<media:content[^>]+url=["']([^"']+)["'][^>]*>/gi;
      let mm;
      while ((mm = mediaRegex.exec(chunk)) !== null) {
        const tag = mm[0].toLowerCase();
        const url = mm[1];
        if (tag.includes('video') || /\.mp4(\?|$)/i.test(url)) {
          const cleanedVid = cleanMediaUrl(url);
          if (cleanedVid && isValidNewsVideoUrl(cleanedVid) && !videoUrl) {
            videoUrl = cleanedVid;
          }
        } else if (tag.includes('image') || /\.(?:jpg|jpeg|png|webp)/i.test(url)) {
          addCandidateImage(url);
        }
      }

      // 3. <media:thumbnail>
      const thumbRegex = /<media:thumbnail[^>]+url=["']([^"']+)["'][^>]*>/gi;
      let tm;
      while ((tm = thumbRegex.exec(chunk)) !== null) {
        addCandidateImage(tm[1]);
      }

      // 4. <img> and <video> tags in description, summary, or content (including HTML-escaped Atom content)
      const unescapedChunk = chunk
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      const imgRegex = /<img[^>]+src=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/gi;
      let im;
      while ((im = imgRegex.exec(unescapedChunk)) !== null) {
        addCandidateImage(im[1]);
      }

      if (!videoUrl) {
        const vidTagMatch = unescapedChunk.match(/<(?:video|source)[^>]+src=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
        if (vidTagMatch && vidTagMatch[1]) {
          const cleanedVid = cleanMediaUrl(vidTagMatch[1]);
          if (cleanedVid && isValidNewsVideoUrl(cleanedVid)) {
            videoUrl = cleanedVid;
          }
        }
      }

      const imageUrl = imageUrls[0] || null;
      const hash = hashString(`${link}_${title}`);

      items.push({
        sourceType: 'rss',
        sourceName,
        url: link,
        title,
        content: desc || title,
        imageUrl,
        imageUrls,
        videoUrl,
        externalLinks,
        hash,
      });
    }

    return items.slice(0, maxItems);
  } catch {
    return [];
  }
}

/**
 * Extracts OpenGraph & article media (multiple images + short video) from a news article URL.
 */
export async function extractArticleMedia(articleUrl, customCache = globalJinaCache) {
  const result = { imageUrl: null, imageUrls: [], videoUrl: null };
  if (!articleUrl || typeof articleUrl !== 'string' || !articleUrl.startsWith('http')) return result;
  try {
    const html = await cachedFetchText(articleUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      },
    }, fetch, customCache).catch(() => null);

    if (!html || typeof html !== 'string') return result;

    const addImage = (raw) => {
      const cleaned = cleanMediaUrl(raw);
      if (cleaned && isValidNewsImageUrl(cleaned) && !result.imageUrls.includes(cleaned) && result.imageUrls.length < 5) {
        result.imageUrls.push(cleaned);
      }
    };

    const ogImgMatches = [
      ...Array.from(html.matchAll(/property=["']og:image["']\s+content=["']([^"']+)["']/gi)),
      ...Array.from(html.matchAll(/content=["']([^"']+)["']\s+property=["']og:image["']/gi)),
      ...Array.from(html.matchAll(/name=["']twitter:image["']\s+content=["']([^"']+)["']/gi)),
    ];
    for (const m of ogImgMatches) {
      if (m[1]) addImage(m[1]);
    }

    // Also look for article body high-res images if fewer than 3 images found
    const articleScopeMatch = html.match(/<article[\s\S]*?<\/article>/i) || html.match(/<main[\s\S]*?<\/main>/i);
    if (articleScopeMatch) {
      const bodyImgs = Array.from(articleScopeMatch[0].matchAll(/<img[^>]+src=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/gi));
      for (const im of bodyImgs) {
        if (im[1] && !/avatar|author|logo|icon|gravatar|150x150|100x100|thumbnail/i.test(im[1])) {
          addImage(im[1]);
        }
      }
    }

    // Check for og:video or direct mp4 in article
    const ogVidMatch = html.match(/property=["']og:video(?::secure_url|:url)?["']\s+content=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i) ||
                       html.match(/<(?:video|source)[^>]+src=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
    if (ogVidMatch && ogVidMatch[1]) {
      const cleanedVid = cleanMediaUrl(ogVidMatch[1]);
      if (cleanedVid && isValidNewsVideoUrl(cleanedVid)) {
        result.videoUrl = cleanedVid;
      }
    }

    result.imageUrl = result.imageUrls[0] || null;
  } catch (err) {
    console.warn(`Failed to extract article media from ${articleUrl}:`, err.message);
  }
  return result;
}

/**
 * Extracts OpenGraph image (og:image) from a news article URL.
 * Used when RSS feeds omit <enclosure> or media tags (e.g. TechCrunch, WordPress).
 */
export async function extractArticleOgImage(articleUrl, customCache = globalJinaCache) {
  const media = await extractArticleMedia(articleUrl, customCache);
  return media.imageUrl;
}
