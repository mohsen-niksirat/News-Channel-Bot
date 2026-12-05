import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseJinaTelegramMarkdown, parseTelegramWebHtml, hashString, cleanText, harvestRssFeed, isValidNewsImageUrl, isValidNewsVideoUrl, extractArticleOgImage, extractArticleMedia, extractExternalLinksFromHtml } from 'lib/harvester';
import { normalizeSafeImageUrl } from 'lib/rich_post';
import { setMockFetch } from 'sdk';

test('hashString stability: produces consistent and deterministic hex hashes', () => {
  const input = 'sample_news_title_12345';
  const h1 = hashString(input);
  const h2 = hashString(input);
  assert.equal(typeof h1, 'string');
  assert.equal(h1.length > 4, true);
  assert.equal(h1, h2, 'Hashes of the same string must be identical');

  const hDiff = hashString('sample_news_title_12346');
  assert.notEqual(h1, hDiff, 'Different inputs should produce different hashes');
});

test('cleanText: strips tags and decodes entities properly', () => {
  const html = '<p>تست <b>عنوان</b> &amp; جزئیات<br/>خط دوم</p>';
  const cleaned = cleanText(html);
  assert.equal(cleaned.includes('<p>'), false);
  assert.equal(cleaned.includes('<b>'), false);
  assert.equal(cleaned.includes('&amp;'), false);
  assert.equal(cleaned.includes('&'), true);
  assert.equal(cleaned.includes('خط دوم'), true);
});

test('parseJinaTelegramMarkdown: parses real-shape Jina markdown fixture correctly', () => {
  const fixturePath = path.resolve('tests/fixtures/jina_sample.md');
  const md = fs.readFileSync(fixturePath, 'utf-8');
  const items = parseJinaTelegramMarkdown(md, 'digiato');

  assert.equal(Array.isArray(items), true);
  assert.equal(items.length >= 2, true, 'Must parse at least 2 messages from fixture');

  const first = items[0];
  assert.equal(first.sourceName, '@digiato');
  assert.equal(first.sourceType, 'telegram');
  assert.equal(first.url, 'https://t.me/digiato/114866');
  assert.equal(first.title.includes('ایلان ماسک'), true);
  assert.equal(first.content.includes('امنیت بدون شفافیت'), true);
  assert.equal(typeof first.hash, 'string');
});

test('harvestRssFeed: extracts items from RSS feed XML via mock fetch', async () => {
  const fixturePath = path.resolve('tests/fixtures/rss_sample.xml');
  const xmlContent = fs.readFileSync(fixturePath, 'utf-8');

  setMockFetch(async (url) => {
    return {
      ok: true,
      status: 200,
      async text() {
        return xmlContent;
      },
    };
  });

  const items = await harvestRssFeed('https://example.com/rss', 'Zoomit', 5);
  setMockFetch(null); // Reset

  assert.equal(Array.isArray(items), true);
  assert.equal(items.length, 2);
  assert.equal(items[0].sourceName, 'Zoomit');
  assert.equal(items[0].title.includes('نوکیا ۲۳۶۰'), true);
  assert.equal(items[0].imageUrl, 'https://api2.zoomit.ir/media/nokia.jpg');
  assert.equal(items[1].title.includes('تایمکس'), true);
});

