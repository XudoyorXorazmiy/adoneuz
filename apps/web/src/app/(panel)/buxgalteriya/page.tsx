import type { Metadata } from 'next';
import Link from 'next/link';
import { formatDateTime, formatMinutes, formatSom, MONTHS, PAY_TYPE_LABELS, isUuid } from '@adone/core';
import { requireArea } from '@/lib/auth/guard';
import { isMonth, payrollView, type PayrollRow } from '@/server/payroll';
import { employeeOptions } from '@/server/employees';
import { today } from '@/server/attendance';
import { groupTotals, hm, type SvodGroup } from '@/server/excel-sheets';
import { EmptyState, PageHeader, StatCard } from '@/components/ui/page-header';
import { Icon } from '@/components/ui/icon';

export const metadata: Metadata = { title: 'Buxgalteriya' };

const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7);
};
const som = (v: number) => formatSom(v, false);
const minus = (v: number) => (v ? `−${som(v)}` : '—');
const signed = (v: number) => (v ? `${v > 0 ? '+' : '−'}${som(Math.abs(v))}` : '—');
const rateText = (r: PayrollRow) => (r.rate ? `${PAY_TYPE_LABELS[r.payType]} · ${som(r.rate)}${r.payType === 'hourly' ? '/soat' : r.payType === 'daily' ? '/kun' : ''}` : null);

const TH = 'px-2 py-2.5 text-left text-xs font-medium whitespace-nowrap text-placeholder';
const TD = 'px-2 py-2.5 text-[13px] whitespace-nowrap';
const NUM = `${TD} tnum text-right`;

/**
 * Buxgalteriya: oy × filial × bo'lim bo'yicha svod — har xodimga bitta qator (davomat + ish haqi), filial/bo'lim jami va
 * bitta Excel (Svod, Tabel, Ish haqi). Faqat o'qish: tuzatish va oyni yopish — «Ish haqi» bo'limida (egasi, admin).
 */
