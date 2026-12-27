import 'server-only';
/**
 * Face ID terminali (Hikvision) → davomat. Ikki qadam:
 *   1) `receiveHik` (webhook, tez): qurilma kalit bo'yicha topiladi, xom hodisa yagona (qurilma + tartib raqami) yoziladi, rasm
 *      saqlanadi, navbatga `device_event` qo'yiladi. Takror (terminal arxivni qayta yuborganda) — jim o'tkazib yuboriladi.
 *   2) `processDeviceEvent` (navbat): xodim terminal raqami bo'yicha topiladi, kelish/ketish yoziladi (core terminalAction),
 *      kun qayta hisoblanadi, rahbarlarga xabar (kechikdi; ish vaqtida chiqib qaytdi).
 * Terminal ekranidagi tugma (`button`): «Keldim»/«Ketdim» yo'nalishni aniq aytadi; «Ish yuzasidan chiqish»/«Ishga qaytdim» davomat
 * hodisasi YOZMAYDI — kun ochiq qoladi (vaqt ishlangan hisoblanadi), o'tish `business` holatida qoladi va rahbarlarga xabar ketadi.
 * Xodimning o'ziga botda tasdiq boradi (botdagi «Keldim» kabi): keldi/ketdi/chiqdi/qaytdi va noto'g'ri tugma — faqat yangi o'tishda.
 * Geozona tekshirilmaydi: terminal joyida mahkamlangan, filial qurilmadan olinadi. Qoidalar — packages/core/src/terminal.ts.
 */
import { randomBytes } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { attendanceEvents, autoClosedWorkday, currentWorkday, deviceEvents, devices, employees, rebuildDay, tenants, withPlatform, withTenant } from '@adone/db';
import { effectiveEvents, formatMinutes, formatTime, isFirstCheckIn, hikButton, isHikPass, isHikUnknownFace, terminalAction, terminalEventTime, type DeviceDirection, type DeviceEventStatus, type HikEvent } from '@adone/core';
import { escHtml as esc } from '@/lib/task-text';
import { closeOverdueWorkday } from '@/server/checkin';
import { enqueue } from '@/server/jobs/enqueue';
import type { JobOutcome } from '@/server/jobs/types';
import { insertMedia, writeMediaFile } from '@/server/media';
import { queueNotifyEmployee, queueNotifyMembers } from '@/server/notify';

/** Kechikib kelgan (uzilishdan keyingi) hodisa uchun rahbarga xabar yuborilmaydi — faqat shu oraliqdagi yangi hodisalar. */
const FRESH_MS = 10 * 60_000;
const MAX_PICTURE_BYTES = 2_000_000;

export const newDeviceKey = () => randomBytes(18).toString('base64url');

export type ReceiveResult = { status: 200 | 403 | 404; note: string; kick?: boolean };

