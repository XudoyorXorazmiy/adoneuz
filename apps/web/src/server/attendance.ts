import 'server-only';
/** Davomat ko'rinishlari (panel). Hisob — core computeDay(); jurnal — attendance_events (append-only). */
import { and, asc, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import { attendanceDays, attendanceEvents, branches, departments, deviceEvents, employees, leavesOn, media, schedules, toRule, withTenant, type Tx } from '@adone/db';
import { computeDay, localDate, monthDays, shiftFor, terminalEventTime, workedOn, type DayResult, type DayStatus, type Shift } from '@adone/core';
import type { TenantUser } from '@/lib/auth/session';
import { departmentScope, inScope, inTenant } from './scope';

export interface DayRow {
  id: string;
  fullName: string;
  phone: string | null;
  telegramUsername: string | null;
  position: string | null;
  departmentName: string | null;
  branchName: string | null;
  branchRadiusM: number | null;
  scheduleName: string | null;
  shift: Shift | null;
  result: DayResult;
  events: Array<{
    id: string; kind: string; at: Date; checkStatus: 'ok' | 'suspicious' | 'rejected'; distanceM: number | null; accuracyM: number | null;
    lat: number | null; lng: number | null; isLive: boolean | null; mediaId: string | null; reasons: string[]; source: string; meta: Record<string, unknown> | null;
    faceScore: number | null;
  }>;
  /** Terminalda «Ish yuzasidan chiqish» / «Ishga qaytdim» (davomat hodisasi emas — kun yopilmaydi) */
  trips: Array<{ id: string; at: Date; dir: 'out' | 'in'; mediaId: string | null }>;
}

export interface DayFilter {
  date: string;
  branchId?: string;
  departmentId?: string;
}

/** Bir kunlik davomat — har faol xodim uchun hisob xotirada (ochiq kunlar «hozirgacha» bilan). */
export async function listDay(user: TenantUser, f: DayFilter, tx0?: Tx): Promise<DayRow[]> {
  const tz = user.tenantTimezone;
  return inTenant(user.tenantId, tx0, async (tx) => {
    const scope = await departmentScope(tx, user);
    const emps = await tx
      .select({ e: employees, s: schedules, departmentName: departments.name, branchName: branches.name, branchRadiusM: branches.radiusM })
      .from(employees)
      .leftJoin(schedules, eq(schedules.id, employees.scheduleId))
      .leftJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(branches, eq(branches.id, employees.branchId))
      .where(and(eq(employees.status, 'active'), inScope(employees.departmentId, scope), f.branchId ? eq(employees.branchId, f.branchId) : undefined, f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined))
      .orderBy(asc(employees.fullName));
    if (emps.length === 0) return [];
    const evs = await tx
      .select()
      .from(attendanceEvents)
      .where(and(eq(attendanceEvents.workDate, f.date), inArray(attendanceEvents.employeeId, emps.map((x) => x.e.id))))
      .orderBy(asc(attendanceEvents.serverAt));
    const leave = await leavesOn(tx, f.date);
    const byEmp = new Map<string, typeof evs>();
    for (const e of evs) byEmp.set(e.employeeId, [...(byEmp.get(e.employeeId) ?? []), e]);
    const biz = await tx
      .select({ id: deviceEvents.id, employeeId: deviceEvents.employeeId, note: deviceEvents.note, eventAt: deviceEvents.eventAt, receivedAt: deviceEvents.receivedAt, mediaId: deviceEvents.mediaId })
      .from(deviceEvents)
      .where(and(eq(deviceEvents.workDate, f.date), eq(deviceEvents.status, 'business')));
    const trips = new Map<string, DayRow['trips']>();
    for (const b of biz) {
      if (!b.employeeId) continue;
      const list = trips.get(b.employeeId) ?? [];
      list.push({ id: b.id, at: terminalEventTime(b.eventAt, b.receivedAt).at, dir: b.note === 'business_in' ? 'in' : 'out', mediaId: b.mediaId });
      trips.set(b.employeeId, list);
    }
    for (const list of trips.values()) list.sort((a, b) => a.at.getTime() - b.at.getTime());
    const now = new Date();
    return emps.map(({ e, s, departmentName, branchName, branchRadiusM }) => {
      const list = byEmp.get(e.id) ?? [];
      const shift = s ? shiftFor(toRule(s), f.date, tz) : null;
      const result = computeDay({ events: list.map((x) => ({ id: x.id, kind: x.kind, at: x.serverAt, checkStatus: x.checkStatus, meta: x.meta })), shift, now, onLeave: leave.has(e.id) });
      return {
        id: e.id, fullName: e.fullName, phone: e.phone, telegramUsername: e.telegramUsername, position: e.position, departmentName, branchName, branchRadiusM, scheduleName: s?.name ?? null, shift, result,
        events: list.map((x) => ({
          id: x.id, kind: x.kind, at: x.serverAt, checkStatus: x.checkStatus, distanceM: x.distanceM, accuracyM: x.accuracyM, lat: x.lat, lng: x.lng,
          isLive: x.isLiveLocation, mediaId: x.mediaId, reasons: x.reasons, source: x.source, meta: x.meta ?? null,
          faceScore: x.faceScore,
        })),
        trips: trips.get(e.id) ?? [],
      };
    });
  });
}

export function summarize(rows: DayRow[]) {
  const c = { all: rows.length, present: 0, late: 0, absent: 0, leave: 0, off: 0, holiday: 0, inside: 0, suspicious: 0 };
  for (const r of rows) {
    c[r.result.status as DayStatus]++;
    if (r.result.open) c.inside++;
    if (r.result.suspicious) c.suspicious++;
  }
  return c;
}

/** Oylik tabel: attendance_days dan (cron va har hodisa yangilaydi). */
export async function monthGrid(user: TenantUser, month: string, departmentId?: string) {
  const from = `${month}-01`;
  const to = monthDays(month).at(-1)!; // oyning haqiqiy oxirgi kuni (30/28 kunlik oylar)
  return withTenant(user.tenantId, async (tx) => {
    const scope = await departmentScope(tx, user);
    const emps = await tx
      .select({ id: employees.id, status: employees.status, fullName: employees.fullName, position: employees.position, departmentName: departments.name, branchId: employees.branchId })
      .from(employees)
      .leftJoin(departments, eq(departments.id, employees.departmentId))
      .where(and(ne(employees.status, 'invited'), ne(employees.status, 'pending'), inScope(employees.departmentId, scope), departmentId ? eq(employees.departmentId, departmentId) : undefined))
      .orderBy(asc(employees.fullName));
    const days = emps.length
      ? await tx.select().from(attendanceDays).where(and(gte(attendanceDays.workDate, from), lte(attendanceDays.workDate, to), inArray(attendanceDays.employeeId, emps.map((e) => e.id))))
      : [];
    const cells = new Map<string, (typeof days)[number]>();
    for (const d of days) cells.set(`${d.employeeId}:${d.workDate}`, d);
    // O'chirilgan xodim — faqat shu oyda ishlagan bo'lsa
    const shown = emps.filter((e) => e.status !== 'disabled' || days.some((d) => d.employeeId === e.id && workedOn(d)));
    return { emps: shown, cells };
  });
}

export function monthTotals(empId: string, dates: string[], cells: Map<string, { status: DayStatus; workedMinutes: number; lateMinutes: number; overtimeMinutes: number }>) {
  const t = { worked: 0, presentDays: 0, lateDays: 0, lateMinutes: 0, absentDays: 0, leaveDays: 0, overtime: 0 };
  for (const d of dates) {
    const c = cells.get(`${empId}:${d}`);
    if (!c) continue;
    t.worked += c.workedMinutes;
    t.overtime += c.overtimeMinutes;
    if (c.status === 'present' || c.status === 'late') t.presentDays++;
    if (c.status === 'late') { t.lateDays++; t.lateMinutes += c.lateMinutes; }
    if (c.status === 'absent') t.absentDays++;
    if (c.status === 'leave') t.leaveDays++;
  }
  return t;
}

/** Media fayli: faqat shu ishxona (RLS). */
export async function mediaFor(tenantId: string, id: string) {
  return withTenant(tenantId, async (tx) => {
    const [m] = await tx.select().from(media).where(eq(media.id, id)).limit(1);
    return m ?? null;
  });
}

export function today(user: TenantUser) {
  return localDate(new Date(), user.tenantTimezone);
}

