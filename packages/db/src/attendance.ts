import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { SHIFT_LEAD_MS, addDays, computeDay, lateCheckout, localDate, nextAction, openWorkday, shiftFor, toRuleLike, workdayFor, type DayEvent, type DayResult, type LateCheckout, type ScheduleRule, type Shift } from '@adone/core';
import type { Tx } from './client';
import { attendanceDays, attendanceEvents, employees, leaveRequests, payrollPeriods, schedules } from './schema/index';

/**
 * Kunlik yig'ma — FAQAT shu yerdan yoziladi (CLAUDE.md §1.2): jurnal → core computeDay() → attendance_days.
 * withTenant tranzaksiyasi ichida chaqiriladi (panel, bot, seed, cron bir xil kod).
 */

export function toRule(s: typeof schedules.$inferSelect): ScheduleRule {
  return toRuleLike(s);
}

export async function employeeRule(tx: Tx, employeeId: string): Promise<ScheduleRule | null> {
  const [r] = await tx
    .select({ s: schedules })
    .from(employees)
    .innerJoin(schedules, eq(schedules.id, employees.scheduleId))
    .where(eq(employees.id, employeeId))
    .limit(1);
  return r ? toRule(r.s) : null;
}

/** Hodisa qaysi ish kuniga yoziladi (tungi smena — kechagi sana). */
export async function workdayOf(tx: Tx, employeeId: string, at: Date, tz: string) {
  return workdayFor(await employeeRule(tx, employeeId), at, tz);
}

/**
 * «Keldim/Ketdim/Tanaffus» uchun joriy holat: ish kuni (`workdayFor`) va uning hodisalari. Joriy kunda ochiq kirish bo'lmasa,
 * oldingi kun yopilmagan bo'lsa (yarim tundan keyin «Ketdim», 2026-10-31) — o'sha kun qaytadi: hodisa unga yoziladi, kun qayta
 * hisoblanadi. `open` — hozir ishda (keyingi amal «Ketdim»).
 */
export async function currentWorkday(tx: Tx, employeeId: string, at: Date, tz: string): Promise<{ date: string; shift: Shift | null; events: DayEvent[]; open: boolean }> {
  const rule = await employeeRule(tx, employeeId);
  const wd = workdayFor(rule, at, tz);
  const events = await dayEvents(tx, employeeId, wd.date);
  if (nextAction(events) === 'check_out') return { ...wd, events, open: true };
  const prevDate = addDays(wd.date, -1);
  const prevEvents = await dayEvents(tx, employeeId, prevDate);
  if (openWorkday(at, [{ date: prevDate, events: prevEvents }])) return { date: prevDate, shift: rule ? shiftFor(rule, prevDate, tz) : null, events: prevEvents, open: true };
  return { ...wd, events, open: false };
}

/**
 * Avto-yopilgan kun (bugun yoki kecha), xodim kechroq «Ketdim» bosmoqda — qo'shimcha vaqt so'rash uchun (core lateCheckout).
 * Faqat «Ketdim» oqimida ishlatiladi: «Keldim» uchun emas (kechagi kunga kirish yozilib qolmasin).
 */
export async function autoClosedWorkday(tx: Tx, employeeId: string, at: Date, tz: string): Promise<{ date: string; shift: Shift | null; events: DayEvent[]; late: Extract<LateCheckout, { kind: 'auto_closed' }> } | null> {
  const rule = await employeeRule(tx, employeeId);
  if (!rule) return null;
  const today = localDate(at, tz);
  const todayShift = shiftFor(rule, today, tz);
  for (const date of [today, addDays(today, -1)]) {
    const shift = date === today ? todayShift : shiftFor(rule, date, tz);
    if (!shift) continue;
    // Bugungi smena oynasi boshlangan — kechagi kunga «Ketdim» yozilmaydi (Feruzbek 16.12 20:43 kechagi kunga yozilgan edi)
    if (date !== today && todayShift && at.getTime() >= todayShift.start.getTime() - SHIFT_LEAD_MS) continue;
    const events = await dayEvents(tx, employeeId, date);
    const late = lateCheckout(events, shift, at);
    if (late.kind === 'auto_closed') return { date, shift, events, late };
  }
  return null;
}

