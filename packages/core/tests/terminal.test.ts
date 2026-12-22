import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeviceCode, isHikPass, isHikUnknownFace, parseHikEvent, terminalAction, terminalEventTime } from '../src/index';

// Haqiqiy DS-K1T343MFWX (V4.48.40) yuborgan hodisalar, 2026-12-05 sinovidan
const PASS = { ipAddress: '192.168.1.26', portNo: 8099, protocol: 'HTTP', macAddress: '88:de:39:9c:8c:a0', channelID: 1, dateTime: '2026-12-05T20:03:18+08:00', activePostCount: 1, eventType: 'AccessControllerEvent', eventState: 'active', eventDescription: 'Access Controller Event', shortSerialNumber: 'LA0473632', AccessControllerEvent: { deviceName: 'Access Controller', majorEventType: 5, subEventType: 75, cardReaderNo: 1, doorNo: 1, employeeNoString: '1', serialNo: 56, currentVerifyMode: 'faceOrFpOrCardOrPw', frontSerialNo: 55, mask: 'no', picturesNumber: 1, purePwdVerifyEnable: true, FaceRect: { height: 0.609, width: 0.346, x: 0.329, y: 0.355 } } };
const DOOR = { ...PASS, AccessControllerEvent: { deviceName: 'Access Controller', majorEventType: 5, subEventType: 22, doorNo: 1, serialNo: 2, frontSerialNo: 1, purePwdVerifyEnable: true } };
const HEART = { ipAddress: '192.168.1.26', portNo: 80, protocol: 'HTTP', macAddress: '88:de:39:9c:8c:a0', channelID: 1, dateTime: '2026-12-05T20:32:19+08:00', activePostCount: 1, eventType: 'heartBeat', eventState: 'active', eventDescription: 'heartBeat' };

test('terminal: Hikvision hodisasini o‘qish', () => {
  const p = parseHikEvent(PASS);
  assert.equal(p.type, 'access');
  assert.equal(p.employeeNo, '1');
  assert.equal(p.serialNo, 56);
  assert.equal(p.frontSerialNo, 55);
  assert.equal(p.deviceSerial, 'LA0473632');
  assert.equal(p.at?.toISOString(), '2026-12-05T12:03:18.000Z'); // +08:00 zona to'g'ri hisoblanadi
  assert.equal(isHikPass(p), true);
  assert.equal(isHikPass(parseHikEvent(DOOR)), false);
  const unknown = parseHikEvent({ ...PASS, AccessControllerEvent: { majorEventType: 5, subEventType: 76, serialNo: 181, frontSerialNo: 180 } });
  assert.equal(isHikUnknownFace(unknown), true);
  assert.equal(isHikPass(unknown), false);
  assert.equal(parseHikEvent(HEART).type, 'heartbeat');
  assert.equal(parseHikEvent(HEART).deviceSerial, null);
  for (const bad of [null, 'x', [], {}, { eventType: 'AccessControllerEvent' }, { eventType: 'AccessControllerEvent', AccessControllerEvent: 5 }]) assert.equal(parseHikEvent(bad).type, 'other');
  assert.equal(parseHikEvent({ ...PASS, dateTime: 'yaroqsiz' }).at, null);
});

test('terminal: hodisa vaqti kelajakda bo‘lmaydi', () => {
  const got = new Date('2026-12-05T12:30:00Z');
  // Kechikib kelgan hodisa — o'z vaqti bilan
  assert.equal(terminalEventTime(new Date('2026-12-05T12:00:00Z'), got).at.toISOString(), '2026-12-05T12:00:00.000Z');
  // Qurilma soati 97 soniya oldinda — qabul qilingan vaqt, belgi bilan
  const ahead = terminalEventTime(new Date('2026-12-05T12:31:37Z'), got);
  assert.equal(ahead.at.getTime(), got.getTime());
  assert.equal(ahead.clockAhead, true);
  assert.equal(terminalEventTime(new Date('2026-12-05T12:30:20Z'), got).clockAhead, false);
  assert.equal(terminalEventTime(null, got).at.getTime(), got.getTime());
});

test('terminal: o‘tish — keldi, ketdi yoki hisobga olinmaydi', () => {
  const at = new Date('2026-12-07T08:00:00Z');
  const base = { at, lastEventAt: null, autoClosed: false };
  assert.equal(terminalAction({ ...base, direction: 'auto', open: false }), 'check_in');
  assert.equal(terminalAction({ ...base, direction: 'auto', open: true }), 'check_out');
  // Smena oxirida avto-yopilgan, xodim endi chiqmoqda — haqiqiy vaqt yoziladi
  assert.equal(terminalAction({ ...base, direction: 'auto', open: false, autoClosed: true }), 'late_out');
  assert.equal(terminalAction({ ...base, direction: 'out', open: false, autoClosed: true }), 'late_out');
  assert.equal(terminalAction({ ...base, direction: 'in', open: false, autoClosed: true }), 'check_in');
  assert.equal(terminalAction({ ...base, direction: 'in', open: true }), 'state');
  assert.equal(terminalAction({ ...base, direction: 'out', open: false }), 'state');
  assert.equal(terminalAction({ ...base, direction: 'out', open: true }), 'check_out');
  // 2 daqiqa ichidagi takror o'tish
  assert.equal(terminalAction({ ...base, direction: 'auto', open: true, lastEventAt: new Date(at.getTime() - 30_000) }), 'debounced');
  assert.equal(terminalAction({ ...base, direction: 'auto', open: true, lastEventAt: new Date(at.getTime() - 121_000) }), 'check_out');
});