test('isValidNewsImageUrl: strictly rejects Telegram emojis, avatars, favicons and allows genuine news photos', () => {
  // Invalid images (must be rejected)
  assert.equal(isValidNewsImageUrl('https://telegram.org/img/emoji/40/1f53b.png'), false); // Red triangle emoji
  assert.equal(isValidNewsImageUrl('https://telegram.org/img/emoji/40/1f5a4.png'), false); // Black heart emoji
  assert.equal(isValidNewsImageUrl('https://cdn4.telesco.pe/file/user_photo.jpg'), false); // Avatar
  assert.equal(isValidNewsImageUrl('https://example.com/favicon.ico'), false); // Favicon
  assert.equal(isValidNewsImageUrl('https://example.com/site_icon.png'), false); // Site icon
  assert.equal(isValidNewsImageUrl('https://example.com/sticker.tgs'), false); // Sticker
  assert.equal(isValidNewsImageUrl('https://example.com/icon.svg'), false); // SVG icon
  assert.equal(isValidNewsImageUrl(''), false);
  assert.equal(isValidNewsImageUrl(null), false);

  // Valid genuine news photos (must be accepted)
  assert.equal(isValidNewsImageUrl('https://cdn4.telesco.pe/file/ABCDEF1234567890.jpg'), true);
  assert.equal(isValidNewsImageUrl('https://zoomit.ir/media/2026/10/nokia_phone_banner.webp'), true);
  assert.equal(isValidNewsImageUrl('https://techcrunch.com/wp-content/uploads/2026/10/datacenter.jpg'), true);
});

test('normalizeSafeImageUrl: converts telesco.pe URLs to wsrv.nl proxy and leaves other genuine images intact', () => {
  const telescoUrl = 'https://cdn4.telesco.pe/file/ABCDEF1234567890.jpg';
  const normalized = normalizeSafeImageUrl(telescoUrl);
  assert.equal(normalized.startsWith('https://wsrv.nl/?url='), true);
  assert.equal(normalized.includes(encodeURIComponent(telescoUrl)), true);
  assert.equal(normalized.endsWith('&output=jpg'), true);

  const regularUrl = 'https://techcrunch.com/uploads/photo.jpg';
  assert.equal(normalizeSafeImageUrl(regularUrl), regularUrl);

  assert.equal(normalizeSafeImageUrl('https://telegram.org/img/emoji/40/1f53b.png'), null);
});

test('extractArticleOgImage: extracts og:image from HTML page', async () => {
  setMockFetch(async (url) => {
    return {
      ok: true,
      status: 200,
      async text() {
        return '<html><head><meta property="og:image" content="https://techcrunch.com/image.jpg" /></head></html>';
      },
    };
  });

  const img = await extractArticleOgImage('https://techcrunch.com/article-1');
  setMockFetch(null);
  assert.equal(img, 'https://techcrunch.com/image.jpg');
});

test('parseTelegramWebHtml: extracts multiple photos (album) and short video (.mp4) from Telegram widget HTML', () => {
  const sampleHtml = `
    <div class="tgme_widget_message_wrap">
      <div class="tgme_widget_message" data-post="AiNewsChannel/501">
        <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.telesco.pe/file/photo_one.jpg')"></a>
        <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.telesco.pe/file/photo_two.jpg')"></a>
        <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn4.telesco.pe/file/photo_three.jpg')"></a>
        <video src="https://cdn4.telesco.pe/file/demo_ai_model.mp4" class="tgme_widget_message_video"></video>
        <div class="tgme_widget_message_text">معرفی مدل جدید هوش مصنوعی با قابلیت تولید ویدیو و تحلیل چندوجهی پیشرفته</div>
        <time datetime="2026-11-12T06:00:00+00:00"></time>
      </div>
    </div>
  `;

  const items = parseTelegramWebHtml(sampleHtml, 'AiNewsChannel');
  assert.equal(items.length, 1);
  assert.equal(items[0].imageUrls.length, 3, 'Must extract all 3 album photos');
  assert.equal(items[0].imageUrl, 'https://cdn4.telesco.pe/file/photo_one.jpg');
  assert.equal(items[0].videoUrl, 'https://cdn4.telesco.pe/file/demo_ai_model.mp4');
  assert.equal(isValidNewsVideoUrl(items[0].videoUrl), true);
});