export async function dayEvents(tx: Tx, employeeId: string, workDate: string): Promise<DayEvent[]> {
  const rows = await tx
    .select({ id: attendanceEvents.id, kind: attendanceEvents.kind, at: attendanceEvents.serverAt, checkStatus: attendanceEvents.checkStatus, meta: attendanceEvents.meta })
    .from(attendanceEvents)
    .where(and(eq(attendanceEvents.employeeId, employeeId), eq(attendanceEvents.workDate, workDate)))
    .orderBy(asc(attendanceEvents.serverAt));
  return rows;
}

/** Shu kuni tasdiqlangan ruxsat bormi (davomatda «Ruxsatda», kelmagan emas). */
export async function onLeave(tx: Tx, employeeId: string, date: string): Promise<boolean> {
  const r = await tx.select({ id: leaveRequests.id }).from(leaveRequests)
    .where(and(eq(leaveRequests.employeeId, employeeId), eq(leaveRequests.status, 'approved'), lte(leaveRequests.dateFrom, date), gte(leaveRequests.dateTo, date))).limit(1);
  return r.length > 0;
}

/** Bir kunda ruxsatdagi xodimlar (ro'yxat sahifalari uchun, bitta so'rov). */
export async function leavesOn(tx: Tx, date: string): Promise<Set<string>> {
  const r = await tx.select({ e: leaveRequests.employeeId }).from(leaveRequests)
    .where(and(eq(leaveRequests.status, 'approved'), lte(leaveRequests.dateFrom, date), gte(leaveRequests.dateTo, date)));
  return new Set(r.map((x) => x.e));
}

export async function rebuildDay(tx: Tx, input: { tenantId: string; employeeId: string; workDate: string; tz: string; now?: Date }) {
  const [r] = await rebuildDays(tx, { tenantId: input.tenantId, tz: input.tz, now: input.now, items: [{ employeeId: input.employeeId, workDate: input.workDate }] });
  return r!;
}

// ---------- To'plam (tick, kunlik ro'yxat): xodim × kun uchun 3 ta so'rov + bitta upsert, N+1 emas ----------

const key = (employeeId: string, date: string) => `${employeeId}|${date}`;

/** Xodimlarning jadval qoidalari (bitta so'rov). Jadvalsiz — null. */
export async function rulesFor(tx: Tx, employeeIds: string[]): Promise<Map<string, ScheduleRule | null>> {
  const out = new Map<string, ScheduleRule | null>(employeeIds.map((id) => [id, null]));
  if (!employeeIds.length) return out;
  const rows = await tx.select({ id: employees.id, s: schedules }).from(employees).innerJoin(schedules, eq(schedules.id, employees.scheduleId)).where(inArray(employees.id, employeeIds));
  for (const r of rows) out.set(r.id, toRule(r.s));
  return out;
}

/** Hodisalar xodim × kun bo'yicha (bitta so'rov), vaqt tartibida. Kalit — `${employeeId}|${date}`. */
export async function eventsFor(tx: Tx, employeeIds: string[], dates: string[]): Promise<Map<string, DayEvent[]>> {
  const out = new Map<string, DayEvent[]>();
  if (!employeeIds.length || !dates.length) return out;
  const rows = await tx
    .select({ employeeId: attendanceEvents.employeeId, workDate: attendanceEvents.workDate, id: attendanceEvents.id, kind: attendanceEvents.kind, at: attendanceEvents.serverAt, checkStatus: attendanceEvents.checkStatus, meta: attendanceEvents.meta })
    .from(attendanceEvents)
    .where(and(inArray(attendanceEvents.employeeId, employeeIds), inArray(attendanceEvents.workDate, dates)))
    .orderBy(asc(attendanceEvents.serverAt));
  for (const { employeeId, workDate, ...e } of rows) {
    const k = key(employeeId, workDate);
    const list = out.get(k) ?? [];
    list.push(e);
    out.set(k, list);
  }
  return out;
}