/** Webhook: `key` — manzildagi sir. Javob tez qaytishi kerak (terminal navbatdagi keyingi hodisani kutadi). */
export async function receiveHik(key: string, ev: HikEvent, picture: Buffer | null, receivedAt = new Date()): Promise<ReceiveResult> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return { status: 404, note: 'kalit shakli noto‘g‘ri' };
  const device = await withPlatform(async (tx) => {
    const [d] = await tx.select().from(devices).where(eq(devices.key, key)).limit(1);
    if (!d || !d.isActive) return null;
    // Seriya raqami birinchi hodisada bog'lanadi; keyin boshqa qurilma shu kalit bilan yubora olmaydi
    if (ev.deviceSerial && !d.serial) {
      await tx.update(devices).set({ serial: ev.deviceSerial, lastSeenAt: receivedAt }).where(and(eq(devices.id, d.id), isNull(devices.serial)));
      return { ...d, serial: ev.deviceSerial };
    }
    if (ev.deviceSerial && d.serial && ev.deviceSerial !== d.serial) return { ...d, mismatch: true as const };
    await tx.update(devices).set({ lastSeenAt: receivedAt }).where(eq(devices.id, d.id));
    return d;
  });
  if (!device) return { status: 404, note: 'qurilma topilmadi yoki o‘chirilgan' };
  if ('mismatch' in device) return { status: 403, note: 'seriya raqami mos emas' };
  if (ev.type !== 'access' || ev.serialNo == null) return { status: 200, note: ev.type };
  const serialNo = ev.serialNo;

  const pass = isHikPass(ev);
  const known = await withTenant(device.tenantId, async (tx) => {
    const [r] = await tx.select({ id: deviceEvents.id }).from(deviceEvents).where(and(eq(deviceEvents.deviceId, device.id), eq(deviceEvents.serialNo, serialNo))).limit(1);
    return !!r;
  });
  if (known) return { status: 200, note: 'takror' };

  // Rasm diskka tranzaksiyadan tashqarida (media.ts qoidasi); faqat o'tish va tanilmagan yuz uchun
  const keepPicture = picture && picture.length > 0 && picture.length <= MAX_PICTURE_BYTES && (pass || isHikUnknownFace(ev));
  const file = keepPicture ? await writeMediaFile({ tenantId: device.tenantId, employeeId: null, kind: 'checkin_photo', data: picture!, mime: 'image/jpeg', ext: 'jpg' }).catch(() => null) : null;

  const fresh = await withTenant(device.tenantId, async (tx) => {
    const status: DeviceEventStatus = pass ? 'new' : isHikUnknownFace(ev) ? 'unknown_face' : 'other';
    const [row] = await tx.insert(deviceEvents).values({
      tenantId: device.tenantId, deviceId: device.id, serialNo, eventAt: ev.at, receivedAt, major: ev.major, sub: ev.sub,
      employeeNo: ev.employeeNo, verifyMode: ev.verifyMode, button: ev.button, status,
    }).onConflictDoNothing().returning({ id: deviceEvents.id });
    if (!row) return false; // parallel takror
    if (file) await tx.update(deviceEvents).set({ mediaId: await insertMedia(tx, file) }).where(eq(deviceEvents.id, row.id));
    // Bo'shliq: oldingi hodisa raqami bizdagi oxirgisidan katta — orada yetib kelmaganlar bor
    const gap = ev.frontSerialNo != null && device.lastSerialNo != null && ev.frontSerialNo > device.lastSerialNo ? ev.frontSerialNo - device.lastSerialNo : 0;
    await tx.update(devices).set({
      lastSerialNo: sql`greatest(coalesce(${devices.lastSerialNo}, 0), ${serialNo})`, missedEvents: sql`${devices.missedEvents} + ${gap}`, updatedAt: receivedAt,
    }).where(eq(devices.id, device.id));
    if (pass) await enqueue(tx, device.tenantId, 'device_event', { id: row.id }, { maxAttempts: 5 });
    return pass;
  });
  return { status: 200, note: pass ? 'navbatda' : 'yozildi', kick: fresh };
}

