import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeUrl,
  isLikelyAdOrSpam,
  computeTextSimilarity,
  isDuplicateOfRecentPosts,
} from 'lib/dedup';

test('canonicalizeUrl: normalizes host, strips www, tracking params, hash, and trailing slash', () => {
  assert.equal(
    canonicalizeUrl('HTTPS://WWW.TheVerge.com/2026/11/ai-news/?utm_source=rss&utm_medium=feed&fbclid=abc&gclid=xyz&ref=home#comments'),
    'https://theverge.com/2026/11/ai-news'
  );
  assert.equal(
    canonicalizeUrl('https://www.example.com/article?id=42&utm_campaign=promo&keep=1/'),
    'https://example.com/article?id=42&keep=1%2F'
  );
  assert.equal(
    canonicalizeUrl('https://example.com/'),
    'https://example.com'
  );
  assert.equal(canonicalizeUrl(''), '');
  assert.equal(canonicalizeUrl(null), '');
});

test('isLikelyAdOrSpam: flags obvious Telegram promotional ads and passes legitimate tech news', () => {
  // Ads / Spam (must return true)
  assert.equal(isLikelyAdOrSpam('فیلترشکن پرسرعت رایگان', 'دانلود بهترین فیلترشکن برای تلگرام'), true);
  assert.equal(isLikelyAdOrSpam('پروکسی رایگان تلگرام', 'اتصال فوری با پروکسی پرسرعت جدید'), true);
  assert.equal(isLikelyAdOrSpam('عضویت VIP', 'همین حالا وارد کانال ویژه سیگنال شوید'), true);
  assert.equal(isLikelyAdOrSpam('کسب درآمد دلاری در منزل', 'آموزش تضمینی درآمد دلاری روزانه'), true);
  assert.equal(isLikelyAdOrSpam('سفارش تبلیغ در کانال', 'تعرفه تبلیغات ارزان و پربازده'), true);
  assert.equal(isLikelyAdOrSpam('تخفیف ویژه دوره برنامه‌نویسی', 'فقط تا امشب فرصت ثبت نام دارید'), true);
  assert.equal(isLikelyAdOrSpam('Join VIP channel now', 'Exclusive crypto signals'), true);
  assert.equal(isLikelyAdOrSpam('کد تخفیف ۵۰ درصدی', 'همین حالا خرید اشتراک اکانت پلاس'), true);
  assert.equal(isLikelyAdOrSpam('فروشگاه BrandUp Store', 'تخفیف ویژه محصولات دیجیتال'), true);

  // Legitimate tech news (must return false)
  assert.equal(isLikelyAdOrSpam('معرفی مدل جدید هوش مصنوعی گوگل', 'گوگل نسخه جدید جمینی را با قابلیت پردازش ویدیو منتشر کرد.'), false);
  assert.equal(isLikelyAdOrSpam('OpenAI releases new coding model', 'Benchmarks show 20% improvement on SWE-bench.'), false);
});

test('computeTextSimilarity: computes normalized Persian and English similarity in [0, 1]', () => {
  assert.equal(computeTextSimilarity('OpenAI releases GPT-5', 'OpenAI releases GPT-5'), 1);
  assert.equal(computeTextSimilarity('', 'something'), 0);
  assert.equal(computeTextSimilarity(null, null), 0);

  // Persian character normalization (Arabic ي/ك vs Persian ی/ک) & minor wording difference
  const faSim = computeTextSimilarity(
    'معرفي مدل جديد هوش مصنوعي گوگل جميني',
    'معرفی مدل جدید هوش مصنوعی گوگل جمینی منتشر شد'
  );
  assert.equal(faSim >= 0.42, true, `Expected Persian similarity >= 0.42, got ${faSim}`);

  // English similar headlines
  const enSim = computeTextSimilarity(
    'Apple announces M5 MacBook Pro with OLED display',
    'Apple announces new M5 MacBook Pro featuring OLED display'
  );
  assert.equal(enSim >= 0.42, true, `Expected English similarity >= 0.42, got ${enSim}`);

  // Unrelated headlines
  const unrelatedSim = computeTextSimilarity(
    'SpaceX launches Starship orbital test flight',
    'ممنوعیت واردات گوشی‌های پرچمدار جدید در سال آینده'
  );
  assert.equal(unrelatedSim < 0.2, true, `Expected unrelated similarity < 0.2, got ${unrelatedSim}`);
});

test('isDuplicateOfRecentPosts: detects duplicates by canonical URL or title/content similarity', () => {
  const recentPosts = [
    {
      url: 'https://www.theverge.com/2026/11/openai-model?utm_source=twitter',
      originalTitle: 'OpenAI unveils faster reasoning model for developers',
      aiTitle: 'رونمایی OpenAI از مدل استدلالی سریع‌تر برای توسعه‌دهندگان',
    },
    {
      url: 'https://zoomit.ir/tech/12345/',
      originalTitle: 'انتشار نسخه جدید سیستم‌عامل اندروید با قابلیت‌های هوش مصنوعی',
      aiTitle: 'اندروید جدید با امکانات هوش مصنوعی منتشر شد',
    },
  ];

  // 1. Duplicate by canonical URL (different tracking params, www, trailing slash, hash)
  assert.equal(
    isDuplicateOfRecentPosts(
      {
        url: 'https://theverge.com/2026/11/openai-model/#top',
        title: 'Completely different title',
      },
      recentPosts
    ),
    true
  );

  // 2. Duplicate by English originalTitle similarity
  assert.equal(
    isDuplicateOfRecentPosts(
      {
        url: 'https://techcrunch.com/2026/11/openai-reasoning',
        title: 'OpenAI unveils faster reasoning model for all developers',
      },
      recentPosts
    ),
    true
  );

  // 3. Duplicate by Persian aiTitle similarity
  assert.equal(
    isDuplicateOfRecentPosts(
      {
        url: 'https://t.me/somechannel/999',
        title: 'رونمایی OpenAI از مدل استدلالی سریع‌تر برای توسعه‌دهندگان نرم‌افزار',
      },
      recentPosts
    ),
    true
  );

  // 4. Non-duplicate distinct story
  assert.equal(
    isDuplicateOfRecentPosts(
      {
        url: 'https://huggingface.co/blog/new-diffusion-model',
        title: 'Hugging Face releases open-source video diffusion model',
        content: 'A brand new open video model trained on permissive data.',
      },
      recentPosts
    ),
    false
  );
});
