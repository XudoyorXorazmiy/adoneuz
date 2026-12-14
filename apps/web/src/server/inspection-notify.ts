import 'server-only';
/**
 * Nazorat ✗ → bo'lim xodimlariga xabar (2026-12-14, egasi: «ishchilarning o'zi ham ko'rsin, ko'rib to'g'irlashlari uchun»).
 * `inspection_notify` ishi: bo'lim tekshiruvida kamchilik bo'lsa — shu bo'limning HAMMA faol xodimiga (javobgar ham) matn
 * (mezon, izoh, javobgar) + har ✗ rasmi alohida (izohi — mezon nomi). Vazifa javobgarda qoladi; bu — faqat ko'rsatish.
 * Baza o'qish — withTenant ichida, yuborish — tashqarida; har xodim alohida (`deliver`).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { departments, employees, inspections, media, tenants, tgLinks, users, withPlatform, withTenant } from '@adone/db';
import { formatTime } from '@adone/core';
import { escHtml as esc } from '@/lib/task-text';
import { deliver, miniAppKeyboard } from '@/server/notify';
import { mediaRoot } from '@/server/media';
import { readSettings } from '@/server/settings';
import { send, sendFile } from '@/server/telegram/api';
import type { JobOutcome } from '@/server/jobs/types';

export async function inspectionNotify(tenantId: string, inspectionId: string): Promise<JobOutcome> {
  const data = await withTenant(tenantId, async (tx) => {
    const [r] = await tx
      .select({ i: inspections, dep: departments.name, resp: employees.fullName, inspector: users.name, tz: tenants.timezone })
      .from(inspections)
      .innerJoin(tenants, eq(tenants.id, inspections.tenantId))
      .leftJoin(departments, eq(departments.id, inspections.departmentId))
      .leftJoin(employees, eq(employees.id, inspections.responsibleEmployeeId))
      .leftJoin(users, eq(users.id, inspections.inspectorUserId))
      .where(eq(inspections.id, inspectionId)).limit(1);
    if (!r || r.i.employeeId || !r.i.departmentId) return null;
    const settings = await readSettings(tx);
    const label = (id: string) => settings.inspection.criteria.find((c) => c.id === id)?.label ?? id;
    const fails = r.i.items.filter((it) => !it.ok).map((it) => ({ label: label(it.criterion), note: it.note, mediaId: it.mediaId }));
    const ids = fails.map((f) => f.mediaId).filter((x): x is string => !!x);
    const files = ids.length ? await tx.select({ id: media.id, path: media.path, mime: media.mime }).from(media).where(inArray(media.id, ids)) : [];
    const staff = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.departmentId, r.i.departmentId), eq(employees.status, 'active')));
    return { ...r, fails, files, staff: staff.map((s) => s.id) };
  });
  if (!data) return { skip: 'bo‘lim tekshiruvi emas' };
  if (!data.fails.length) return { skip: 'kamchilik yo‘q' };
  if (!data.staff.length) return { skip: 'bo‘limda faol xodim yo‘q' };
  const chats = await withPlatform((tx) => tx.select({ chatId: tgLinks.chatId }).from(tgLinks)
    .where(and(eq(tgLinks.tenantId, tenantId), eq(tgLinks.kind, 'employee'), inArray(tgLinks.refId, data.staff))));
  if (!chats.length) return { skip: 'xodimlar Telegram ulamagan' };

  const text = [
    `🔍 <b>Nazorat · ${esc(data.dep ?? 'Bo‘lim')}</b> · ${formatTime(data.i.at, data.tz)}`,
    `Kamchiliklar (${data.fails.length}):`,
    ...data.fails.map((f) => `❌ ${esc(f.label)}${f.note ? ` — ${esc(f.note)}` : ''}`),
    '',
    data.resp ? `👤 Javobgar: ${esc(data.resp)}` : '',
    'Birgalikda to‘g‘irlang. Javobgar tuzatib, rasm bilan hisobot beradi.',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  const kb = miniAppKeyboard('/tg', '📋 Mini App’da ko‘rish');
  const photos: Array<{ buf: Buffer; name: string; caption: string; video: boolean }> = [];
  for (const f of data.fails) {
    const m = data.files.find((x) => x.id === f.mediaId);
    if (!m) continue;
    const buf = await readFile(path.join(mediaRoot(), m.path)).catch(() => null);
    if (buf) photos.push({ buf, name: path.basename(m.path), caption: `❌ ${esc(f.label)}${f.note ? ` — ${esc(f.note)}` : ''}`, video: m.mime.startsWith('video/') });
  }
  return deliver(chats, async (chat) => {
    await send(chat, text, kb);
    // Rasm yuborilmasa ham — matn yetgan; qayta urinish takror matn yubormasin
    for (const p of photos) await sendFile(chat, p.video ? 'video' : 'photo', p.buf, p.name, p.caption).catch((e) => console.warn('[inspection_notify] rasm', (e as Error).message));
  });
}
