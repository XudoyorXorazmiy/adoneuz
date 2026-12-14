import { formatTime } from '@adone/core';
import { Icon } from '@/components/ui/icon';
import type { MyDepartmentInspection } from '@/server/inspections';

const STATE = {
  open: { text: 'Tuzatilmagan', cls: 'bg-danger-tint text-danger-text', icon: 'cancel' },
  submitted: { text: 'Tekshiruvda', cls: 'bg-warning-tint text-warning-text', icon: 'hourglass_top' },
  fixed: { text: 'Tuzatildi', cls: 'bg-success-tint text-success-text', icon: 'check_circle' },
} as const;

/** Xodim Mini App'i — «Bo'limim nazorati»: bugungi oxirgi tekshiruv, ✗ lar rasm va holati bilan (server/inspections.ts myDepartmentInspection). */
export function DepartmentInspectionCard({ d, tz }: { d: MyDepartmentInspection; tz: string }) {
  const allOk = d.fails.length === 0;
  const left = d.fails.filter((f) => f.state !== 'fixed').length;
  return (
    <section className="flex flex-col gap-3 rounded-[24px] bg-card p-[18px] shadow-[var(--shadow-card)]">
      <div className="flex items-start gap-3">
        <span className={`flex size-10 shrink-0 items-center justify-center rounded-2xl ${allOk || left === 0 ? 'bg-success-tint text-success-text' : 'bg-danger-tint text-danger-text'}`}>
          <Icon name="fact_check" size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-base font-bold">Bo&apos;limim nazorati</div>
          <div className="text-[13px] text-muted">{d.departmentName} · bugun {formatTime(d.at, tz)} · {d.okCount}/{d.total} joyida</div>
        </div>
      </div>
      {allOk ? (
        <p className="m-0 rounded-2xl bg-success-tint p-3.5 text-sm font-semibold text-success-text">Hammasi joyida — rahmat!</p>
      ) : (
        <>
          <p className="m-0 text-[13px] leading-snug text-ink-2">
            {left > 0 ? `${left} ta kamchilik — birgalikda to'g'irlang.` : "Hammasi tuzatildi."}
            {d.responsibleName ? ` Javobgar: ${d.responsibleName}.` : ''}
          </p>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {d.fails.map((f, i) => {
              const s = STATE[f.state];
              return (
                <li key={i} className="flex gap-3 rounded-2xl bg-subtle p-2.5">
                  {f.mediaId ? (
                    <a href={`/api/media/${f.mediaId}`} target="_blank" rel="noreferrer" className="block size-[72px] shrink-0 overflow-hidden rounded-xl bg-line">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/media/${f.mediaId}?w=320`} alt={f.label} className="size-full object-cover" loading="lazy" />
                    </a>
                  ) : (
                    <span className="flex size-[72px] shrink-0 items-center justify-center rounded-xl bg-line text-muted"><Icon name="photo" size={24} /></span>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="text-sm font-bold leading-snug">{f.label}</div>
                    {f.note && <div className="text-[13px] leading-snug text-ink-2">{f.note}</div>}
                    <span className={`mt-auto flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${s.cls}`}><Icon name={s.icon} size={14} />{s.text}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
