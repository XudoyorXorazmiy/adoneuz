import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoCloseDue, lastCheckOut, checkInReminderDue, computeDay, isFirstCheckIn, retimePlan, describeSchedule, isAltWeek, isWorkday, lateCheckout, timesFor, localDate, monthDays, nextAction, normalizeTime, openWorkday, shiftFor, workdayFor, zonedTime, type DayEvent, type ScheduleRule } from '../src/index';

const TZ = 'Asia/Tashkent';
const base: ScheduleRule = { kind: 'weekly', weekdays: [1, 2, 3, 4, 5, 6], cycleOn: 0, cycleOff: 0, cycleStart: null, startTime: '09:00', endTime: '21:00', dayTimes: [], alt: null, breakMinutes: 60, graceMinutes: 10 };
const at = (d: string, t: string) => zonedTime(d, t, TZ);
let n = 0;
const ev = (kind: DayEvent['kind'], d: Date, extra: Partial<DayEvent> = {}): DayEvent => ({ id: `e${++n}`, kind, at: d, checkStatus: 'ok', ...extra });

test('vaqt mintaqasi', () => {
  assert.equal(at('2026-10-20', '09:00').toISOString(), '2026-10-20T04:00:00.000Z');
  assert.equal(localDate(new Date('2026-10-19T20:30:00Z'), TZ), '2026-10-20');
  assert.equal(monthDays('2026-02').length, 28);
});

