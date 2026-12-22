/**
 * Face ID terminallari (2026-12-05, Hikvision DS-K1T343 sinovi asosida — hisobotlar/adone-turniket-reja-20261202.md §7).
 * Terminal hodisani o'zi yuboradi (ISAPI «HTTP Listening»): multipart, `AccessControllerEvent` (JSON) + `Picture` (JPEG).
 * Bu faylda faqat sof qoidalar: hodisani o'qish, vaqtni tanlash, kelish/ketishni aniqlash. Baza — server/terminal.ts.
 */

export const DEVICE_DIRECTIONS = ['auto', 'in', 'out'] as const;
export type DeviceDirection = (typeof DEVICE_DIRECTIONS)[number];
export const DEVICE_DIRECTION_LABELS: Record<DeviceDirection, string> = {
  auto: 'Avto (keldi ↔ ketdi navbat bilan)',
  in: 'Faqat kirish',
  out: 'Faqat chiqish',
};

/** Qurilma hodisasining taqdiri (device_events.status). */
export const DEVICE_EVENT_STATUSES = ['new', 'matched', 'business', 'unmatched', 'unknown_face', 'debounced', 'state', 'old', 'other'] as const;
export type DeviceEventStatus = (typeof DEVICE_EVENT_STATUSES)[number];
export const DEVICE_EVENT_STATUS_LABELS: Record<DeviceEventStatus, string> = {
  new: 'Navbatda',
  matched: 'Yozildi',
  business: 'Ish yuzasidan chiqish / qaytish',
  unmatched: 'Raqam xodimga biriktirilmagan',
  unknown_face: 'Yuz tanilmadi',
  debounced: 'Takror o‘tish (2 daqiqa ichida)',
  state: 'Holatga mos emas',
  old: 'Qurilma ulanishidan oldingi',
  other: 'Davomatga tegishli emas',
};

/**
 * Terminal ekranidagi tugma (Hikvision «Platform Attendance», `attendanceStatus`; 2026-12-06 sinovi — reja §11):
 * checkIn «Keldim», checkOut «Ketdim», breakOut «Ish yuzasidan chiqish», breakIn «Ishga qaytdim». Tugma nomlari terminalda
 * o'zgartiriladi, lekin qiymatlar shu. Boshqa qiymat (overtimeIn/Out) yoki tugmasiz o'tish — null (avto qoida).
 */
export const HIK_BUTTONS = ['checkIn', 'checkOut', 'breakOut', 'breakIn'] as const;
export type HikButton = (typeof HIK_BUTTONS)[number];
export const HIK_BUTTON_LABELS: Record<HikButton, string> = {
  checkIn: 'Keldim', checkOut: 'Ketdim', breakOut: 'Ish yuzasidan chiqish', breakIn: 'Ishga qaytdim',
};
export const hikButton = (v: unknown): HikButton | null => ((HIK_BUTTONS as readonly unknown[]).includes(v) ? (v as HikButton) : null);