/** Navbat ishi: bitta o'tishni davomatga yozadi. Qayta urinishda takror yozmaydi (status `new` emas → skip). */
export async function processDeviceEvent(tenantId: string, deviceEventId: string, now = new Date()): Promise<JobOutcome> {
  return withTenant(tenantId, async (tx) => {
    const [row] = await tx.select({ ev: deviceEvents, d: devices }).from(deviceEvents).innerJoin(devices, eq(devices.id, deviceEvents.deviceId)).where(eq(deviceEvents.id, deviceEventId)).limit(1);
    if (!row) return { skip: 'hodisa topilmadi' };
    const { ev, d } = row;
    if (ev.status !== 'new') return { skip: `allaqachon: ${ev.status}` };
    const done = async (status: DeviceEventStatus, note: string, patch: { employeeId?: string; attendanceEventId?: string; workDate?: string } = {}): Promise<JobOutcome> => {
      await tx.update(deviceEvents).set({ status, note, ...patch }).where(eq(deviceEvents.id, ev.id));
      return status === 'matched' || status === 'business' ? {} : { skip: note };
    };
    const { at, clockAhead } = terminalEventTime(ev.eventAt, ev.receivedAt);
    // Terminal birinchi ulanishda butun arxivini yuboradi — qurilma qo'shilishidan oldingi o'tishlar davomatga kirmaydi
    if (at.getTime() < d.createdAt.getTime()) return done('old', 'qurilma qo‘shilishidan oldingi hodisa');
    if (!ev.employeeNo) return done('other', 'xodim raqami yo‘q');

    // Xodim qatori qulflanadi: terminal va bot bir vaqtda — ikkinchisi kutadi (recordCheck bilan bir xil)
    const [e] = await tx.select().from(employees).where(and(eq(employees.deviceCode, ev.employeeNo), eq(employees.status, 'active'))).for('update').limit(1);
    if (!e) return done('unmatched', `terminal raqami ${ev.employeeNo} hech bir faol xodimga biriktirilmagan`);
    const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).limit(1);
    const tz = t!.tz;

    let wd = await currentWorkday(tx, e.id, at, tz);
    // Kechagi kun ochiq qolgan va avto-yopish vaqti o'tgan — avval u yopiladi (bot bilan bir xil qoida)
    if (wd.open && (await closeOverdueWorkday(tx, { tenantId, employeeId: e.id, workday: wd, now: at, tz, checkIn: hikButton(ev.button) === 'checkIn' }))) wd = await currentWorkday(tx, e.id, at, tz);
    const ac = wd.open ? null : await autoClosedWorkday(tx, e.id, at, tz);
    const evs = effectiveEvents(wd.events);
    const last = evs.at(-1) ?? null;
    // Ish yuzasidan chiqish/qaytish davomat hodisasi emas — oxirgi kirishdan keyingi shunday o'tish qurilma jurnalidan olinadi
    const lastIn = wd.open ? evs.findLast((x) => x.kind === 'check_in') ?? null : null;
    const evTime = sql`least(${deviceEvents.eventAt}, ${deviceEvents.receivedAt})`; // terminalEventTime bilan bir xil qoida
    const [biz] = lastIn
      ? await tx.select({ note: deviceEvents.note, eventAt: deviceEvents.eventAt, receivedAt: deviceEvents.receivedAt }).from(deviceEvents)
        .where(and(eq(deviceEvents.employeeId, e.id), eq(deviceEvents.status, 'business'), sql`${evTime} >= ${lastIn.at.toISOString()}::timestamptz`)).orderBy(desc(evTime)).limit(1)
      : [];
    const bizAt = biz ? terminalEventTime(biz.eventAt, biz.receivedAt).at : null;
    const onBusiness = biz?.note === 'business_out';
    const button = hikButton(ev.button);
    const lastEventAt = bizAt && (!last || bizAt.getTime() > last.at.getTime()) ? bizAt : last?.at ?? null;
    const action = terminalAction({ direction: d.direction as DeviceDirection, button, open: wd.open, autoClosed: !!ac, autoClosedAgoMs: ac ? ac.late.extraMinutes * 60_000 : undefined, onBusiness, at, lastEventAt });
    if (action === 'debounced') return done('debounced', 'takror o‘tish', { employeeId: e.id });
    const isFresh = now.getTime() - at.getTime() <= FRESH_MS;
    const tell = (text: string) => (isFresh ? queueNotifyEmployee(tx, tenantId, e.id, text) : Promise.resolve());
    if (action === 'state') {
      const note = !wd.open ? 'xodim ishda emas' : onBusiness ? 'xodim allaqachon ish yuzasidan chiqqan' : 'xodim allaqachon ishda';
      // Noto'g'ri tugma — xodim nima bo'lganini bilsin (aks holda «terminal ishlamadi» deb o'ylaydi)
      await tell(!wd.open
        ? `⚠️ Terminal: ${formatTime(at, tz)} dagi o'tish qabul qilinmadi — siz hali «Keldim» qilmagansiz. Kelganingizda «Keldim» tugmasini bosing.`
        : onBusiness
          ? `⚠️ Terminal: siz allaqachon ish yuzasidan chiqqansiz. Qaytganda «Ishga qaytdim» tugmasini bosing.`
          : `⚠️ Terminal: siz allaqachon ishdasiz — ${formatTime(at, tz)} dagi o'tish qayta yozilmadi. Ketayotganda «Ketdim» tugmasini bosing.`);
      return done('state', note, { employeeId: e.id });
    }
    if (action === 'business_out' || action === 'business_in') {
      // Kun yopilmaydi: vaqt ishlangan hisoblanadi. Faqat qayd (davomat sahifasida ko'rinadi) va rahbarlarga xabar
      if (isFresh) {
        const away = bizAt ? Math.max(1, Math.round((at.getTime() - bizAt.getTime()) / 60_000)) : 0;
        const long = away >= 60 ? `${Math.floor(away / 60)} soat ${away % 60} daqiqa` : `${away} daqiqa`;
        const msg = action === 'business_out'
          ? `🚗 <b>${esc(e.fullName)}</b> ish yuzasidan chiqdi: ${formatTime(at, tz)} (terminal).`
          : `↩️ <b>${esc(e.fullName)}</b> ish yuzasidan qaytdi: ${formatTime(bizAt!, tz)} da chiqqan, ${formatTime(at, tz)} da qaytdi (${long}).`;
        await queueNotifyMembers(tx, tenantId, msg, e.departmentId, 'away', '/tg');
        await tell(action === 'business_out'
          ? `🚗 Ish yuzasidan chiqish qayd etildi · <b>${formatTime(at, tz)}</b>\nIsh kuningiz davom etyapti. Qaytganda terminalda «Ishga qaytdim» tugmasini bosing.`
          : `↩️ Qaytdingiz · <b>${formatTime(at, tz)}</b> (tashqarida ${long}).`);
      }
      return done('business', action, { employeeId: e.id, workDate: wd.date });
    }

    const workDate = action === 'late_out' ? ac!.date : wd.date;
    const base = {
      tenantId, employeeId: e.id, workDate, branchId: d.branchId ?? e.branchId, source: 'terminal' as const, mediaId: ev.mediaId,
      checkStatus: 'ok' as const, reasons: clockAhead ? ['device_clock'] : [],
    };
    const meta = { deviceId: d.id, deviceEventId: ev.id, ...(button ? { button } : {}) };
    let attendanceEventId: string;
    if (action === 'late_out') {
      // Kun smena oxirida avto-yopilgan, xodim keyinroq chiqdi — haqiqiy chiqish vaqti (botdagi «qo'shimcha ishladim» bilan bir xil yozuv)
      await tx.insert(attendanceEvents).values({ ...base, kind: 'correction', serverAt: at, meta: { ...meta, action: 'void', target: ac!.late.autoCloseId, reason: 'terminal' } });
      const [r] = await tx.insert(attendanceEvents).values({ ...base, kind: 'correction', serverAt: at, meta: { ...meta, action: 'add_out', at: at.toISOString(), reason: 'terminal' } }).returning({ id: attendanceEvents.id });
      attendanceEventId = r!.id;
    } else {
      const [r] = await tx.insert(attendanceEvents).values({ ...base, kind: action, serverAt: at, meta }).returning({ id: attendanceEvents.id });
      attendanceEventId = r!.id;
    }
    const day = await rebuildDay(tx, { tenantId, employeeId: e.id, workDate, tz, now });
    // Xodimga tasdiq (botdagi «Keldim»/«Ketdim» javobi bilan bir xil ma'no)
    if (action === 'check_in') {
      await tell(`✅ Keldingiz · <b>${formatTime(at, tz)}</b> (terminal)${day.lateMinutes > 0 && isFirstCheckIn(wd.events) ? `\n⚠️ Kechikdingiz: ${day.lateMinutes} daqiqa` : ''}\n\nYaxshi ish kuni!`);
    } else {
      await tell(`🏁 Ketish qayd etildi · <b>${formatTime(at, tz)}</b> (terminal)\nBugun ishladingiz: <b>${formatMinutes(day.workedMinutes)}</b>. Rahmat!`);
    }

    // Rahbarlarga xabar — faqat yangi hodisa uchun (uzilishdan keyin kelgan eski o'tishlar xabar yog'dirmasin)
    if (action === 'check_in' && isFresh) {
      if (day.lateMinutes > 0 && isFirstCheckIn(wd.events)) {
        await queueNotifyMembers(tx, tenantId, `⏰ <b>${esc(e.fullName)}</b> kechikdi: ${day.lateMinutes} daqiqa (keldi ${formatTime(at, tz)}, terminal).`, e.departmentId, 'late', '/tg');
      }
      // Ish vaqtida chiqib, qaytdi: oxirgi chiqish smena ichida bo'lgan va hozir ham smena tugamagan
      const out = last && (last.kind === 'check_out' || last.kind === 'auto_close') ? last.at : null;
      const shift = wd.shift;
      if (out && shift && out.getTime() >= shift.start.getTime() && at.getTime() < shift.end.getTime()) {
        const away = Math.max(1, Math.round((at.getTime() - out.getTime()) / 60_000));
        const long = away >= 60 ? `${Math.floor(away / 60)} soat ${away % 60} daqiqa` : `${away} daqiqa`;
        await queueNotifyMembers(tx, tenantId, `🚪 <b>${esc(e.fullName)}</b> ish vaqtida chiqib ketdi: ${formatTime(out, tz)} da chiqdi, ${formatTime(at, tz)} da qaytdi (${long}).`, e.departmentId, 'away', '/tg');
      }
    }
    return done('matched', action, { employeeId: e.id, attendanceEventId, workDate });
  });
}