/** Tasdiqlangan ruxsat kunlari (bitta so'rov). Kalit — `${employeeId}|${date}`. */
export async function leavesFor(tx: Tx, employeeIds: string[], dates: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!employeeIds.length || !dates.length) return out;
  const from = [...dates].sort()[0]!;
  const to = [...dates].sort().at(-1)!;
  const rows = await tx.select({ e: leaveRequests.employeeId, from: leaveRequests.dateFrom, to: leaveRequests.dateTo }).from(leaveRequests)
    .where(and(inArray(leaveRequests.employeeId, employeeIds), eq(leaveRequests.status, 'approved'), lte(leaveRequests.dateFrom, to), gte(leaveRequests.dateTo, from)));
  for (const r of rows) for (const d of dates) if (r.from <= d && d <= r.to) out.add(key(r.e, d));
  return out;
}

export interface DayInput { employeeId: string; workDate: string }

/** Yig'ma ustunlari (upsert'da solishtiriladi va yangilanadi). */
const DAY_COLS = ['shift_start', 'shift_end', 'first_in', 'last_out', 'worked_minutes', 'late_minutes', 'early_leave_minutes', 'overtime_minutes', 'status', 'is_open', 'suspicious'] as const;

/**
 * Bir nechta xodim × kun yig'masini qayta qurish: 3 ta o'qish (qoidalar, hodisalar, ruxsatlar) + bitta upsert.
 * `preloaded` — chaqiruvchi allaqachon o'qigan bo'lsa (tick: o'qib, avto-yopish qo'shib, keyin quradi).
 *
 * Qator FAQAT qiymati o'zgarsa yoziladi (2026-11-22): tick har 10 daqiqada hamma xodimning kecha/bugungi qatorini qayta yozardi
 * — 618 qator 88 162 marta yangilangan edi. Endi yopilgan/kelmagan kun tegilmaydi; `updated_at` ham faqat haqiqiy o'zgarishda
 * siljiydi (ish haqi «eskirdimi» tekshiruvi shunga qaraydi).
 *
 * `staleGuard` — tick uchun: u hodisalarni o'qib, biroz keyin yozadi. Orada xodim «Keldim» bossa (o'z tranzaksiyasida kunni
 * to'g'ri qurib ketadi), tick eski natija bilan uni «kelmadi»ga qaytarib qo'yardi (keyingi tick'gacha, 10 daqiqa). Himoya:
 * qator `readAt` dan keyin yangilangan bo'lsa yoki kun hodisalari soni o'qilgandagidan farq qilsa — bu qator yozilmaydi.
 */
