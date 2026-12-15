const DEFAULT_CRON_URL = 'https://app9260009899.tgcloud.ai/api/cron';

export default {
  /**
   * Cloudflare Worker scheduled handler:
   * - "30 3 * * *" (03:30 UTC = 07:00:00 Asia/Tehran): triggers daily morning digest ({"mode":"digest"})
   * - "*\/20 * * * *" (every 20 min): triggers regular news scan ({})
   */
  async scheduled(event, env, ctx) {
    const url = env.TGCLOUD_CRON_URL || DEFAULT_CRON_URL;
    const payload = event.cron === '30 3 * * *' ? { mode: 'digest' } : {};

    const headers = {
      'Content-Type': 'application/json',
    };
    if (env.TGCLOUD_TOKEN) {
      headers['Authorization'] = `Bearer ${env.TGCLOUD_TOKEN}`;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`tgcloud cron failed (${res.status}): ${text.slice(0, 200)}`);
    }
  },
};