test('harvestRssFeed: parses Atom <entry> feeds (The Verge / Hugging Face style) with <link href>, <summary>/<content>, <media:content>, and <img>', async () => {
  const atomXml = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
    <title>The Verge</title>
    <entry>
      <title>OpenAI launches next-gen reasoning model</title>
      <link rel="alternate" type="text/html" href="https://www.theverge.com/2026/11/28/openai-next-gen-model?utm_source=atom" />
      <summary>OpenAI has unveiled a faster reasoning model with improved coding accuracy.</summary>
      <media:content url="https://cdn.vox-cdn.com/uploads/chorus_image/image/openai_hero.jpg" medium="image" />
    </entry>
    <entry>
      <title>Hugging Face releases open multimodal weights</title>
      <link href="https://huggingface.co/blog/open-multimodal-2026" />
      <content type="html">&lt;p&gt;New open weights for vision-language tasks.&lt;/p&gt;&lt;img src="https://huggingface.co/datasets/blog/images/multimodal_banner.png" /&gt;</content>
    </entry>
  </feed>`;

  let capturedOptions = null;
  setMockFetch(async (_url, options) => {
    capturedOptions = options;
    return {
      ok: true,
      status: 200,
      async text() {
        return atomXml;
      },
    };
  });

  const items = await harvestRssFeed('https://www.theverge.com/rss/index.xml', 'The Verge', 5);
  setMockFetch(null);

  assert.equal(items.length, 2);
  assert.equal(items[0].sourceName, 'The Verge');
  assert.equal(items[0].title, 'OpenAI launches next-gen reasoning model');
  assert.equal(items[0].url, 'https://www.theverge.com/2026/11/28/openai-next-gen-model?utm_source=atom');
  assert.equal(items[0].content.includes('faster reasoning model'), true);
  assert.equal(items[0].imageUrl, 'https://cdn.vox-cdn.com/uploads/chorus_image/image/openai_hero.jpg');

  assert.equal(items[1].title, 'Hugging Face releases open multimodal weights');
  assert.equal(items[1].url, 'https://huggingface.co/blog/open-multimodal-2026');
  assert.equal(items[1].content.includes('New open weights'), true);
  assert.equal(items[1].imageUrl, 'https://huggingface.co/datasets/blog/images/multimodal_banner.png');

  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal?.timeout === 'function') {
    assert.ok(capturedOptions?.signal, 'fetch should receive an AbortSignal timeout');
  }
});

test('isValidNewsImageUrl: rejects tiny icons, logos, gravatars, badges, and small thumbnail dimensions', () => {
  assert.equal(isValidNewsImageUrl('https://techcrunch.com/wp-content/uploads/tc-logo.png'), false);
  assert.equal(isValidNewsImageUrl('https://example.com/assets/brand-logo-dark.png'), false);
  assert.equal(isValidNewsImageUrl('https://example.com/images/app-icon.png'), false);
  assert.equal(isValidNewsImageUrl('https://secure.gravatar.com/avatar/1234567890.jpg'), false);
  assert.equal(isValidNewsImageUrl('https://example.com/uploads/photo-32x32.png'), false);
  assert.equal(isValidNewsImageUrl('https://example.com/uploads/photo-64x64.jpg'), false);
  assert.equal(isValidNewsImageUrl('https://example.com/uploads/photo-100x100.jpg'), false);
  assert.equal(isValidNewsImageUrl('https://example.com/uploads/photo-150x150.webp'), false);
  assert.equal(isValidNewsImageUrl('https://example.com/images/verified-badge.png'), false);

  // Genuine news image should still pass
  assert.equal(isValidNewsImageUrl('https://cdn.vox-cdn.com/uploads/chorus_image/image/hero_1200x630.jpg'), true);
});

test('extractExternalLinksFromHtml: preserves GitHub/HuggingFace/tool URLs and strips t.me, ad trackers, and media files', () => {
  const rawHtml = `
    <p>مخزن ۵۴ مدل سبک منتشر شد:
      <a href="https://github.com/uncensored-ai/tiny-models">GitHub</a>
      <a href="https://translate.google.com/translate?sl=auto&amp;tl=fa&amp;u=https%3A%2F%2Fhuggingface.co%2Fcollections%2Ftiny-llm">HF via Translate</a>
      <a href="https://t.me/some_channel/1234">Telegram Channel</a>
      <a href="https://telegram.me/other_channel">Telegram Me</a>
      <a href="https://telegram.org/apps">Telegram Org</a>
      <a href="https://cdn.example.com/banner.jpg">Photo</a>
      <a href="https://cdn.example.com/demo.mp4">Video</a>
      <a href="https://googleads.g.doubleclick.net/pagead/aclk?sa=L">Ad</a>
      <a href="https://arxiv.org/abs/2612.01234">Paper</a>
    </p>
  `;

  const links = extractExternalLinksFromHtml(rawHtml);
  assert.deepEqual(links, [
    'https://github.com/uncensored-ai/tiny-models',
    'https://huggingface.co/collections/tiny-llm',
    'https://arxiv.org/abs/2612.01234',
  ]);
});

test('parseTelegramWebHtml & parseJinaTelegramMarkdown & harvestRssFeed: populate externalLinks on harvested items', async () => {
  // 1. Telegram web HTML with inline repo link + link preview card + t.me attribution
  const tgHtml = `
    <div class="tgme_widget_message_wrap">
      <div class="tgme_widget_message" data-post="AiToolsChannel/900">
        <div class="tgme_widget_message_text">مجموعه ۵۴ مدل هوش مصنوعی زیر ۲ گیگابایت روی <a href="https://github.com/open-llm/54-tiny-models">گیت‌هاب</a> منتشر شد. <a href="https://t.me/AiToolsChannel">@AiToolsChannel</a></div>
        <a class="tgme_widget_message_link_preview" href="https://huggingface.co/spaces/open-llm/demo"></a>
      </div>
    </div>
  `;
  const tgItems = parseTelegramWebHtml(tgHtml, 'AiToolsChannel');
  assert.equal(tgItems.length, 1);
  assert.deepEqual(tgItems[0].externalLinks, [
    'https://github.com/open-llm/54-tiny-models',
    'https://huggingface.co/spaces/open-llm/demo',
  ]);

  // 2. Jina Markdown with external tool link and Telegram link
  const jinaMd = `[](https://t.me/AiToolsChannel/901)
ابزار جدید کدنویسی آفلاین در [گیت‌هاب رسمی](https://github.com/acme/code-agent) منتشر شد و روی لپ‌تاپ اجرا می‌شود. [کانال ما](https://t.me/AiToolsChannel)
`;
  const jinaItems = parseJinaTelegramMarkdown(jinaMd, 'AiToolsChannel');
  assert.equal(jinaItems.length, 1);
  assert.deepEqual(jinaItems[0].externalLinks, ['https://github.com/acme/code-agent']);

  // 3. RSS Feed with primary Hugging Face link and description link
  const rssXml = `<?xml version="1.0" encoding="utf-8"?>
  <rss version="2.0"><channel>
    <item>
      <title>Open-source 2B Vision Model Released</title>
      <link>https://huggingface.co/blog/open-vision-2b</link>
      <description>&lt;p&gt;Weights available on &lt;a href="https://github.com/hf/open-vision-2b"&gt;GitHub&lt;/a&gt;.&lt;/p&gt;</description>
    </item>
  </channel></rss>`;
  setMockFetch(async () => ({ ok: true, status: 200, async text() { return rssXml; } }));
  const rssItems = await harvestRssFeed('https://huggingface.co/blog/feed.xml', 'Hugging Face', 2);
  setMockFetch(null);

  assert.equal(rssItems.length, 1);
  assert.deepEqual(rssItems[0].externalLinks, [
    'https://huggingface.co/blog/open-vision-2b',
    'https://github.com/hf/open-vision-2b',
  ]);
});
