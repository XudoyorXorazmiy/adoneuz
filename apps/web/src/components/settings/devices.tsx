/** Sozlamalar → Qurilmalar: Face ID terminallari (Hikvision). Terminal hodisani o'zi yuboradi — bu yerda unga kiritiladigan manzil. */
import Link from 'next/link';
import { DEVICE_DIRECTION_LABELS, DEVICE_DIRECTIONS, DEVICE_EVENT_STATUS_LABELS, formatDate, formatTime, type DeviceDirection, type DeviceEventStatus } from '@adone/core';
import { FormDrawer, Field } from '@/components/ui/form-drawer';
import { Icon } from '@/components/ui/icon';
import { assignDeviceCodesAction, createDeviceAction, setDeviceActiveAction } from '@/lib/actions/devices';
import type { listDevices } from '@/server/terminal';
import { SettingsCard } from './ui';

type Data = Awaited<ReturnType<typeof listDevices>>;
/** heartBeat har 30 soniyada keladi — 2 daqiqa jim bo'lsa «aloqa yo'q». */
const ONLINE_MS = 2 * 60_000;

export function DevicesTab({ data, branches, origin, tz }: { data: Data; branches: Array<{ id: string; name: string }>; origin: string; tz: string }) {
  const u = new URL(origin);
  const https = u.protocol === 'https:';
  const port = u.port || (https ? '443' : '80');
  const branchName = (id: string | null) => branches.find((b) => b.id === id)?.name ?? null;
  const noCode = data.codes.filter((c) => !c.deviceCode).length;
  const now = Date.now();
  return (
    <>
      <SettingsCard icon="sensor_occupied" title="Face ID terminallari" desc="Xodim yuzini ko'rsatadi — kelish va ketish o'zi yoziladi"
        chip={
          <FormDrawer trigger={<><Icon name="add" />Qurilma qo&apos;shish</>} triggerClass="btn-primary h-10 pr-4 pl-3 text-sm" title="Qurilma qo'shish" subtitle="Hikvision Face ID terminali" action={createDeviceAction} submitLabel="Qo'shish">
            <Field label="Nomi" required><input name="name" placeholder="Kirish eshigi" className="input" required maxLength={60} /></Field>
            <Field label="Filial" hint="O'tishlar shu filialga yoziladi.">
              <select name="branchId" defaultValue="" className="input">
                <option value="">— xodimning filiali —</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
            <Field label="Yo'nalish" hint="Bitta terminal bo'lsa «Avto»: birinchi o'tish — keldi, keyingisi — ketdi. Kirish va chiqishda alohida terminal bo'lsa, har biriga o'z yo'nalishini bering.">
              <select name="direction" defaultValue="auto" className="input">
                {DEVICE_DIRECTIONS.map((d) => <option key={d} value={d}>{DEVICE_DIRECTION_LABELS[d]}</option>)}
              </select>
            </Field>
          </FormDrawer>
        }>
        {data.devices.length === 0 ? (
          <p className="m-0 py-4 text-sm text-muted">Hali qurilma yo&apos;q. «Qurilma qo&apos;shish» ni bosing — keyin terminalning veb-sahifasiga kiritiladigan manzil shu yerda chiqadi.</p>
        ) : (
          <div className="flex flex-col divide-y divide-line-soft">
            {data.devices.map((d) => {
              const seen = d.lastSeenAt?.getTime() ?? 0;
              const online = d.isActive && now - seen < ONLINE_MS;
              return (
                <div key={d.id} className="flex flex-col gap-3 py-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="text-[15px] font-bold">{d.name}</span>
                    <span className={`badge ${!d.isActive ? 'bg-subtle text-muted' : online ? 'bg-success-tint text-success' : 'bg-danger-tint text-danger'}`}>
                      <span className="badge-dot" />{!d.isActive ? "O'chirilgan" : online ? 'Aloqada' : d.lastSeenAt ? "Aloqa yo'q" : 'Hali ulanmagan'}
                    </span>
                    <span className="text-xs text-muted">{DEVICE_DIRECTION_LABELS[d.direction as DeviceDirection] ?? d.direction}{branchName(d.branchId) ? ` · ${branchName(d.branchId)}` : ''}</span>
                    <span className="flex-1" />
                    <form action={setDeviceActiveAction}>
                      <input type="hidden" name="id" value={d.id} />
                      <input type="hidden" name="active" value={d.isActive ? '0' : '1'} />
                      <button type="submit" className="btn-secondary h-9 px-3 text-xs">{d.isActive ? "O'chirish" : 'Yoqish'}</button>
                    </form>
                  </div>
                  <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
                    <span className="text-muted">Oxirgi aloqa</span><b className="tnum">{d.lastSeenAt ? `${formatDate(d.lastSeenAt, tz)} ${formatTime(d.lastSeenAt, tz)}` : '—'}</b>
                    <span className="text-muted">Seriya raqami</span><b className="tnum">{d.serial ?? 'birinchi hodisada bog‘lanadi'}</b>
                    {d.missedEvents > 0 && <><span className="text-muted">Yetib kelmagan</span><b className="text-danger">{d.missedEvents} ta hodisa — Davomatni tekshiring</b></>}
                  </div>
                  {d.isActive && (
                    <div className="rounded-2xl bg-page p-3.5 text-[13px]">
                      <div className="mb-2 font-bold">Terminalga kiritiladi (veb-sahifa → Tarmoq → Tarmoq xizmati → HTTP monitoringi)</div>
                      <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                        <span className="text-muted">IP manzili/domen</span><code className="tnum break-all select-all">{u.hostname}</code>
                        <span className="text-muted">URL</span><code className="tnum break-all select-all">/api/terminal/hik/{d.key}</code>
                        <span className="text-muted">Port</span><code className="tnum select-all">{port}</code>
                        <span className="text-muted">Protokol</span><code>{https ? 'HTTPS' : 'HTTP'}</code>
                      </div>
                      <p className="m-0 mt-2 text-xs text-muted">URL ichidagi kalit — sir: uni bilgan qurilma shu ishxonaga o&apos;tish yubora oladi. Terminalda vaqt zonasini to&apos;g&apos;rilang va NTP ni yoqing.</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SettingsCard>

      {data.devices.length > 0 && (
        <SettingsCard icon="badge" title="Xodimlarning terminal raqamlari" desc="Terminalda xodim qo'shganda «Xodim ID» ga shu raqam yoziladi"
          chip={noCode > 0 ? <form action={assignDeviceCodesAction}><button type="submit" className="btn-secondary h-10 px-3.5 text-sm">{noCode} xodimga raqam berish</button></form> : undefined}>
          <div className="grid grid-cols-1 gap-x-8 py-2 sm:grid-cols-2">
            {data.codes.map((c) => (
              <Link key={c.id} href={`/xodimlar/${c.id}`} className="flex items-center justify-between gap-3 border-b border-line-soft py-2 text-[13px] hover:text-primary">
                <span className="truncate font-semibold">{c.fullName}</span>
                <b className={`tnum ${c.deviceCode ? '' : 'text-placeholder'}`}>{c.deviceCode ?? 'raqamsiz'}</b>
              </Link>
            ))}
          </div>
        </SettingsCard>
      )}

      {data.pending.length > 0 && (
        <SettingsCard icon="help" tone="danger" title="Yozilmagan o'tishlar" desc="Oxirgi 7 kun — davomatga kirmagan">
          <div className="flex flex-col divide-y divide-line-soft">
            {data.pending.map(({ ev, device }) => {
              const at = ev.eventAt && ev.eventAt.getTime() <= ev.receivedAt.getTime() ? ev.eventAt : ev.receivedAt;
              return (
                <div key={ev.id} className="flex items-center gap-3 py-2.5 text-[13px]">
                  {ev.mediaId
                    ? <a href={`/api/media/${ev.mediaId}`} target="_blank" rel="noreferrer" className="size-11 shrink-0 overflow-hidden rounded-xl bg-subtle"><img src={`/api/media/${ev.mediaId}?w=320`} alt="" className="size-full object-cover" /></a>
                    : <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-subtle text-placeholder"><Icon name="person" /></span>}
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{DEVICE_EVENT_STATUS_LABELS[ev.status as DeviceEventStatus] ?? ev.status}{ev.employeeNo ? ` — raqam ${ev.employeeNo}` : ''}</div>
                    <div className="text-xs text-muted">{device} · {formatDate(at, tz)} {formatTime(at, tz)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </SettingsCard>
      )}
    </>
  );
}
