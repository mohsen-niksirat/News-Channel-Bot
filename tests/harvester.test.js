import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseJinaTelegramMarkdown, parseTelegramWebHtml, hashString, cleanText, harvestRssFeed, isValidNewsImageUrl, isValidNewsVideoUrl, extractArticleOgImage, extractArticleMedia } from 'lib/harvester';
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
