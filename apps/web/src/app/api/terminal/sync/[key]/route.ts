import { syncList } from '@/server/terminal-sync';

/**
 * Face ID ko'prigi: terminalda bo'lishi kerak bo'lgan xodimlar (raqam, ism, yuz manbalari) va o'chiriladigan raqamlar.
 * `GET /api/terminal/sync/<qurilma kaliti>`. Batafsil — server/terminal-sync.ts.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ key: string }> }) {
  const { key } = await ctx.params;
  const list = await syncList(key);
  if (!list) return new Response('not found', { status: 404 });
  return Response.json(list, { headers: { 'Cache-Control': 'no-store' } });
}
