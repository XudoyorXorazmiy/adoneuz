/**
 * Nazorat ✗ → bo'lim xodimlari (2026-12-14) — lokal bazada (seed'dan keyin):
 *   1) ✗ bilan bo'lim tekshiruvi → javobgarga vazifa + `inspection_notify` ishi;
 *   2) shu mezon qayta ✗ → yangi vazifa ochilmaydi, eski vazifaga «Qayta tekshiruv» izohi + javobgarga xabar ishi;
 *   3) `inspectionNotify` — bo'limning har Telegram ulagan xodimiga matn + rasm (Telegram soxta fetch bilan);
 *   4) xodim Mini App'i: `myDepartmentInspection` va rasm ruxsati (`mediaInMyDepartmentInspection`), boshqa bo'lim — yo'q.
 *   cd apps/web && node --conditions=react-server --import tsx scripts/test-inspection-notify.ts
 * Sinov yozuvlari (tekshiruv, vazifa, tg_links) lokal bazada qoladi — seed qayta yozadi.
 */
import '@adone/db/load-env';
import assert from 'node:assert/strict';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { departments, employees, inspections, jobs, memberships, pool, taskEvents, tasks, tenants, tgLinks, users, withPlatform, withTenant } from '@adone/db';
import { saveInspection } from '../src/server/inspections';
import { mediaInMyDepartmentInspection, myDepartmentInspection } from '../src/server/inspections';
import { inspectionNotify } from '../src/server/inspection-notify';
import { writeMediaFile } from '../src/server/media';
import type { TenantUser } from '../src/lib/auth/session';

// 1×1 JPEG
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