test('jadval: haftalik, 2/2, tungi smena', () => {
  assert.equal(isWorkday(base, '2026-10-20'), true); // seshanba
  assert.equal(isWorkday(base, '2026-10-25'), false); // yakshanba
  const cyc: ScheduleRule = { ...base, kind: 'cycle', cycleOn: 2, cycleOff: 2, cycleStart: '2026-10-01' };
  assert.deepEqual(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05'].map((d) => isWorkday(cyc, d)), [true, true, false, false, true]);
  const night: ScheduleRule = { ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '20:00', endTime: '08:00' };
  const s = shiftFor(night, '2026-10-20', TZ)!;
  assert.equal(s.end.toISOString(), at('2026-10-21', '08:00').toISOString());
  // 21-oktabr 07:50 dagi chiqish — 20-oktabr ish kuniga
  assert.equal(workdayFor(night, at('2026-10-21', '07:50'), TZ).date, '2026-10-20');
  // 21-oktabr 19:45 dagi kirish — 21-oktabr smenasi
  assert.equal(workdayFor(night, at('2026-10-21', '19:45'), TZ).date, '2026-10-21');
  assert.equal(describeSchedule(base), '6/1 · 09:00–21:00');
  assert.equal(describeSchedule(cyc), '2/2 · 09:00–21:00');
});

test('kunlik hisob: kechikish, ishlagan vaqt, erta ketish', () => {
  const d = '2026-10-20';
  const shift = shiftFor(base, d, TZ)!;
  const events = [ev('check_in', at(d, '09:07')), ev('check_out', at(d, '21:00'))];
  const r = computeDay({ events, shift, now: at(d, '22:00') });
  assert.equal(r.lateMinutes, 0, 'chegara ichida (10 daq)');
  assert.equal(r.status, 'present');
  assert.equal(r.workedMinutes, 11 * 60 + 53 - 60);

  const late = computeDay({ events: [ev('check_in', at(d, '09:24')), ev('check_out', at(d, '18:00'))], shift, now: at(d, '22:00') });
  assert.equal(late.lateMinutes, 24);
  assert.equal(late.status, 'late');
  assert.equal(late.earlyLeaveMinutes, 180);

  const absent = computeDay({ events: [], shift, now: at(d, '12:00') });
  assert.equal(absent.status, 'absent');
  assert.equal(computeDay({ events: [], shift, now: at(d, '08:00') }).status, 'off', 'smena boshlanmagan');
  assert.equal(computeDay({ events: [], shift: null, now: at(d, '12:00') }).status, 'off');
  assert.equal(computeDay({ events: [], shift, now: at(d, '12:00'), onLeave: true }).status, 'leave');
});

test('tanaffus, ochiq kun, avto-yopish', () => {
  const d = '2026-10-20';
  const shift = shiftFor(base, d, TZ)!;
  const r = computeDay({ events: [ev('check_in', at(d, '09:00')), ev('break_start', at(d, '13:00')), ev('break_end', at(d, '13:30')), ev('check_out', at(d, '18:00'))], shift, now: at(d, '22:00') });
  assert.equal(r.workedMinutes, 8 * 60 + 30);
  const open = computeDay({ events: [ev('check_in', at(d, '09:00'))], shift, now: at(d, '11:00') });
  assert.equal(open.open, true);
  assert.equal(open.workedMinutes, 120);
  const auto = computeDay({ events: [ev('check_in', at(d, '09:00')), ev('auto_close', at(d, '21:00'))], shift, now: at(d, '23:30') });
  assert.equal(auto.earlyLeaveMinutes, 0);
  assert.equal(auto.open, false);
});

test('tuzatish va rad etilgan hodisa', () => {
  const d = '2026-10-20';
  const shift = shiftFor(base, d, TZ)!;
  const bad = ev('check_in', at(d, '09:40'));
  const events = [
    ev('check_in', at(d, '08:50'), { checkStatus: 'rejected' }),
    bad,
    ev('correction', at(d, '12:00'), { meta: { action: 'void', target: bad.id } }),
    ev('correction', at(d, '12:01'), { meta: { action: 'add_in', at: at(d, '09:05').toISOString() } }),
    ev('check_out', at(d, '21:00')),
  ];
  const r = computeDay({ events, shift, now: at(d, '22:00') });
  assert.equal(r.firstIn?.toISOString(), at(d, '09:05').toISOString());
  assert.equal(r.status, 'present');
  assert.equal(nextAction(events), 'check_in');
  assert.equal(nextAction(events.slice(0, 2)), 'check_out');
});

test('shubhali belgisi', () => {
  const d = '2026-10-20';
  const r = computeDay({ events: [ev('check_in', at(d, '09:00'), { checkStatus: 'suspicious' })], shift: shiftFor(base, d, TZ), now: at(d, '10:00') });
  assert.equal(r.suspicious, true);
  const sus = ev('check_in', at(d, '09:00'), { checkStatus: 'suspicious' });
  const ok = computeDay({ events: [sus, ev('correction', at(d, '10:00'), { meta: { action: 'approve', target: sus.id } })], shift: shiftFor(base, d, TZ), now: at(d, '10:00') });
  assert.equal(ok.suspicious, false, 'tasdiqlangach shubha yo‘q');
});

test('vaqtni qayta belgilash (retimePlan) va tuzatishni bekor qilish', () => {
  const d = '2026-10-20';
  const shift = shiftFor(base, d, TZ)!;
  const inn = ev('check_in', at(d, '09:30'));
  const auto = ev('auto_close', at(d, '23:59'));
  let events: DayEvent[] = [inn, auto];
  const plan = retimePlan(events, { in: at(d, '09:00'), out: at(d, '18:00') });
  assert.deepEqual(plan.map((p) => p.action), ['void', 'add_in', 'void', 'add_out']);
  let k = 0;
  const apply = (list: typeof plan) => list.map((m) => ev('correction', at(d, '22:00'), { id: `c${++k}`, meta: m }));
  events = [...events, ...apply(plan)];
  let r = computeDay({ events, shift, now: at(d, '23:00') });
  assert.equal(r.firstIn?.toISOString(), at(d, '09:00').toISOString());
  assert.equal(r.lastOut?.toISOString(), at(d, '18:00').toISOString());
  assert.equal(r.lateMinutes, 0);
  // Yana o'zgartirish: endi bekor qilinadigani — avvalgi tuzatish (add_out)
  const again = retimePlan(events, { out: at(d, '19:00') });
  assert.equal(again[0]?.action, 'void');
  assert.equal((again[0] as { target?: string }).target, 'c4');
  events = [...events, ...apply(again)];
  r = computeDay({ events, shift, now: at(d, '23:00') });
  assert.equal(r.lastOut?.toISOString(), at(d, '19:00').toISOString());
  assert.deepEqual(retimePlan(events, { in: at(d, '09:00') }), [], "o'zgarmasa — bo'sh");
});

test('ruxsatda: kelmagan kun «Ruxsatda», kelgan bo‘lsa — Ishda', () => {
  const d = '2026-10-20';
  const shift = shiftFor(base, d, TZ)!;
  assert.equal(computeDay({ events: [], shift, now: at(d, '15:00'), onLeave: true }).status, 'leave');
  assert.equal(computeDay({ events: [], shift, now: at(d, '15:00') }).status, 'absent');
  assert.equal(computeDay({ events: [ev('check_in', at(d, '09:00'))], shift, now: at(d, '15:00'), onLeave: true }).status, 'present');
});


test('yarim tundan keyin «Ketdim» — kechagi kun (2026-10-31)', () => {
  const d = '2026-10-20';
  const evs = [ev('check_in', at(d, '09:00'))];
  // 00:40 da ochiq kun kecha — joriy kun (21.10) bo'sh
  const now = at('2026-10-21', '00:40');
  assert.equal(openWorkday(now, [{ date: '2026-10-21', events: [] }, { date: d, events: evs }]), d);
  // Ketdim shu kunga yozilsa — bitta kun, 15:40 (jadvalsiz)
  const r = computeDay({ events: [...evs, ev('check_out', now)], shift: null, now });
  assert.equal(r.workedMinutes, 15 * 60 + 40);
  assert.equal(r.status, 'present');
  assert.equal(r.open, false);
  // Jadval bilan: 09:00–21:00, tanaffus 60 — qo'shimcha soat hisoblanadi, erta ketish yo'q
  const shift = shiftFor(base, d, TZ)!;
  const rs = computeDay({ events: [...evs, ev('check_out', now)], shift, now });
  assert.equal(rs.workedMinutes, 15 * 60 + 40 - 60);
  assert.equal(rs.earlyLeaveMinutes, 0);
  assert.equal(rs.overtimeMinutes, 15 * 60 + 40 - 60 - (12 * 60 - 60));
  // Yopilgan kun — ochiq emas
  assert.equal(openWorkday(now, [{ date: d, events: [...evs, ev('check_out', at(d, '20:00'))] }]), null);
  // Avto-yopilgan kun — ochiq emas
  assert.equal(openWorkday(now, [{ date: d, events: [...evs, ev('auto_close', at(d, '23:00'))] }]), null);
  // 24 soatdan eski kirish — e'tiborsiz
  assert.equal(openWorkday(at('2026-10-21', '09:30'), [{ date: d, events: evs }]), null);
});

test('vaqt normallashtirish (forma)', () => {
  assert.equal(normalizeTime('18:30'), '18:30');
  assert.equal(normalizeTime('18.30'), '18:30');
  assert.equal(normalizeTime('1830'), '18:30');
  assert.equal(normalizeTime('9:05'), '09:05');
  assert.equal(normalizeTime('24:00'), null);
  assert.equal(normalizeTime('abc'), null);
});

test('kunlar bo\'yicha vaqt va haftalik almashinuv', () => {
  // Umidjon: Du/Ch/Ju 08–20, qolgan kunlar 11–23
  const r: ScheduleRule = { ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '11:00', endTime: '23:00', dayTimes: [{ weekdays: [1, 3, 5], startTime: '08:00', endTime: '20:00' }] };
  assert.deepEqual(timesFor(r, '2026-10-26'), { startTime: '08:00', endTime: '20:00' }); // dushanba
  assert.deepEqual(timesFor(r, '2026-10-27'), { startTime: '11:00', endTime: '23:00' }); // seshanba
  assert.equal(shiftFor(r, '2026-10-26', TZ)!.start.toISOString(), '2026-10-26T03:00:00.000Z');
  // Almashinuv: anchor haftasi (26.10) 11–23, keyingi hafta (2.11) 08–20, undan keyin yana 11–23
  const a: ScheduleRule = { ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '11:00', endTime: '23:00', alt: { startTime: '08:00', endTime: '20:00', anchor: '2026-10-26' } };
  assert.equal(isAltWeek(a, '2026-10-28'), false);
  assert.equal(isAltWeek(a, '2026-11-01'), false); // yakshanba hali anchor haftasi
  assert.equal(isAltWeek(a, '2026-11-02'), true);
  assert.equal(isAltWeek(a, '2026-11-09'), false);
  assert.equal(isAltWeek(a, '2026-10-19'), true); // orqaga ham to'g'ri
  assert.deepEqual(timesFor(a, '2026-11-03'), { startTime: '08:00', endTime: '20:00' });
  assert.equal(describeSchedule(a), '7/0 · 11:00–23:00 ⇄ 08:00–20:00');
  assert.equal(describeSchedule(r), '7/0 · 11:00–23:00 (Du,Ch,Ju 08:00–20:00)');
});

test('kechikkan Ketdim: smena tugagandan keyin va avto-yopilgandan keyin', () => {
  const shift = shiftFor({ ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '08:00', endTime: '20:00' }, '2026-11-05', TZ)!;
  const inEv = ev('check_in', at('2026-11-05', '08:02'));
  assert.equal(lateCheckout([inEv], shift, at('2026-11-05', '19:50')).kind, 'none'); // hali smena ichida
  assert.deepEqual(lateCheckout([inEv], shift, at('2026-11-05', '20:40')), { kind: 'open_after_end', extraMinutes: 40 });
  const auto = ev('auto_close', at('2026-11-05', '20:00'));
  const lc = lateCheckout([inEv, auto], shift, at('2026-11-05', '21:15'));
  assert.deepEqual(lc, { kind: 'auto_closed', autoCloseId: auto.id, extraMinutes: 75 });
  assert.equal(lateCheckout([inEv, auto], shift, at('2026-11-06', '09:00')).kind, 'none'); // 12 soatdan keyin so'ralmaydi
  assert.equal(lateCheckout([inEv, ev('check_out', at('2026-11-05', '20:30'))], shift, at('2026-11-05', '21:00')).kind, 'none'); // o'zi chiqqan
  // «ha»: avto-yopish bekor + add_out — ishlagan vaqt va qo'shimcha hisoblanadi
  const fixed = [inEv, auto, ev('correction', at('2026-11-05', '21:15'), { meta: { action: 'void', target: auto.id } }), ev('correction', at('2026-11-05', '21:15'), { meta: { action: 'add_out', at: at('2026-11-05', '21:15').toISOString() } })];
  const r = computeDay({ events: fixed, shift, now: at('2026-11-05', '22:00') });
  assert.equal(r.open, false);
  assert.equal(r.lastOut!.toISOString(), at('2026-11-05', '21:15').toISOString());
  assert.equal(r.overtimeMinutes, 73 + 60 - 60); // 08:02–21:15 = 793 daq − 60 tanaffus = 733; reja 12 soat − 60 = 660 → 73
});

test('«Keldim» eslatmasi: smena boshida, takror 15 daqiqadan keyin, kelganga yuborilmaydi', () => {
  const shift = shiftFor({ ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '08:00', endTime: '20:00' }, '2026-11-18', TZ)!;
  const st = { on: true, afterMin: 0, repeat: true };
  const due = (time: string, events: DayEvent[] = [], extra: Partial<Parameters<typeof checkInReminderDue>[0]> = {}) => checkInReminderDue({ events, shift, now: at('2026-11-18', time), settings: st, ...extra });
  assert.equal(due('07:50'), null); // smena hali boshlanmagan
  assert.equal(due('08:00'), 1);
  assert.equal(due('08:10'), 1); // tick kechiksa ham birinchisi (dedupe navbatda)
  assert.equal(due('08:20'), 2);
  assert.equal(due('08:40'), 2);
  assert.equal(due('08:50'), null); // oyna yopildi
  assert.equal(due('08:00', [ev('check_in', at('2026-11-18', '07:55'))]), null); // kelgan
  assert.equal(due('08:00', [ev('check_in', at('2026-11-18', '07:55'), { checkStatus: 'rejected' })]), 1); // rad etilgan urinish — hali kelmagan
  assert.equal(due('08:00', [], { onLeave: true }), null);
  assert.equal(due('08:00', [], { shift: null }), null); // dam olish kuni / erkin grafik
  assert.equal(due('08:00', [], { settings: { ...st, on: false } }), null);
  assert.equal(due('08:20', [], { settings: { ...st, repeat: false } }), 1); // takrorsiz — faqat birinchisi (oyna ichida)
  assert.equal(due('08:00', [], { settings: { ...st, afterMin: 10 } }), null);
  assert.equal(due('08:10', [], { settings: { ...st, afterMin: 10 } }), 1);
});

test('kechikish xabari: faqat kunning birinchi kirishida', () => {
  const d = '2026-11-19';
  // Bo'sh kun — birinchi kirish
  assert.equal(isFirstCheckIn([]), true);
  // Rad etilgan urinishlar (hududdan tashqari) kirish hisoblanmaydi
  assert.equal(isFirstCheckIn([ev('check_in', at(d, '08:05'), { checkStatus: 'rejected' })]), true);
  // Ertalab keldi, tushda ketdi — kechqurungi qaytish birinchi kirish EMAS (Dilshod: 08:11 → 12:13 → 18:09)
  const morning = [ev('check_in', at(d, '08:11')), ev('check_out', at(d, '12:13'))];
  assert.equal(isFirstCheckIn(morning), false);
  assert.equal(isFirstCheckIn([...morning, ev('check_in', at(d, '18:08'), { checkStatus: 'rejected' })]), false);
  // Shubhali kirish ham kirish
  assert.equal(isFirstCheckIn([ev('check_in', at(d, '08:11'), { checkStatus: 'suspicious' })]), false);
  // Rahbar bekor qilgan kirishdan keyingi kirish — yana birinchi
  const first = ev('check_in', at(d, '08:11'));
  assert.equal(isFirstCheckIn([first, ev('correction', at(d, '09:00'), { meta: { action: 'void', target: first.id, reason: 'xato' } })]), true);
  // Rahbar qo'lda qo'shgan kirish (add_in) ham kirish
  assert.equal(isFirstCheckIn([ev('correction', at(d, '09:00'), { meta: { action: 'add_in', at: at(d, '08:00').toISOString(), reason: 'unutgan' } })]), false);
});

test('avto-yopish vaqti: tick va «Keldim» oldidan bitta qoida', () => {
  const d = '2026-11-21';
  const shift = shiftFor({ ...base, startTime: '08:00', endTime: '20:00' }, d, TZ)!;
  const st = { autoCloseHours: 0, freeAutoCloseHours: 16 };
  const open = [ev('check_in', at(d, '09:40'))];
  // Smena tugamagan — yopilmaydi
  assert.equal(autoCloseDue({ events: open, shift, now: at(d, '19:59'), settings: st }), null);
  // Smena tugadi (autoCloseHours 0) — smena oxiri vaqti bilan yopiladi
  assert.equal(autoCloseDue({ events: open, shift, now: at(d, '20:00'), settings: st })!.at.toISOString(), shift.end.toISOString());
  // Ertasi kuni ertalab ham (tick ishlamagan: Atamurod K. 21.11 → 22.11 08:46) — baribir smena oxiri bilan
  assert.equal(autoCloseDue({ events: open, shift, now: at('2026-11-22', '08:46'), settings: st })!.at.toISOString(), shift.end.toISOString());
  // autoCloseHours 3 — 23:00 gacha kutadi
  assert.equal(autoCloseDue({ events: open, shift, now: at(d, '22:59'), settings: { ...st, autoCloseHours: 3 } }), null);
  assert.ok(autoCloseDue({ events: open, shift, now: at(d, '23:00'), settings: { ...st, autoCloseHours: 3 } }));
  // Allaqachon yopilgan yoki umuman kirilmagan kun — null
  assert.equal(autoCloseDue({ events: [...open, ev('check_out', at(d, '18:00'))], shift, now: at(d, '21:00'), settings: st }), null);
  assert.equal(autoCloseDue({ events: [], shift, now: at(d, '21:00'), settings: st }), null);
  // Smenasiz kun: oxirgi kirish + 16 soat, yopilish vaqti ham shu
  assert.equal(autoCloseDue({ events: open, shift: null, now: at('2026-11-22', '01:39'), settings: st }), null);
  assert.equal(autoCloseDue({ events: open, shift: null, now: at('2026-11-22', '01:40'), settings: st })!.at.toISOString(), at('2026-11-22', '01:40').toISOString());
  // Rad etilgan kirish kunni ochmaydi
  assert.equal(autoCloseDue({ events: [ev('check_in', at(d, '09:40'), { checkStatus: 'rejected' })], shift, now: at(d, '21:00'), settings: st }), null);
});

test('chiqib-qaytgan vaqt tanaffus hisobiga o‘tadi (ikki marta ayirilmaydi)', () => {
  const rule: ScheduleRule = { ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '09:00', endTime: '18:00', breakMinutes: 60, graceMinutes: 0 };
  const shift = shiftFor(rule, '2026-12-07', 'Asia/Tashkent')!;
  const at = (hm: string) => new Date(`2026-12-07T${hm}:00+05:00`);
  const ev = (id: string, kind: DayEvent['kind'], hm: string): DayEvent => ({ id, kind, at: at(hm), checkStatus: 'ok' });
  const now = at('23:00');
  // Chiqishsiz: 9 soat − 60 daqiqa tanaffus = 8:00
  assert.equal(computeDay({ events: [ev('1', 'check_in', '09:00'), ev('2', 'check_out', '18:00')], shift, now }).workedMinutes, 480);
  // Tushlikka 60 daqiqa chiqdi: 4 + 4 soat = 8:00, tanaffus qayta ayirilmaydi
  assert.equal(computeDay({ events: [ev('1', 'check_in', '09:00'), ev('2', 'check_out', '13:00'), ev('3', 'check_in', '14:00'), ev('4', 'check_out', '18:00')], shift, now }).workedMinutes, 480);
  // 20 daqiqaga chiqdi: 8:40 ishladi, tanaffusning qolgan 40 daqiqasi ayiriladi = 8:00
  assert.equal(computeDay({ events: [ev('1', 'check_in', '09:00'), ev('2', 'check_out', '13:00'), ev('3', 'check_in', '13:20'), ev('4', 'check_out', '18:00')], shift, now }).workedMinutes, 480);
  // 2 soatga chiqdi: 7:00, tanaffus ayirilmaydi
  assert.equal(computeDay({ events: [ev('1', 'check_in', '09:00'), ev('2', 'check_out', '12:00'), ev('3', 'check_in', '14:00'), ev('4', 'check_out', '18:00')], shift, now }).workedMinutes, 420);
});

test('avto-yopish: smenadan keyin kirgan xodim smena oxirida yopilmaydi (takroriy yopish xatosi)', () => {
  const d = '2026-12-06';
  const shift = shiftFor({ ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '08:00', endTime: '20:00' }, d, TZ)!;
  const st = { autoCloseHours: 0, freeAutoCloseHours: 16 };
  // Jonli holat (06.12): terminalda 20:47 da kirdi, smena 20:00 da tugagan. Oldin: yopish 20:00 ga yozilib, kun ochiq qolardi.
  const late = [ev('check_in', at(d, '20:47'))];
  // 22.12 dan: 4 soat ochiq turadi, yopish kirishdan 1 daqiqa keyin yoziladi (chiqishsiz qo'shimcha vaqt yo'q)
  assert.equal(autoCloseDue({ events: late, shift, now: at(d, '20:50'), settings: st }), null);
  assert.equal(autoCloseDue({ events: late, shift, now: at('2026-12-07', '00:46'), settings: st }), null);
  const due = autoCloseDue({ events: late, shift, now: at('2026-12-07', '00:47'), settings: st })!;
  assert.equal(due.at.toISOString(), at(d, '20:48').toISOString());
  // Yopish yozuvi kirishdan keyin tushadi — kun haqiqatda yopiladi va qayta yopilmaydi
  const closed = [...late, ev('auto_close', due.at)];
  assert.equal(computeDay({ events: closed, shift, now: at('2026-12-07', '13:00') }).open, false);
  assert.equal(autoCloseDue({ events: closed, shift, now: at('2026-12-07', '13:00'), settings: st }), null);
  // Kunduzgi kirish-chiqishdan keyin kechqurun qaytgan: faqat oxirgi (ochiq) kirish hisobga olinadi
  const back = [ev('check_in', at(d, '08:05')), ev('check_out', at(d, '19:00')), ev('check_in', at(d, '21:10'))];
  assert.equal(autoCloseDue({ events: back, shift, now: at(d, '23:00'), settings: st }), null);
  // autoCloseHours 3: smena tugagach, lekin yopilish vaqtidan (23:00) oldin kirgan — 23:00 da yopiladi, vaqt kirishdan keyin
  const mid = [ev('check_in', at(d, '21:00'))];
  const st3 = { ...st, autoCloseHours: 3 };
  assert.equal(autoCloseDue({ events: mid, shift, now: at(d, '22:59'), settings: st3 }), null);
  assert.equal(autoCloseDue({ events: mid, shift, now: at(d, '23:00'), settings: st3 })!.at.toISOString(), at(d, '23:00').toISOString());
  // Bekor qilingan kirish ochiq kirish emas
  const first = ev('check_in', at(d, '20:47'));
  assert.equal(autoCloseDue({ events: [first, ev('correction', at(d, '20:51'), { meta: { action: 'void', target: first.id, reason: 'sinov' } })], shift, now: at('2026-12-07', '13:00'), settings: st }), null);
});

test('kechki kirish ertangi kunga o‘tmaydi (Feruzbek 15–16.12: 35 soat)', () => {
  const d = '2026-12-15';
  const shift = shiftFor({ ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '08:00', endTime: '20:00', breakMinutes: 0 }, d, TZ)!;
  const st = { autoCloseHours: 0, freeAutoCloseHours: 16 };
  const evs = [ev('check_in', at(d, '08:48')), ev('auto_close', at(d, '20:00')), ev('check_in', at(d, '20:51'))];
  // Ertasi ertalab 09:05 da kun allaqachon yopilishi kerak (oldin 12:51 gacha ochiq turib, «Keldim» rad etilardi)
  const due = autoCloseDue({ events: evs, shift, now: at('2026-12-16', '09:05'), settings: st })!;
  assert.ok(due);
  const day = computeDay({ events: [...evs, ev('auto_close', due.at)], shift, now: at('2026-12-16', '09:05') });
  assert.equal(day.open, false);
  assert.equal(day.workedMinutes, 12 * 60 - 48 + 1); // 08:48–20:00 + 1 daqiqa; kechasi qo'shilmaydi
});

test('bo‘linma smena: chiqmagan xodimdan oradagi vaqt ayirilmaydi (Dilshod K. 19.12)', () => {
  const d = '2026-12-19';
  const shift = shiftFor({ ...base, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: '08:00', endTime: '23:00', breakMinutes: 390 }, d, TZ)!;
  const now = at('2026-12-20', '01:00');
  // 10:37–22:48 uzluksiz: 12:11 (oldin 390 daqiqa ayirilib 5:41)
  assert.equal(computeDay({ events: [ev('check_in', at(d, '10:37')), ev('check_out', at(d, '22:48'))], shift, now }).workedMinutes, 731);
  // Odatiy kun: tushdan keyin chiqib, kechqurun qaytgan — o'zgarmaydi
  assert.equal(computeDay({ events: [ev('check_in', at(d, '09:11')), ev('check_out', at(d, '12:13')), ev('check_in', at(d, '19:01')), ev('check_out', at(d, '23:00'))], shift, now }).workedMinutes, 182 + 239);
  // Oddiy smenada 60 daqiqalik tanaffus avvalgidek ayiriladi
  const normal = shiftFor({ ...base, startTime: '09:00', endTime: '18:00', breakMinutes: 60 }, '2026-12-18', TZ)!;
  assert.equal(computeDay({ events: [ev('check_in', at('2026-12-18', '09:00')), ev('check_out', at('2026-12-18', '18:00'))], shift: normal, now }).workedMinutes, 480);
});

test('avto-yopish o\'chiq (Mudom, 2026-12-27): smena oxirida yopilmaydi, ertasi tong yoki yangi «Keldim»da smena oxiri bilan', () => {
  const d = '2026-12-26';
  const shift = shiftFor({ ...base, startTime: '08:00', endTime: '20:00' }, d, TZ)!;
  const off = { autoClose: false, autoCloseHours: 0, freeAutoCloseHours: 16 };
  const open = [ev('check_in', at(d, '08:05'))];
  // Kechqurun smena tugagach ham, yarim tunda ham ochiq turadi
  assert.equal(autoCloseDue({ events: open, shift, now: at(d, '20:00'), settings: off }), null);
  assert.equal(autoCloseDue({ events: open, shift, now: at(d, '23:30'), settings: off }), null);
  assert.equal(autoCloseDue({ events: open, shift, now: at('2026-12-27', '05:59'), settings: off }), null);
  // Ertasi tong (smena oxiri + 10 soat) — smena oxiri vaqti bilan yopiladi
  assert.equal(autoCloseDue({ events: open, shift, now: at('2026-12-27', '06:00'), settings: off })!.at.toISOString(), shift.end.toISOString());
  // Yangi kunda «Keldim» — tong kutilmaydi
  assert.equal(autoCloseDue({ events: open, shift, now: at('2026-12-27', '05:00'), settings: off, newDayCheckIn: true })!.at.toISOString(), shift.end.toISOString());
  // Shu kunning o'zida (smena davomida) newDayCheckIn bo'lsa ham smena tugamaguncha yopilmaydi
  assert.equal(autoCloseDue({ events: open, shift, now: at(d, '12:00'), settings: off, newDayCheckIn: true }), null);
  // «Ketdim» bosgan kun — yopiladigan narsa yo'q
  assert.equal(autoCloseDue({ events: [...open, ev('check_out', at(d, '21:10'))], shift, now: at('2026-12-27', '07:00'), settings: off }), null);
  // Smenadan keyin kirgan (kechki qaytish) — kirishdan 1 daqiqa keyin yopiladi, vaqt kirishdan oldinga tushmaydi
  const late = [ev('check_in', at(d, '21:00'))];
  assert.equal(autoCloseDue({ events: late, shift, now: at('2026-12-27', '06:30'), settings: off }), null);
  assert.equal(autoCloseDue({ events: late, shift, now: at('2026-12-27', '07:01'), settings: off })!.at.toISOString(), at(d, '21:01').toISOString());
  // Yoqiq (standart) — eski xatti-harakat o'zgarmagan
  assert.equal(autoCloseDue({ events: open, shift, now: at(d, '20:00'), settings: { ...off, autoClose: true } })!.at.toISOString(), shift.end.toISOString());
});

test('lastCheckOut: ketib bo\'lgan kun — chiqish vaqti, avto-yopilgan yoki ochiq — null', () => {
  const d = '2026-12-27';
  const inn = ev('check_in', at(d, '11:31'));
  assert.equal(lastCheckOut([inn]), null);
  const ac = ev('auto_close', at(d, '18:00'));
  assert.equal(lastCheckOut([inn, ac]), null);
  // Terminal avto-yopishni bekor qilib haqiqiy chiqishni yozgan (Sardor R. 27.12)
  const fixed = [inn, ac, ev('correction', at(d, '23:14'), { meta: { action: 'void', target: ac.id, reason: 'terminal' } }), ev('correction', at(d, '23:14'), { meta: { action: 'add_out', at: at(d, '23:14').toISOString(), reason: 'terminal' } })];
  assert.equal(lastCheckOut(fixed)!.toISOString(), at(d, '23:14').toISOString());
  assert.equal(lastCheckOut([inn, ev('check_out', at(d, '20:10'))])!.toISOString(), at(d, '20:10').toISOString());
});
