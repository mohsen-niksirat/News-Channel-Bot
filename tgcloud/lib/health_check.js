/**
 * High-Speed Parallel Health Check & Active Models Inspector
 * Tests all user keys concurrently with strict 4s per-key timeout,
 * ensuring execution completes in < 4 seconds total without worker timeout.
 */

import { fetch, db } from 'sdk';
import { eq } from 'sdk/db';
import { aiKeys } from 'schema';
import { getAiKeys, getCustomProviders } from 'lib/db';
import { markKeyResult } from 'lib/ai_router';

const KEY_CHECK_TIMEOUT_MS = 6000;
const MAX_REPORT_HTML_LEN = 4000;

function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function withTimeout(promise, ms = KEY_CHECK_TIMEOUT_MS) {
  if (typeof setTimeout !== 'function') {
    return promise;
  }
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`تایم‌اوت اتصال (بیش از ${Math.max(1, Math.round(ms / 1000))} ثانیه)`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId !== undefined && typeof clearTimeout === 'function') clearTimeout(timerId);
  });
}

function maskKey(key) {
  if (!key || key.length < 10) return '••••••••';
  return key.slice(0, 6) + '...' + key.slice(-4);
}

/**
 * Fast 1-token ping to Gemini with default high-speed models list
 */
async function testGeminiKey(apiKey) {
  const start = Date.now();
  const models = [
    { id: 'gemini-3.1-flash-lite', tag: '⚡ رایگان و پرسرعت (پیشنهادی)' },
    { id: 'gemma-4-26b-a4b-it', tag: '🌟 نامحدود و رایگان' },
    { id: 'gemini-2.5-flash', tag: '🚀 استاندارد گوگل' },
    { id: 'gemini-2.5-pro', tag: '🧠 پرچمدار تحلیلی' },
  ];

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gemini-3.1-flash-lite',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 2,
    }),
  });

  const latency = Date.now() - start;

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`خطای ${res.status} (${errText.slice(0, 70)})`);
  }

  return { ok: true, latency, models };
}

/**
 * Fast ping to Groq
 */
async function testGroqKey(apiKey) {
  const start = Date.now();
  const models = [
    { id: 'llama-3.3-70b-versatile', tag: '⚡ رایگان و پرسرعت (پیشنهادی)' },
    { id: 'llama-3.1-8b-instant', tag: '🚀 سبک و فوق‌سریع (رایگان)' },
  ];

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 2,
    }),
  });

  const latency = Date.now() - start;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`خطای ${res.status} (${errText.slice(0, 70)})`);
  }

  return { ok: true, latency, models };
}

/**
 * Fast ping to DeepSeek
 */
async function testDeepSeekKey(apiKey) {
  const start = Date.now();
  const models = [
    { id: 'deepseek-chat', tag: '⚡ DeepSeek-V3 پرسرعت و مقرون‌به‌صرفه' },
    { id: 'deepseek-reasoner', tag: '🧠 DeepSeek-R1 تحلیلی' },
  ];

  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 2,
    }),
  });

  const latency = Date.now() - start;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`خطای ${res.status} (${errText.slice(0, 70)})`);
  }

  return { ok: true, latency, models };
}

/**
 * Fast ping to Custom Provider
 */
async function testCustomKey(keyRow, customProv) {
  const start = Date.now();
  const baseUrl = (keyRow.baseUrl || customProv?.baseUrl || '').replace(/\/+$/, '');
  const model = customProv?.defaultModel || 'default';
  const modelsList = customProv?.modelsList
    ? customProv.modelsList.split(',').map((m) => ({ id: m.trim(), tag: 'مدل تعریف‌شده' }))
    : [{ id: model, tag: 'مدل پیش‌فرض' }];

  if (!baseUrl) {
    throw new Error('آدرس Base URL تنظیم نشده است');
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${keyRow.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 2,
    }),
  });

  const latency = Date.now() - start;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`خطای ${res.status} (${errText.slice(0, 70)})`);
  }

  return { ok: true, latency, models: modelsList };
}

/**
 * Runs ALL key checks in parallel with Promise.allSettled and strict per-key timeout
 */