// Haqiqiy hodisa, 2026-12-06: terminalda «Ish yuzasidan chiqish» tugmasi bosilgan
const BUTTON = { ...PASS, dateTime: '2026-12-06T21:35:43+05:00', AccessControllerEvent: { ...PASS.AccessControllerEvent, serialNo: 363, frontSerialNo: 362, attendanceStatus: 'breakOut', label: 'Ish yuzasidan chiqish' } };

test('terminal: ekrandagi tugma o‘qiladi', () => {
  assert.equal(parseHikEvent(BUTTON).button, 'breakOut');
  assert.equal(isHikPass(parseHikEvent(BUTTON)), true);
  assert.equal(parseHikEvent(PASS).button, null); // tugmasiz o'tish
  for (const [raw, want] of [['checkIn', 'checkIn'], ['checkOut', 'checkOut'], ['breakIn', 'breakIn'], ['overtimeIn', null], ['', null], [5, null]] as const) {
    assert.equal(parseHikEvent({ ...BUTTON, AccessControllerEvent: { ...BUTTON.AccessControllerEvent, attendanceStatus: raw } }).button, want);
  }
  assert.equal(parseHikEvent(HEART).button, null);
});

test('terminal: tugma — keldim/ketdim va ish yuzasidan chiqish', () => {
  const at = new Date('2026-12-07T08:00:00Z');
  const base = { at, lastEventAt: null, autoClosed: false, direction: 'auto' as const };
  // «Keldim» / «Ketdim» yo'nalishni aniq aytadi — avto navbat ishlamaydi
  assert.equal(terminalAction({ ...base, button: 'checkIn', open: false }), 'check_in');
  assert.equal(terminalAction({ ...base, button: 'checkIn', open: true }), 'state');
  assert.equal(terminalAction({ ...base, button: 'checkOut', open: true }), 'check_out');
  assert.equal(terminalAction({ ...base, button: 'checkOut', open: false }), 'state');
  assert.equal(terminalAction({ ...base, button: 'checkOut', open: false, autoClosed: true }), 'late_out');
  // Tugma qurilma yo'nalishidan ustun
  assert.equal(terminalAction({ ...base, direction: 'in', button: 'checkOut', open: true }), 'check_out');
  assert.equal(terminalAction({ ...base, direction: 'out', button: 'checkIn', open: false }), 'check_in');
  // Ish yuzasidan chiqish — faqat ishda bo'lgan odam uchun, kun yopilmaydi
  assert.equal(terminalAction({ ...base, button: 'breakOut', open: true }), 'business_out');
  assert.equal(terminalAction({ ...base, button: 'breakOut', open: false }), 'state');
  assert.equal(terminalAction({ ...base, button: 'breakOut', open: true, onBusiness: true }), 'state'); // ikkinchi marta bosildi
  // Qaytish: «Ishga qaytdim», adashib «Keldim» yoki tugmasiz — baribir qaytish (ketish emas)
  assert.equal(terminalAction({ ...base, button: 'breakIn', open: true, onBusiness: true }), 'business_in');
  assert.equal(terminalAction({ ...base, button: 'checkIn', open: true, onBusiness: true }), 'business_in');
  assert.equal(terminalAction({ ...base, open: true, onBusiness: true }), 'business_in');
  assert.equal(terminalAction({ ...base, direction: 'out', open: true, onBusiness: true }), 'check_out'); // faqat chiqish eshigi
  // Ish yuzasidan chiqqan odam «Ketdim»ni bossa — kun yopiladi
  assert.equal(terminalAction({ ...base, button: 'checkOut', open: true, onBusiness: true }), 'check_out');
  // «Ishga qaytdim»: chiqmagan odam — hisobga olinmaydi; ishda bo'lmagan odam — kelish
  assert.equal(terminalAction({ ...base, button: 'breakIn', open: true }), 'state');
  assert.equal(terminalAction({ ...base, button: 'breakIn', open: false }), 'check_in');
  // Takror o'tish tugma bilan ham tashlanadi
  assert.equal(terminalAction({ ...base, button: 'breakOut', open: true, lastEventAt: new Date(at.getTime() - 20_000) }), 'debounced');
});

test('terminal: xodim raqami', () => {
  for (const ok of ['1', '1001', '0000000000000001']) assert.equal(isDeviceCode(ok), true);
  for (const bad of ['', 'a1', '1 2', '12345678901234567', '-1']) assert.equal(isDeviceCode(bad), false);
});

test('avto-yopilgan kundan keyin «kirish» bilan o‘tish — ketish (3 soat ichida)', () => {
  const at = new Date('2026-12-15T20:51:00+05:00');
  const base = { at, lastEventAt: null, direction: 'auto' as const, open: false };
  assert.equal(terminalAction({ ...base, button: 'breakIn', autoClosed: true, autoClosedAgoMs: 51 * 60_000 }), 'late_out');
  assert.equal(terminalAction({ ...base, button: 'checkIn', autoClosed: true, autoClosedAgoMs: 3 * 3600_000 }), 'late_out');
  // 3 soatdan keyin — haqiqiy qaytish
  assert.equal(terminalAction({ ...base, button: 'checkIn', autoClosed: true, autoClosedAgoMs: 3 * 3600_000 + 60_000 }), 'check_in');
  // Kun xodimning o'zi chiqib yopgan bo'lsa (avto emas) — kirish
  assert.equal(terminalAction({ ...base, button: 'checkIn', autoClosed: false }), 'check_in');
});