export async function rebuildDays(tx: Tx, input: {
  tenantId: string; tz: string; now?: Date; items: DayInput[];
  preloaded?: { rules: Map<string, ScheduleRule | null>; events: Map<string, DayEvent[]>; leaves: Set<string> };
  staleGuard?: { readAt: Date };
}): Promise<DayResult[]> {
  if (!input.items.length) return [];
  const ids = [...new Set(input.items.map((i) => i.employeeId))];
  const dates = [...new Set(input.items.map((i) => i.workDate))];
  const rules = input.preloaded?.rules ?? (await rulesFor(tx, ids));
  const events = input.preloaded?.events ?? (await eventsFor(tx, ids, dates));
  const leaves = input.preloaded?.leaves ?? (await leavesFor(tx, ids, dates));
  const now = input.now ?? new Date();
  const results: DayResult[] = [];
  const values = input.items.map((i) => {
    const rule = rules.get(i.employeeId) ?? null;
    const shift = rule ? shiftFor(rule, i.workDate, input.tz) : null;
    const r = computeDay({ events: events.get(key(i.employeeId, i.workDate)) ?? [], shift, now, onLeave: leaves.has(key(i.employeeId, i.workDate)) });
    results.push(r);
    return {
      tenantId: input.tenantId,
      employeeId: i.employeeId,
      workDate: i.workDate,
      shiftStart: shift?.start ?? null,
      shiftEnd: shift?.end ?? null,
      firstIn: r.firstIn,
      lastOut: r.lastOut,
      workedMinutes: r.workedMinutes,
      lateMinutes: r.lateMinutes,
      earlyLeaveMinutes: r.earlyLeaveMinutes,
      overtimeMinutes: r.overtimeMinutes,
      status: r.status,
      isOpen: r.open,
      suspicious: r.suspicious,
    };
  });
  const ex = (c: string) => sql.raw(`excluded.${c}`);
  const changed = sql.raw(`(${DAY_COLS.map((c) => `attendance_days.${c}`).join(', ')}) is distinct from (${DAY_COLS.map((c) => `excluded.${c}`).join(', ')})`);
  let setWhere = changed;
  if (input.staleGuard) {
    const seen = sql.join(input.items.map((i) => sql`(${i.employeeId}::uuid, ${i.workDate}::date, ${(events.get(key(i.employeeId, i.workDate)) ?? []).length}::int)`), sql`, `);
    setWhere = sql`${changed}
      and attendance_days.updated_at <= ${input.staleGuard.readAt.toISOString()}::timestamptz
      and (select count(*)::int from attendance_events ae where ae.employee_id = excluded.employee_id and ae.work_date = excluded.work_date)
        = (select seen.n from (values ${seen}) as seen(employee_id, work_date, n) where seen.employee_id = excluded.employee_id and seen.work_date = excluded.work_date)`;
  }
  await tx
    .insert(attendanceDays)
    .values(values)
    .onConflictDoUpdate({
      target: [attendanceDays.tenantId, attendanceDays.employeeId, attendanceDays.workDate],
      set: {
        shiftStart: ex('shift_start'), shiftEnd: ex('shift_end'), firstIn: ex('first_in'), lastOut: ex('last_out'), workedMinutes: ex('worked_minutes'),
        lateMinutes: ex('late_minutes'), earlyLeaveMinutes: ex('early_leave_minutes'), overtimeMinutes: ex('overtime_minutes'), status: ex('status'),
        isOpen: ex('is_open'), suspicious: ex('suspicious'), updatedAt: new Date(),
      },
      setWhere,
    });
  return results;
}

/**
 * Jadval o'zgarganda tabelni yangilash: tick faqat kecha/bugunni quradi, shuning uchun eski kunlar eski vaqt bilan
 * qolib ketardi. Bu yerda — shu xodimlarning allaqachon bor kunlari (bugungacha, ko'pi bilan 62 kun orqaga),
 * yopilgan ish haqi oylari bundan mustasno (o'zgarmas nusxa). Qaytaradi: qayta qurilgan kunlar soni.
 */
export async function rebuildOpenDays(tx: Tx, input: { tenantId: string; tz: string; employeeIds: string[]; now?: Date }): Promise<number> {
  const ids = [...new Set(input.employeeIds)];
  if (!ids.length) return 0;
  const now = input.now ?? new Date();
  const today = localDate(now, input.tz);
  const from = addDays(today, -62);
  const closed = new Set(
    (await tx.select({ month: payrollPeriods.month }).from(payrollPeriods)
      .where(and(eq(payrollPeriods.tenantId, input.tenantId), eq(payrollPeriods.status, 'closed')))).map((r) => r.month),
  );
  const rows = await tx
    .select({ employeeId: attendanceDays.employeeId, workDate: attendanceDays.workDate })
    .from(attendanceDays)
    .where(and(eq(attendanceDays.tenantId, input.tenantId), inArray(attendanceDays.employeeId, ids), gte(attendanceDays.workDate, from), lte(attendanceDays.workDate, today)));
  const items = rows.filter((r) => !closed.has(r.workDate.slice(0, 7)));
  for (let i = 0; i < items.length; i += 500) {
    await rebuildDays(tx, { tenantId: input.tenantId, tz: input.tz, now, items: items.slice(i, i + 500) });
  }
  return items.length;
}