export default async function AccountingPage({ searchParams }: PageProps<'/buxgalteriya'>) {
  const user = await requireArea('accounting');
  const sp = await searchParams;
  const departmentId = isUuid(sp.bolim) ? sp.bolim : undefined;
  const branchId = isUuid(sp.filial) ? sp.filial : undefined;
  const current = today(user).slice(0, 7);
  const month = isMonth(sp.oy) && sp.oy <= current ? sp.oy : current;
  const [{ period, rows }, options] = await Promise.all([payrollView(user.tenantId, month, departmentId, branchId), employeeOptions(user.tenantId)]);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const closed = period?.status === 'closed';
  const qs = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ oy: month, filial: branchId, bolim: departmentId, ...o })) if (v) p.set(k, v);
    return p.toString();
  };
  const sum = (k: 'base' | 'penaltyTotal' | 'bonusTotal' | 'adjustment' | 'total') => rows.reduce((a, r) => a + r[k], 0);
  const noRate = rows.filter((r) => !r.rate);
  const byBranch = groupTotals(rows, (r) => r.branchName);
  const byDept = groupTotals(rows, (r) => r.departmentName);
  const pill = 'relative flex h-10 items-center gap-2 rounded-full border border-line bg-card pr-3 pl-3.5 text-[13px] font-semibold whitespace-nowrap';

  return (
    <>
      <PageHeader title="Buxgalteriya" badge={period ? (closed ? 'Yopilgan' : 'Qoralama') : undefined}
        subtitle={`${MONTHS[m - 1]} ${y} · davomat va ish haqi svodi${closed && period?.closedAt ? ` · yopilgan ${formatDateTime(period.closedAt, user.tenantTimezone)}` : month === current ? ' · hozirgacha' : ''}`}
        actions={<a href={`/api/eksport/buxgalteriya?${qs({})}`} className="btn-primary h-11 pr-[22px] pl-[18px] text-sm"><Icon name="table_view" />Excel yuklab olish</a>} />

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon="payments" tone="primary" label="To'lanadi" value={som(sum('total'))} caption={`so'm · ${rows.length} xodim`} />
        <StatCard icon="account_balance_wallet" tone="primary" label="Hisoblangan" value={som(sum('base'))} caption="so'm · stavka bo'yicha" />
        <StatCard icon="trending_down" tone="danger" label="Jarimalar" value={sum('penaltyTotal') ? `−${som(sum('penaltyTotal'))}` : '0'} caption="kechikish, kelmaslik, vazifa" />
        <StatCard icon="trending_up" tone="success" label="Bonus va tuzatish" value={sum('bonusTotal') ? `+${som(sum('bonusTotal'))}` : '0'}
          caption={sum('adjustment') ? `Tuzatishlar: ${signed(sum('adjustment'))}` : "qo'shimcha soat, vazifalar"} />
      </div>

      {noRate.length > 0 && (
        <div className="flex gap-2.5 rounded-2xl bg-warning-tint px-4 py-3 text-[13px] text-warning-text">
          <Icon name="warning" size={20} className="shrink-0" />
          <span><b>{noRate.length} xodimda stavka kiritilmagan</b> — ish haqi 0 hisoblangan: {noRate.map((r) => r.name).join(', ')}. Stavkani egasi yoki administrator «Xodimlar» bo&apos;limida kiritadi.</span>
        </div>
      )}

      <section className="card px-6 pt-5 pb-3 max-sm:px-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex h-10 items-center gap-1 rounded-full border border-line px-1 text-[13px] font-bold">
            <Link href={`/buxgalteriya?${qs({ oy: shiftMonth(month, -1) })}`} className="flex size-8 items-center justify-center rounded-full hover:bg-subtle" title="Oldingi oy"><Icon name="chevron_left" size={18} /></Link>
            <span className="flex items-center gap-1.5 px-1.5 whitespace-nowrap"><Icon name="calendar_month" size={18} />{MONTHS[m - 1]} {y}</span>
            {month < current
              ? <Link href={`/buxgalteriya?${qs({ oy: shiftMonth(month, 1) })}`} className="flex size-8 items-center justify-center rounded-full hover:bg-subtle" title="Keyingi oy"><Icon name="chevron_right" size={18} /></Link>
              : <span className="flex size-8 items-center justify-center text-[#C4C9D2]"><Icon name="chevron_right" size={18} /></span>}
          </div>
          {(options.branches.length > 0 || options.departments.length > 0) && (
            <form action="/buxgalteriya" className="flex flex-wrap gap-2.5">
              <input type="hidden" name="oy" value={month} />
              {options.branches.length > 0 && (
                <label className={pill}>
                  <Icon name="location_on" size={18} className="text-primary" />
                  <select name="filial" defaultValue={branchId ?? ''} className="cursor-pointer appearance-none bg-transparent pr-5 outline-none">
                    <option value="">Barcha filiallar</option>{options.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                  <Icon name="expand_more" size={18} className="pointer-events-none absolute right-3 text-muted" />
                </label>
              )}
              {options.departments.length > 0 && (
                <label className={pill}>
                  <Icon name="workspaces" size={18} className="text-primary" />
                  <select name="bolim" defaultValue={departmentId ?? ''} className="cursor-pointer appearance-none bg-transparent pr-5 outline-none">
                    <option value="">Barcha bo&apos;limlar</option>{options.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                  <Icon name="expand_more" size={18} className="pointer-events-none absolute right-3 text-muted" />
                </label>
              )}
              <button className="btn-secondary h-10 px-4 text-[13px]"><Icon name="filter_alt" size={16} />Ko&apos;rsatish</button>
            </form>
          )}
          <span className="flex items-center gap-1.5 text-xs text-muted sm:ml-auto">
            <Icon name={closed ? 'lock' : 'autorenew'} size={16} />
            {closed ? 'Oy yopilgan — yakuniy raqamlar' : "Qoralama: davomat o'zgarsa raqamlar ham o'zgaradi"}
          </span>
        </div>

        {rows.length === 0 ? <EmptyState text="Bu oy va tanlov bo'yicha xodim yo'q." /> : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[940px] border-collapse">
              <thead className="border-b border-line-soft">
                <tr>
                  <th className={TH}>№</th><th className={TH}>Xodim</th><th className={TH}>Filial · bo&apos;lim</th>
                  <th className={`${TH} text-right`}>Ish kuni</th><th className={`${TH} text-right`}>Soat</th><th className={`${TH} text-right`}>Kechikish</th>
                  <th className={`${TH} text-right`}>Kelmagan</th><th className={`${TH} text-right`}>Ruxsat</th>
                  <th className={`${TH} text-right`}>Hisoblangan</th><th className={`${TH} text-right`}>Jarima</th><th className={`${TH} text-right`}>Bonus</th>
                  <th className={`${TH} text-right`}>Tuzatish</th><th className={`${TH} text-right`}>Jami</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const s = r.breakdown.stats;
                  const rate = rateText(r);
                  return (
                    <tr key={r.lineId} className="border-b border-[#F4F5F7]">
                      <td className={`${TD} tnum text-placeholder`}>{i + 1}</td>
                      <td className={TD}>
                        <span className="block font-bold">{r.name}</span>
                        {rate ? <span className="block text-xs text-muted">{r.position ? `${r.position} · ` : ''}{rate}</span>
                          : <span className="mt-0.5 inline-flex rounded-full bg-warning-tint px-2 py-0.5 text-[11px] font-bold text-warning-text">Stavka kiritilmagan</span>}
                      </td>
                      <td className="max-w-[150px] px-2 py-2.5 text-xs leading-snug text-ink-2">{r.branchName ?? '—'}{r.departmentName ? <span className="block text-muted">{r.departmentName}</span> : null}</td>
                      <td className={NUM}>{s.workedDays}{s.plannedDays ? <span className="text-placeholder">/{s.plannedDays}</span> : null}</td>
                      <td className={NUM} title={formatMinutes(s.workedMinutes)}>{s.workedMinutes ? hm(s.workedMinutes) : '—'}</td>
                      <td className={NUM}>{s.lateDays ? <span title={`${s.lateMinutes} daqiqa`}>{s.lateDays} kun</span> : '—'}</td>
                      <td className={`${NUM} ${s.absentDays ? 'font-semibold text-danger' : ''}`}>{s.absentDays || '—'}</td>
                      <td className={NUM}>{s.leaveDays || '—'}</td>
                      <td className={NUM}>{som(r.base)}</td>
                      <td className={`${NUM} text-danger`}>{minus(r.penaltyTotal)}</td>
                      <td className={`${NUM} text-success`}>{r.bonusTotal ? `+${som(r.bonusTotal)}` : '—'}</td>
                      <td className={NUM} title={r.adjustmentReason ?? undefined}>{signed(r.adjustment)}</td>
                      <td className={`${NUM} text-[14px] font-extrabold`}>{som(r.total)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-bold">
                  <td className={TD} /><td className={TD}>Jami · {rows.length} xodim</td><td className={TD} />
                  <td className={NUM}>{rows.reduce((a, r) => a + r.breakdown.stats.workedDays, 0)}</td>
                  <td className={NUM}>{hm(rows.reduce((a, r) => a + r.breakdown.stats.workedMinutes, 0))}</td>
                  <td className={NUM}>{rows.reduce((a, r) => a + r.breakdown.stats.lateDays, 0)} kun</td>
                  <td className={NUM}>{rows.reduce((a, r) => a + r.breakdown.stats.absentDays, 0)}</td>
                  <td className={NUM}>{rows.reduce((a, r) => a + r.breakdown.stats.leaveDays, 0)}</td>
                  <td className={NUM}>{som(sum('base'))}</td><td className={`${NUM} text-danger`}>{minus(sum('penaltyTotal'))}</td>
                  <td className={`${NUM} text-success`}>{sum('bonusTotal') ? `+${som(sum('bonusTotal'))}` : '—'}</td>
                  <td className={NUM}>{signed(sum('adjustment'))}</td><td className={`${NUM} text-[15px] font-extrabold`}>{som(sum('total'))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      {rows.length > 0 && (
        <div className="grid grid-cols-1 gap-5 2xl:grid-cols-2">
          <GroupCard title="Filiallar bo'yicha" icon="location_on" groups={byBranch} />
          <GroupCard title="Bo'limlar bo'yicha" icon="workspaces" groups={byDept} />
        </div>
      )}
    </>
  );
}

function GroupCard({ title, icon, groups }: { title: string; icon: string; groups: SvodGroup[] }) {
  return (
    <section className="card px-6 pt-5 pb-3 max-sm:px-4">
      <div className="flex items-center gap-2.5 pb-2 text-base font-bold"><Icon name={icon} size={20} className="text-primary" />{title}</div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] border-collapse">
          <thead className="border-b border-line-soft">
            <tr><th className={TH}>Nomi</th><th className={`${TH} text-right`}>Xodim</th><th className={`${TH} text-right`}>Kelmagan</th><th className={`${TH} text-right`}>Jarima</th><th className={`${TH} text-right`}>Jami</th></tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.name} className="border-b border-[#F4F5F7]">
                <td className={`${TD} font-semibold`}>{g.name}{g.noRate ? <span className="ml-1.5 text-xs font-medium text-warning-text">· {g.noRate} stavkasiz</span> : null}</td>
                <td className={NUM}>{g.count}</td><td className={NUM}>{g.absentDays || '—'}</td>
                <td className={`${NUM} text-danger`}>{minus(g.penalty)}</td><td className={`${NUM} font-bold`}>{som(g.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
