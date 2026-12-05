'use server';
/** Sozlamalar → Qurilmalar (Face ID terminallari). Faqat `settings` ruxsati (egasi, admin). */
import { revalidatePath } from 'next/cache';
import { and, eq } from 'drizzle-orm';
import { auditLog, branches, devices, withTenant } from '@adone/db';
import { DEVICE_DIRECTIONS, isUuid, type DeviceDirection } from '@adone/core';
import { assertArea } from '@/lib/auth/guard';
import type { FormState } from '@/components/ui/form-drawer';
import { assignDeviceCodes, newDeviceKey } from '@/server/terminal';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

export async function createDeviceAction(_p: FormState, f: FormData): Promise<FormState> {
  const user = await assertArea('settings');
  const name = str(f, 'name').slice(0, 60);
  if (name.length < 2) return { error: 'Qurilma nomini kiriting (masalan, «Kirish eshigi»)' };
  const direction = str(f, 'direction') as DeviceDirection;
  if (!(DEVICE_DIRECTIONS as readonly string[]).includes(direction)) return { error: "Yo'nalishni tanlang" };
  const branchId = isUuid(str(f, 'branchId')) ? str(f, 'branchId') : null;
  const err = await withTenant(user.tenantId, async (tx) => {
    if (branchId) {
      const [b] = await tx.select({ id: branches.id }).from(branches).where(eq(branches.id, branchId)).limit(1);
      if (!b) return 'Filial topilmadi';
    }
    const [d] = await tx.insert(devices).values({ tenantId: user.tenantId, name, direction, branchId, key: newDeviceKey() }).returning({ id: devices.id });
    await tx.insert(auditLog).values({ tenantId: user.tenantId, userId: user.id, action: 'device.create', entity: 'device', entityId: d!.id, meta: { name, direction, branchId } });
    return null;
  });
  if (err) return { error: err };
  // Terminalga kiritish uchun: raqamsiz faol xodimlarga raqam beriladi
  await assignDeviceCodes(user.tenantId);
  revalidatePath('/sozlamalar');
  return { ok: "Qurilma qo'shildi — pastdagi manzilni terminalga kiriting" };
}

export async function setDeviceActiveAction(f: FormData): Promise<void> {
  const user = await assertArea('settings');
  const id = str(f, 'id');
  if (!isUuid(id)) return;
  const active = str(f, 'active') === '1';
  await withTenant(user.tenantId, async (tx) => {
    const [d] = await tx.update(devices).set({ isActive: active, updatedAt: new Date() }).where(and(eq(devices.id, id))).returning({ id: devices.id });
    if (d) await tx.insert(auditLog).values({ tenantId: user.tenantId, userId: user.id, action: active ? 'device.enable' : 'device.disable', entity: 'device', entityId: id, meta: {} });
  });
  revalidatePath('/sozlamalar');
}

export async function assignDeviceCodesAction(): Promise<void> {
  const user = await assertArea('settings');
  await assignDeviceCodes(user.tenantId);
  revalidatePath('/sozlamalar');
}
