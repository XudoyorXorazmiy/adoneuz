import 'server-only';
/**
 * Face ID terminali ← adone (xodimlar ro'yxati). Terminal do'kon ichki tarmog'ida, server unga ulana olmaydi — shu tarmoqdagi
 * kompyuterdagi «ko'prik» dasturi (`tools/terminal-kopri`) har bir-ikki daqiqada shu ro'yxatni oladi va terminalga o'zi yozadi:
 * faol xodim — raqami, ismi va yuz rasmi (ro'yxatdan o'tish namunasi + oxirgi kelish videolari); o'chirilgan xodim — terminaldan o'chiriladi.
 * Kirish — qurilma kaliti (terminal hodisa manzilidagi sir bilan bir xil). Raqamsiz faol xodimga raqam shu yerda avtomatik beriladi.
 */
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { devices, employees, faceTemplates, media, withPlatform, withTenant } from '@adone/db';
import { assignDeviceCodes } from '@/server/terminal';

const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const FACE_KINDS = ['face_sample', 'checkin_video', 'checkin_photo'] as const;
/** Har xodimga nechta manba (ko'prik ulardan kadr olib, eng sifatli yuzni tanlaydi) */
const MAX_SOURCES = 4;

export interface SyncPerson { code: string; name: string; sources: Array<{ id: string; kind: string; mime: string }> }
export interface SyncList { device: string; people: SyncPerson[]; remove: string[] }

async function deviceByKey(key: string) {
  if (!KEY_RE.test(key)) return null;
  return withPlatform(async (tx) => {
    const [d] = await tx.select({ id: devices.id, tenantId: devices.tenantId, name: devices.name, isActive: devices.isActive }).from(devices).where(eq(devices.key, key)).limit(1);
    return d && d.isActive ? d : null;
  });
}

export async function syncList(key: string): Promise<SyncList | null> {
  const d = await deviceByKey(key);
  if (!d) return null;
  await assignDeviceCodes(d.tenantId);
  return withTenant(d.tenantId, async (tx) => {
    const emps = await tx.select({ id: employees.id, name: employees.fullName, code: employees.deviceCode, status: employees.status })
      .from(employees).where(isNotNull(employees.deviceCode)).orderBy(employees.deviceCode);
    const active = emps.filter((e) => e.status === 'active');
    const ids = active.map((e) => e.id);
    // Manba: faol yuz namunasi (ro'yxatdan o'tish) birinchi, keyin oxirgi kelish videolari/rasmlari
    const tpl = ids.length
      ? await tx.select({ emp: faceTemplates.employeeId, id: media.id, kind: media.kind, mime: media.mime })
        .from(faceTemplates).innerJoin(media, eq(media.id, faceTemplates.mediaId))
        .where(and(inArray(faceTemplates.employeeId, ids), eq(faceTemplates.isActive, true))).orderBy(desc(faceTemplates.createdAt))
      : [];
    const recent = ids.length
      ? await tx.select({ emp: media.employeeId, id: media.id, kind: media.kind, mime: media.mime }).from(media)
        .where(and(inArray(media.employeeId, ids), inArray(media.kind, [...FACE_KINDS]))).orderBy(desc(media.createdAt)).limit(ids.length * 12)
      : [];
    const sources = new Map<string, SyncPerson['sources']>();
    for (const r of [...tpl, ...recent]) {
      if (!r.emp) continue;
      const list = sources.get(r.emp) ?? [];
      if (list.length < MAX_SOURCES && !list.some((x) => x.id === r.id)) list.push({ id: r.id, kind: r.kind, mime: r.mime });
      sources.set(r.emp, list);
    }
    return {
      device: d.name,
      people: active.map((e) => ({ code: e.code!, name: e.name, sources: sources.get(e.id) ?? [] })),
      remove: emps.filter((e) => e.status === 'disabled').map((e) => e.code!),
    };
  });
}

/** Ko'prik uchun yuz manbasi: faqat shu ishxonaning faol xodimiga tegishli yuz/kelish fayli. */
export async function syncMedia(key: string, mediaId: string): Promise<{ id: string; path: string; mime: string; tenantId: string } | null> {
  const d = await deviceByKey(key);
  if (!d) return null;
  return withTenant(d.tenantId, async (tx) => {
    const [m] = await tx.select({ id: media.id, path: media.path, mime: media.mime }).from(media)
      .innerJoin(employees, eq(employees.id, media.employeeId))
      .where(and(eq(media.id, mediaId), inArray(media.kind, [...FACE_KINDS]), eq(employees.status, 'active'), isNotNull(employees.deviceCode))).limit(1);
    return m ? { ...m, tenantId: d.tenantId } : null;
  });
}
