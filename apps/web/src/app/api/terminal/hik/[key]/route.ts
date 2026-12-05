import { parseHikEvent } from '@adone/core';
import { kick } from '@/server/jobs/enqueue';
import { receiveHik } from '@/server/terminal';

/**
 * Hikvision terminali «HTTP Listening» manzili: `https://app.<domen>/api/terminal/hik/<kalit>` (port 443, HTTPS).
 * Terminal multipart yuboradi: `AccessControllerEvent` (JSON) va ixtiyoriy `Picture` (JPEG). Har 30 soniyada heartBeat.
 * Tez javob: xom hodisa yoziladi → navbat → 200. Tushunarsiz tana ham 200 (terminal navbati tiqilib qolmasin), kalit xato — 404.
 */
const MAX_BODY = 3_000_000;

export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const { key } = await ctx.params;
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return new Response('too large', { status: 413 });
  let json: unknown = null;
  let picture: Buffer | null = null;
  try {
    if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
      const form = await req.formData();
      for (const [name, value] of form.entries()) {
        if (typeof value === 'string') {
          if (json == null && (name === 'AccessControllerEvent' || name === 'event_log' || value.trimStart().startsWith('{'))) json = JSON.parse(value);
        } else if (value.type === 'application/json' || name === 'AccessControllerEvent') {
          // Ba'zi proshivkalar JSON qismini fayl sifatida yuboradi (filename bilan)
          if (json == null) json = JSON.parse(await value.text());
        } else if (!picture && value.size > 0) {
          picture = Buffer.from(await value.arrayBuffer());
        }
      }
    } else {
      json = JSON.parse(await req.text());
    }
  } catch {
    return new Response('OK'); // o'qib bo'lmadi — terminal qayta yubormasin
  }
  const r = await receiveHik(key, parseHikEvent(json), picture);
  if (r.kick) kick();
  return new Response(r.status === 200 ? 'OK' : r.note, { status: r.status });
}