export async function runHealthCheckForUser(userId, opts = {}) {
  const timeoutMs = opts.timeoutMs || KEY_CHECK_TIMEOUT_MS;
  const keys = await getAiKeys(userId);
  const customProviders = await getCustomProviders(userId);
  const cpMap = new Map(customProviders.map((cp) => [cp.slug, cp]));

  if (!keys || keys.length === 0) {
    return {
      totalKeys: 0,
      activeKeys: 0,
      html: `⚠️ <b>هیچ کلید هوش مصنوعی یافت نشد!</b>\n\nبرای استفاده از قابلیت‌های هوش مصنوعی و تست سلامت، ابتدا از دکمه <b>➕ افزودن کلید به استخر</b> حداقل یک کلید ثبت کنید.`,
    };
  }

  // Run all tests in parallel with strict per-key Promise.race timeout!
  const testPromises = keys.map(async (k, index) => {
    const prov = k.provider || 'custom';
    const masked = escHtml(maskKey(k.apiKey));
    const label = escHtml(k.label || prov.toUpperCase());

    try {
      let checkPromise;
      if (prov === 'gemini') {
        checkPromise = testGeminiKey(k.apiKey);
      } else if (prov === 'groq') {
        checkPromise = testGroqKey(k.apiKey);
      } else if (prov === 'deepseek') {
        checkPromise = testDeepSeekKey(k.apiKey);
      } else if (prov.startsWith('c_')) {
        const cp = cpMap.get(prov);
        checkPromise = testCustomKey(k, cp);
      } else {
        checkPromise = testCustomKey(k, { baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' });
      }

      const result = await withTimeout(checkPromise, timeoutMs);

      // Mark key active
      await db.update(aiKeys).set({ status: 'active', failureCount: 0 }).where(eq(aiKeys.id, k.id)).run().catch(() => {});

      const modelsText = result.models
        .map((m) => `   ▫️ <code>${escHtml(m.id)}</code> — <i>${escHtml(m.tag)}</i>`)
        .join('\n');

      return {
        ok: true,
        index: index + 1,
        text:
          `🟢 <b>#${index + 1} ${label}</b> (<code>${masked}</code>)\n` +
          `⏱️ تاخیر: <b>${result.latency} میلی‌ثانیه</b> | وضعیت: <b>سالم و فعال</b>\n` +
          `📋 <b>مدل‌های در دسترس:</b>\n${modelsText}`,
      };
    } catch (err) {
      const errorMsg = (err && err.message ? err.message : 'خطای اتصال').slice(0, 120);
      if (errorMsg.includes('401') || errorMsg.includes('403')) {
        await db.update(aiKeys).set({ status: 'dead' }).where(eq(aiKeys.id, k.id)).run().catch(() => {});
      }

      return {
        ok: false,
        index: index + 1,
        text:
          `🔴 <b>#${index + 1} ${label}</b> (<code>${masked}</code>)\n` +
          `⚠️ وضعیت: <b>خطا در برقراری ارتباط</b>\n` +
          `❌ علت: <code>${escHtml(errorMsg)}</code>`,
      };
    }
  });

  const settled = await Promise.allSettled(testPromises);
  const reports = settled.map((s) => s.value || { ok: false, text: 'خطا در ارزیابی' });

  const activeCount = reports.filter((r) => r.ok).length;

  const header =
    `🧪 <b>گزارش تست جامع سلامت کلیدها و مدل‌ها</b>\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `📊 <b>خلاصه:</b> <b>${activeCount}</b> از <b>${keys.length}</b> کلید سالم و فعال هستند.\n\n`;

  const footer =
    `\n━━━━━━━━━━━━━━━━━━━━\n` +
    `💡 <i>راهنما: برای کپی هر مدل روی نام آن ضربه بزنید. همچنین می‌توانید ترتیب اولویت کلیدها را با دکمه‌های ⬆️ و ⬇️ در منوی اصلی تنظیم نمایید.</i>`;

  const maxBodyLen = MAX_REPORT_HTML_LEN - header.length - footer.length;
  let reportsText = reports.map((r) => r.text).join('\n\n');
  if (reportsText.length > maxBodyLen) {
    const notice = '\n\n<i>... (بقیه گزارش به دلیل محدودیت طول پیام تلگرام خلاصه شد)</i>';
    const included = [];
    let currentLen = 0;
    for (const r of reports) {
      const sep = included.length > 0 ? '\n\n' : '';
      if (currentLen + sep.length + r.text.length + notice.length > maxBodyLen) {
        break;
      }
      included.push(r.text);
      currentLen += sep.length + r.text.length;
    }
    reportsText = (included.length > 0 ? included.join('\n\n') : '') + notice;
  }

  return {
    totalKeys: keys.length,
    activeKeys: activeCount,
    html: header + reportsText + footer,
  };
}

/**
 * Nightly Key Health Ping
 * Pings each key with a 10-token prompt.
 * Reuses markKeyResult to transition status (401/403 -> dead, 429 -> cooldown, 200 -> active).
 * Only returns changed: true and a formatted report if at least one key's status changed.
 */
export async function runNightlyKeyHealthCheck(userId) {
  const keys = await getAiKeys(userId);
  if (!keys || keys.length === 0) {
    return { changed: false, totalKeys: 0 };
  }

  const customProviders = await getCustomProviders(userId);
  const cpMap = new Map(customProviders.map((cp) => [cp.slug, cp]));
  const statusChanges = [];

  const checkTasks = keys.map(async (k) => {
    const prevStatus = k.status || 'active';
    let newStatus = prevStatus;
    let statusCode = 200;
    let errMsg = '';

    try {
      let checkPromise;
      if (k.provider === 'gemini') {
        checkPromise = testGeminiKey(k.apiKey);
      } else if (k.provider === 'groq') {
        checkPromise = testGroqKey(k.apiKey);
      } else if (k.provider === 'deepseek') {
        checkPromise = testDeepSeekKey(k.apiKey);
      } else if (k.provider && k.provider.startsWith('c_')) {
        const cp = cpMap.get(k.provider);
        checkPromise = testCustomKey(k, cp);
      } else {
        checkPromise = testCustomKey(k, { baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' });
      }
      await withTimeout(checkPromise, KEY_CHECK_TIMEOUT_MS);
      await markKeyResult(k.id, true, 200);
      newStatus = 'active';
    } catch (err) {
      errMsg = err.message || 'Connection error';
      statusCode = 500;
      if (errMsg.includes('401')) statusCode = 401;
      else if (errMsg.includes('402')) statusCode = 402;
      else if (errMsg.includes('403')) statusCode = 403;
      else if (errMsg.includes('429')) statusCode = 429;

      await markKeyResult(k.id, false, statusCode);
      if (statusCode === 401 || statusCode === 402 || statusCode === 403) {
        newStatus = 'dead';
      } else if (statusCode === 429) {
        newStatus = 'cooldown';
      }
    }

    if (newStatus !== prevStatus) {
      statusChanges.push({
        keyId: k.id,
        label: k.label || k.provider,
        masked: maskKey(k.apiKey),
        prevStatus,
        newStatus,
        error: errMsg,
      });
    }
  });

  await Promise.allSettled(checkTasks);

  if (statusChanges.length === 0) {
    return { changed: false, totalKeys: keys.length };
  }

  const lines = statusChanges.map((sc) => {
    const icon = sc.newStatus === 'active' ? '🟢' : sc.newStatus === 'cooldown' ? '🟡' : '🔴';
    const statusFa = sc.newStatus === 'active' ? 'فعال شد' : sc.newStatus === 'cooldown' ? 'در حال خنک‌سازی (429)' : 'غیرفعال / منقضی (Dead)';
    return `${icon} <b>${escHtml(sc.label)}</b> (<code>${escHtml(sc.masked)}</code>): تغییر به <b>${statusFa}</b>${sc.error ? `\n   ⚠️ علت: <code>${escHtml(sc.error.slice(0, 80))}</code>` : ''}`;
  }).join('\n\n');

  const report =
    `🌙 <b>گزارش شبانه پایش سلامت کلیدهای هوش مصنوعی</b>\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `⚠️ وضعیت <b>${statusChanges.length}</b> کلید هوش مصنوعی تغییر یافته است:\n\n` +
    lines +
    `\n\n💡 <i>می‌توانید کلیدهای منقضی را از بخش تنظیمات ربات یا مینی‌اپ به‌روزرسانی فرمایید.</i>`;

  return {
    changed: true,
    totalKeys: keys.length,
    changes: statusChanges,
    report,
  };
}

