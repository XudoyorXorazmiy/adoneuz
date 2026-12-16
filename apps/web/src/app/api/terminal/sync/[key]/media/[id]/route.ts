import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { isUuid } from '@adone/core';
import { mediaRoot } from '@/server/media';
import { syncMedia } from '@/server/terminal-sync';

/** Face ID ko'prigi: xodimning yuz manbasi (ro'yxatdan o'tish namunasi yoki kelish videosi) — terminalga yuz yozish uchun. */
export async function GET(_req: Request, ctx: { params: Promise<{ key: string; id: string }> }) {
  const { key, id } = await ctx.params;
  if (!isUuid(id)) return new Response('not found', { status: 404 });
  const m = await syncMedia(key, id);
  if (!m) return new Response('not found', { status: 404 });
  const full = path.join(mediaRoot(), m.path);
  if (!full.startsWith(mediaRoot())) return new Response('not found', { status: 404 });
  const st = await stat(full).catch(() => null);
  if (!st) return new Response('not found', { status: 404 });
  return new Response(Readable.toWeb(createReadStream(full)) as ReadableStream, {
    headers: { 'Content-Type': m.mime, 'Content-Length': String(st.size), 'Cache-Control': 'no-store' },
  });
}