// ---------- Panel ----------

export async function listDevices(tenantId: string) {
  return withTenant(tenantId, async (tx) => {
    const rows = await tx.select().from(devices).orderBy(devices.createdAt);
    const pending = await tx.select({ ev: deviceEvents, device: devices.name }).from(deviceEvents).innerJoin(devices, eq(devices.id, deviceEvents.deviceId))
      .where(and(sql`${deviceEvents.status} in ('unmatched', 'unknown_face')`, sql`${deviceEvents.receivedAt} > now() - interval '7 days'`))
      .orderBy(desc(deviceEvents.receivedAt)).limit(30);
    const codes = await tx.select({ id: employees.id, fullName: employees.fullName, deviceCode: employees.deviceCode }).from(employees)
      .where(eq(employees.status, 'active')).orderBy(employees.fullName);
    return { devices: rows, pending, codes };
  });
}

/** Raqamsiz faol xodimlarga terminal raqami beradi (eng katta raqamdan keyin, 1001 dan). Berilganlar soni. */
export async function assignDeviceCodes(tenantId: string): Promise<number> {
  return withTenant(tenantId, async (tx) => {
    const all = await tx.select({ id: employees.id, code: employees.deviceCode, status: employees.status }).from(employees).orderBy(employees.createdAt).for('update');
    let next = Math.max(1000, ...all.map((x) => (x.code && /^\d{1,9}$/.test(x.code) ? Number(x.code) : 0))) + 1;
    let n = 0;
    for (const x of all) {
      if (x.code || x.status !== 'active') continue;
      await tx.update(employees).set({ deviceCode: String(next++) }).where(eq(employees.id, x.id));
      n++;
    }
    return n;
  });
}