async function main() {
  const t = (await withPlatform((tx) => tx.select().from(tenants).where(eq(tenants.slug, 'mudom-bozor'))))[0]!;
  const T = t.id;
  const [own] = await withPlatform((tx) => tx.select({ id: users.id, name: users.name, phone: users.phone }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, T), eq(memberships.role, 'owner'))).limit(1));
  const owner: TenantUser = { id: own!.id, name: own!.name, phone: own!.phone, isPlatformAdmin: false, tenantId: T, tenantName: t.name, tenantStatus: t.status, tenantTimezone: t.timezone, role: 'owner' } as TenantUser;

  // Kamida 2 faol xodimli bo'lim; javobgar — birinchisi
  const deps = await withTenant(T, (tx) => tx.select({ id: departments.id, name: departments.name, n: sql<number>`count(${employees.id})::int` })
    .from(departments).innerJoin(employees, and(eq(employees.departmentId, departments.id), eq(employees.status, 'active')))
    .where(eq(departments.isActive, true)).groupBy(departments.id, departments.name).orderBy(desc(sql`count(${employees.id})`)));
  const dep = deps.find((d) => d.n >= 2)!;
  assert.ok(dep, "2+ xodimli bo'lim yo'q");
  const staff = await withTenant(T, (tx) => tx.select({ id: employees.id, name: employees.fullName }).from(employees).where(and(eq(employees.departmentId, dep.id), eq(employees.status, 'active'))));
  await withTenant(T, (tx) => tx.update(departments).set({ responsibleEmployeeId: staff[0]!.id }).where(eq(departments.id, dep.id)));
  // Har xodimga soxta Telegram bog'lanishi (yo'q bo'lsa)
  await withPlatform(async (tx) => {
    let chat = 990_000_100;
    for (const s of staff) {
      const [has] = await tx.select({ id: tgLinks.chatId }).from(tgLinks).where(and(eq(tgLinks.tenantId, T), eq(tgLinks.kind, 'employee'), eq(tgLinks.refId, s.id))).limit(1);
      if (!has) await tx.insert(tgLinks).values({ tenantId: T, kind: 'employee', refId: s.id, chatId: chat, telegramUserId: chat }).onConflictDoNothing();
      chat++;
    }
  });

  // Shu bo'limning ochiq «Tozalik» vazifalarini yopib qo'yamiz (toza boshlash)
  const title = `${dep.name}: Tozalik`;
  await withTenant(T, (tx) => tx.execute(sql`update tasks set status='cancelled' where status in ('new','accepted','in_progress','submitted','revision') and batch_id in (select id from task_batches where title=${title})`));

  const photo = async () => writeMediaFile({ tenantId: T, employeeId: staff[0]!.id, kind: 'attachment', data: JPEG, mime: 'image/jpeg', ext: 'jpg' });
  const items = async (note: string) => [{ criterion: 'tozalik', ok: false, note, photo: await photo() }, { criterion: 'polka', ok: true }];

  // 1) Birinchi ✗ → yangi vazifa + inspection_notify
  const r1 = await saveInspection(owner, { departmentId: dep.id, items: await items('Pol iflos') });
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.equal(r1.tasks, 1, 'birinchi ✗ — 1 vazifa');
  const i1 = (await withTenant(T, (tx) => tx.select().from(inspections).where(eq(inspections.id, r1.id))))[0]!;
  const job1 = await withPlatform((tx) => tx.select().from(jobs).where(and(eq(jobs.type, 'inspection_notify'), sql`${jobs.payload}->>'inspectionId' = ${r1.id}`)));
  assert.equal(job1.length, 1, 'inspection_notify navbatda');

  // 2) Qayta ✗ → vazifa yangilanmaydi, izoh + task_notify comment
  const r2 = await saveInspection(owner, { departmentId: dep.id, items: await items('Hali ham iflos') });
  assert.ok(r2.ok);
  const i2 = (await withTenant(T, (tx) => tx.select().from(inspections).where(eq(inspections.id, r2.id))))[0]!;
  assert.deepEqual(i2.taskIds, i1.taskIds, 'qayta tekshiruv — o‘sha vazifa');
  const ev = await withTenant(T, (tx) => tx.select({ c: taskEvents.comment, from: taskEvents.fromStatus, to: taskEvents.toStatus }).from(taskEvents).where(and(eq(taskEvents.taskId, i1.taskIds[0]!), isNotNull(taskEvents.comment))));
  const re = ev.find((e) => e.c?.startsWith('🔍 Qayta tekshiruv'));
  assert.ok(re && re.c!.includes('Hali ham iflos') && re.from === re.to, `izoh: ${JSON.stringify(ev)}`);
  const cj = await withPlatform((tx) => tx.select().from(jobs).where(and(eq(jobs.type, 'task_notify'), sql`${jobs.payload}->>'taskId' = ${i1.taskIds[0]!}`, sql`${jobs.payload}->>'kind' = 'comment'`)));
  assert.ok(cj.length >= 1, 'javobgarga izoh xabari navbatda');

  // 3) inspectionNotify — Telegram soxta: har xodimga matn + rasm
  process.env.PLATFORM_BOT_TOKEN = 'test:token';
  const calls: Array<{ method: string; chat: string; text?: string; caption?: string }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const method = String(url).split('/').pop()!;
    if (init?.body instanceof FormData) calls.push({ method, chat: String(init.body.get('chat_id')), caption: String(init.body.get('caption') ?? '') });
    else { const b = JSON.parse(String(init?.body ?? '{}')); calls.push({ method, chat: String(b.chat_id), text: b.text }); }
    return new Response(JSON.stringify({ ok: true, result: {} }), { headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const out = await inspectionNotify(T, r2.id);
  globalThis.fetch = realFetch;
  assert.deepEqual(out, {});
  const texts = calls.filter((c) => c.method === 'sendMessage');
  const pics = calls.filter((c) => c.method === 'sendPhoto');
  assert.equal(texts.length, staff.length, `har xodimga matn (${staff.length})`);
  assert.equal(pics.length, staff.length, 'har xodimga 1 rasm');
  assert.ok(texts[0]!.text!.includes(`Nazorat · ${dep.name}`) && texts[0]!.text!.includes('Tozalik — Hali ham iflos') && texts[0]!.text!.includes(staff[0]!.name), texts[0]!.text);
  assert.ok(pics[0]!.caption!.includes('Tozalik'));

  // 4) Xodim Mini App'i
  const me = { tenantId: T, tz: t.timezone, departmentId: dep.id };
  const card = await myDepartmentInspection(me);
  assert.ok(card && card.fails.length === 1 && card.fails[0]!.label === 'Tozalik' && card.fails[0]!.state === 'open' && card.okCount === 1 && card.total === 2, JSON.stringify(card));
  assert.equal(await mediaInMyDepartmentInspection(T, dep.id, card.fails[0]!.mediaId!), true);
  const other = deps.find((d) => d.id !== dep.id)!;
  assert.equal(await mediaInMyDepartmentInspection(T, other.id, card.fails[0]!.mediaId!), false, 'boshqa bo‘lim rasmi — yo‘q');
  // Javobgar hisobot topshirsa — «Tekshiruvda»
  await withTenant(T, (tx) => tx.update(tasks).set({ status: 'submitted' }).where(inArray(tasks.id, i2.taskIds)));
  assert.equal((await myDepartmentInspection(me))!.fails[0]!.state, 'submitted');

  console.log(`OK: ${dep.name} (${staff.length} xodim) — vazifa, qayta izoh, ${texts.length} xabar + ${pics.length} rasm, Mini App kartochkasi`);
  console.log(`MINIAPP_EMP=${staff[1]!.id}`);
}

main().then(() => pool.end()).catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
