const DEFAULT_MANAGE_BASE = 'https://cloud.telegram.org';

/**
 * Extract "app<id>" from TGCLOUD_TOKEN ("app<id>:<secret>").
 */
function extractAppId(token) {
  const idx = token.indexOf(':');
  if (idx <= 0) {
    throw new Error('Invalid TGCLOUD_TOKEN format (expected "app<id>:<secret>")');
  }
  return token.slice(0, idx);
}

export default {
  /**
   * Cloudflare Worker scheduled handler:
   * - "30 3 * * *" (03:30 UTC = 07:00:00 Asia/Tehran): triggers daily morning digest ({"mode":"digest"})
   * - "*\/20 * * * *" (every 20 min): triggers regular news scan ({})
   *
   * Note: /api/cron on app<id>.tgcloud.ai is a Telegram Mini App endpoint that
   * requires WebApp initData (always 401 for Bearer tokens). Programmatic cron
   * invokes endpoints/cron via the tgcloud Management API (/manage/get + /manage/run).
   */
  async scheduled(event, env, ctx) {
    const token = env.TGCLOUD_TOKEN;
    if (!token) {
      throw new Error('Missing TGCLOUD_TOKEN secret');
    }

    const appId = extractAppId(token);
    const baseUrl = (env.TGCLOUD_MANAGE_BASE || DEFAULT_MANAGE_BASE).replace(/\/+$/, '');
    const payload = event.cron === '30 3 * * *' ? { mode: 'digest' } : {};
    const authHeaders = {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    const getRes = await fetch(`${baseUrl}/${appId}/manage/get`, {
      method: 'GET',
      headers: authHeaders,
    });
    if (!getRes.ok) {
      const text = await getRes.text().catch(() => '');
      throw new Error(`tgcloud manage/get failed (${getRes.status}): ${text.slice(0, 200)}`);
    }
    const getData = await getRes.json();
    const sources = getData?.result?.canonical_modules;
    if (!sources || !sources['endpoints/cron']) {
      throw new Error('tgcloud manage/get did not return endpoints/cron module');
    }

    const runRes = await fetch(`${baseUrl}/${appId}/manage/run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        module: 'endpoints/cron',
        sources,
        args: payload,
        ctx: {},
      }),
    });

    if (!runRes.ok) {
      const text = await runRes.text().catch(() => '');
      throw new Error(`tgcloud manage/run failed (${runRes.status}): ${text.slice(0, 200)}`);
    }
  },
};