export interface HikEvent {
  type: 'heartbeat' | 'access' | 'other';
  /** Qurilma vaqti (zona bilan). Yaroqsiz bo'lsa null. */
  at: Date | null;
  /** `shortSerialNumber` — qurilma seriya raqami (har hodisada keladi). */
  deviceSerial: string | null;
  mac: string | null;
  major: number | null;
  sub: number | null;
  serialNo: number | null;
  /** Oldingi hodisaning tartib raqami — bo'shliqni aniqlash uchun. */
  frontSerialNo: number | null;
  /** Terminaldagi xodim raqami (`employeeNoString`). */
  employeeNo: string | null;
  verifyMode: string | null;
  /** Xodim terminalda bosgan tugma (bo'lmasa null). */
  button: HikButton | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** Hikvision JSON'ini me'yorlashtiradi. Noto'g'ri shakl — `type: 'other'`, hech qachon xato tashlamaydi. */
export function parseHikEvent(raw: unknown): HikEvent {
  const j = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const a = j.AccessControllerEvent && typeof j.AccessControllerEvent === 'object' ? (j.AccessControllerEvent as Record<string, unknown>) : null;
  const d = typeof j.dateTime === 'string' ? new Date(j.dateTime) : null;
  const base = { at: d && !Number.isNaN(d.getTime()) ? d : null, deviceSerial: text(j.shortSerialNumber), mac: text(j.macAddress) };
  const none = { major: null, sub: null, serialNo: null, frontSerialNo: null, employeeNo: null, verifyMode: null, button: null };
  if (j.eventType === 'heartBeat') return { type: 'heartbeat', ...base, ...none };
  if (j.eventType !== 'AccessControllerEvent' || !a) return { type: 'other', ...base, ...none };
  return {
    type: 'access', ...base,
    major: int(a.majorEventType), sub: int(a.subEventType), serialNo: int(a.serialNo), frontSerialNo: int(a.frontSerialNo),
    employeeNo: text(a.employeeNoString), verifyMode: text(a.currentVerifyMode), button: hikButton(a.attendanceStatus),
  };
}

/** Yuz (yoki barmoq/karta) tanildi — o'tish. Sinovda: major 5, sub 75, `employeeNoString` bor. */
export const isHikPass = (e: HikEvent) => e.type === 'access' && e.major === 5 && e.sub === 75 && !!e.employeeNo;
/** Yuz tanilmadi (sinovda: major 5, sub 76, xodim raqami yo'q). */
export const isHikUnknownFace = (e: HikEvent) => e.type === 'access' && e.major === 5 && e.sub === 76;

/**
 * Hodisa vaqti. Qurilma vaqti asos (uzilishdan keyin kechikib kelgan hodisa o'z vaqti bilan yoziladi), lekin kelajakda
 * bo'lishi mumkin emas: sinovdagi terminal soati 97 soniya oldinda edi. Kelajakdagi vaqt → qabul qilingan vaqt.
 */
export function terminalEventTime(deviceAt: Date | null, receivedAt: Date): { at: Date; clockAhead: boolean } {
  if (!deviceAt || deviceAt.getTime() > receivedAt.getTime()) return { at: receivedAt, clockAhead: !!deviceAt && deviceAt.getTime() - receivedAt.getTime() > 60_000 };
  return { at: deviceAt, clockAhead: false };
}

/** Shu oraliqdagi ikkinchi o'tish hisobga olinmaydi (xodim terminal oldida turib ikki marta tanilishi). */
export const TERMINAL_DEBOUNCE_MS = 2 * 60_000;
/** Avto-yopishdan keyin shu vaqt ichida «kirish» bilan o'tish — kechikib ketish (late_out). */
export const IN_AFTER_AUTO_CLOSE_MS = 3 * 3600_000;

export type TerminalAction = 'check_in' | 'check_out' | 'late_out' | 'business_out' | 'business_in' | 'debounced' | 'state';

/**
 * O'tish nimani anglatadi.
 *   button      — terminalda bosilgan tugma: «Keldim»/«Ketdim» yo'nalishni aniq aytadi (qurilma sozlamasidan ustun);
 *                 «Ish yuzasidan chiqish»/«Ishga qaytdim» — ish kuni yopilmaydi (vaqt ishlangan hisoblanadi), faqat qayd va xabar;
 *   open        — xodim hozir ishda (ochiq kirish bor);
 *   onBusiness  — xodim ish yuzasidan chiqqan va hali qaytmagan;
 *   autoClosed  — kun smena oxirida avto-yopilgan va xodim endi chiqmoqda (core lateCheckout 'auto_closed') → haqiqiy chiqish vaqti
 *                 yoziladi (`late_out`: avto-yopish bekor + chiqish qo'shiladi);
 *   lastEventAt — shu ish kunidagi oxirgi kirish/chiqish yoki ish yuzasidan o'tish vaqti (takror o'tishni tashlash uchun).
 * Noto'g'ri tugma bosilsa ham xodim yo'qolmaydi: ishda bo'lmagan odam «Ishga qaytdim»ni bossa — kelish; ish yuzasidan chiqqan
 * odam «Keldim»ni bossa yoki tugmasiz o'tsa — qaytish (ketish emas).
 */
export function terminalAction(input: {
  direction: DeviceDirection; button?: HikButton | null; open: boolean; autoClosed: boolean; onBusiness?: boolean; at: Date; lastEventAt: Date | null;
  /** Avto-yopilgandan beri o'tgan vaqt (ms) — «kirish» tugmasi bilan ketishni tanish uchun */
  autoClosedAgoMs?: number;
}): TerminalAction {
  if (input.lastEventAt && Math.abs(input.at.getTime() - input.lastEventAt.getTime()) < TERMINAL_DEBOUNCE_MS) return 'debounced';
  const b = input.button ?? null;
  const away = input.open && !!input.onBusiness;
  if (b === 'breakOut') return input.open && !away ? 'business_out' : 'state';
  const direction: DeviceDirection = b === 'checkIn' || b === 'breakIn' ? 'in' : b === 'checkOut' ? 'out' : input.direction;
  if (away && direction !== 'out') return 'business_in';
  if (direction === 'in') {
    if (input.open) return 'state';
    // Kunni xodim emas, tizim smena oxirida yopgan — xodim ichkarida edi. Ko'p o'tmay terminaldan o'tishi — ketish, kirish emas
    // (jonli: 15.12 Feruzbek 20:51, 17.12 Murod 20:27 «Kirish» bosib ketgan, kun ertasigacha ochiq qolgan).
    if (input.autoClosed && input.autoClosedAgoMs != null && input.autoClosedAgoMs <= IN_AFTER_AUTO_CLOSE_MS) return 'late_out';
    return 'check_in';
  }
  if (input.open) return 'check_out';
  if (input.autoClosed) return 'late_out';
  return direction === 'out' ? 'state' : 'check_in';
}

/** Terminaldagi xodim raqami: 1–16 ta raqam (Hikvision `employeeNo`). */
export const isDeviceCode = (v: string) => /^[0-9]{1,16}$/.test(v);
