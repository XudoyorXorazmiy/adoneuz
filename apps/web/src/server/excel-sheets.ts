import 'server-only';
/**
 * Excel varaqlari — bir nechta eksportda bir xil: Tabel (Davomat → Tabel), Ish haqi (Ish haqi), Svod (Buxgalteriya).
 * Summalar butun so'm, son formatida; vaqt — «s:dd».
 */
import type ExcelJS from 'exceljs';
import { DAY_STATUS_LABELS, monthDays, MONTHS, PAY_TYPE_LABELS, PAYROLL_STATUS_LABELS, type PayrollStatus } from '@adone/core';
import { monthTotals, type monthGrid } from '@/server/attendance';
import type { PayrollRow } from '@/server/payroll';

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const monthTitle = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${MONTHS[m - 1]} ${y}`;
};
const NOTE = { italic: true, size: 9, color: { argb: 'FF64748B' } } as const;

type Grid = Awaited<ReturnType<typeof monthGrid>>;
const SHORT: Record<string, string> = { present: '', late: 'K', absent: 'X', leave: 'R', holiday: 'B', off: '' };

/** Oylik tabel: kunlar ustunlarda, oxirida jami. */
export function addTabelSheet(wb: ExcelJS.Workbook, opts: { tenantName: string; month: string; emps: Grid['emps']; cells: Grid['cells']; name?: string }) {
  const { emps, cells, month } = opts;
  const dates = monthDays(month);
  const ws = wb.addWorksheet(opts.name ?? `Tabel ${month}`, { views: [{ state: 'frozen', xSplit: 3, ySplit: 3 }] });
  ws.addRow([`${opts.tenantName} — tabel, ${monthTitle(month)}`]).font = { bold: true, size: 13 };
  ws.addRow(['Belgilar: soat — ishlagan vaqt; K — kechikdi; X — kelmadi; R — ruxsatda']).font = NOTE;
  const head = ws.addRow(['№', 'Xodim', 'Lavozim', ...dates.map((d) => Number(d.slice(8))), 'Ish kuni', 'Soat', 'Kechikish (kun)', 'Kechikish (daq)', 'Kelmagan', 'Ruxsat', 'Qo‘shimcha soat']);
  head.font = { bold: true };
  head.alignment = { horizontal: 'center' };
  emps.forEach((e, i) => {
    const t = monthTotals(e.id, dates, cells);
    const row = ws.addRow([
      i + 1, e.fullName, e.position ?? '',
      ...dates.map((d) => {
        const c = cells.get(`${e.id}:${d}`);
        if (!c) return '';
        if (c.workedMinutes > 0) return `${hm(c.workedMinutes)}${c.status === 'late' ? ' K' : ''}`;
        return SHORT[c.status] ?? '';
      }),
      t.presentDays, hm(t.worked), t.lateDays, t.lateMinutes, t.absentDays, t.leaveDays, hm(t.overtime),
    ]);
    dates.forEach((d, j) => {
      const c = cells.get(`${e.id}:${d}`);
      const color = c?.status === 'late' ? 'FFFEF3C7' : c?.status === 'absent' ? 'FFFEE2E2' : c?.status === 'leave' ? 'FFDBEAFE' : null;
      if (color) row.getCell(4 + j).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
      row.getCell(4 + j).alignment = { horizontal: 'center' };
      if (c) row.getCell(4 + j).note = DAY_STATUS_LABELS[c.status];
    });
  });
  ws.getColumn(1).width = 4;
  ws.getColumn(2).width = 26;
  ws.getColumn(3).width = 14;
  dates.forEach((_, j) => (ws.getColumn(4 + j).width = 6.5));
  for (let k = 0; k < 7; k++) ws.getColumn(4 + dates.length + k).width = 11;
  return ws;
}

/** Ish haqi vedomosti. `place` — filial va bo'lim ustunlari (Buxgalteriya). */
export function addPayrollSheet(wb: ExcelJS.Workbook, opts: { tenantName: string; month: string; status: PayrollStatus | null; rows: PayrollRow[]; place?: boolean; name?: string }) {
  const { rows, place } = opts;
  const ws = wb.addWorksheet(opts.name ?? `Ish haqi ${opts.month}`, { views: [{ state: 'frozen', xSplit: 2, ySplit: 3 }] });
  ws.addRow([`${opts.tenantName} — ish haqi, ${monthTitle(opts.month)}`]).font = { bold: true, size: 13 };
  ws.addRow([`Holat: ${opts.status ? PAYROLL_STATUS_LABELS[opts.status] : '—'}`]).font = NOTE;
  const pre = place ? ['Filial', "Bo'lim"] : [];
  const head = ws.addRow(['№', 'Xodim', 'Lavozim', ...pre, 'Turi', 'Stavka', 'Ish kuni', 'Reja kuni', 'Soat', 'Kechikish (kun)', 'Kelmagan', 'Ruxsat', 'Asosiy', 'Jarima', 'Bonus', 'Tuzatish', 'Tuzatish sababi', 'Jami']);
  head.font = { bold: true };
  rows.forEach((r, i) => {
    const s = r.breakdown.stats;
    ws.addRow([i + 1, r.name, r.position ?? '', ...(place ? [r.branchName ?? '', r.departmentName ?? ''] : []), PAY_TYPE_LABELS[r.payType], r.rate,
      s.workedDays, s.plannedDays, Math.round((s.workedMinutes / 60) * 10) / 10, s.lateDays, s.absentDays, s.leaveDays,
      r.base, -r.penaltyTotal, r.bonusTotal, r.adjustment, r.adjustmentReason ?? '', r.total]);
  });
  const sum = (k: 'base' | 'penaltyTotal' | 'bonusTotal' | 'adjustment') => rows.reduce((a, r) => a + (k === 'penaltyTotal' ? -r[k] : r[k]), 0);
  const total = ws.addRow(['', 'Jami', '', ...pre.map(() => ''), '', '', '', '', '', '', '', '', sum('base'), sum('penaltyTotal'), sum('bonusTotal'), sum('adjustment'), '', rows.reduce((a, r) => a + r.total, 0)]);
  total.font = { bold: true };
  const o = pre.length;
  for (const c of [5, 12, 13, 14, 15, 17]) ws.getColumn(c + o).numFmt = '#,##0';
  [4, 26, 16, ...(place ? [16, 16] : []), 10, 12, 9, 9, 8, 10, 9, 8, 13, 12, 12, 12, 28, 14].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  return ws;
}

export interface SvodGroup { name: string; count: number; noRate: number; workedDays: number; workedMinutes: number; lateDays: number; absentDays: number; leaveDays: number; base: number; penalty: number; bonus: number; adjustment: number; total: number }

/** Guruh bo'yicha jami (filial yoki bo'lim). Nomsiz guruh — «Biriktirilmagan». */
export function groupTotals(rows: PayrollRow[], key: (r: PayrollRow) => string | null): SvodGroup[] {
  const map = new Map<string, SvodGroup>();
  for (const r of rows) {
    const name = key(r) ?? 'Biriktirilmagan';
    const g = map.get(name) ?? { name, count: 0, noRate: 0, workedDays: 0, workedMinutes: 0, lateDays: 0, absentDays: 0, leaveDays: 0, base: 0, penalty: 0, bonus: 0, adjustment: 0, total: 0 };
    const s = r.breakdown.stats;
    g.count++;
    if (!r.rate) g.noRate++;
    g.workedDays += s.workedDays; g.workedMinutes += s.workedMinutes; g.lateDays += s.lateDays; g.absentDays += s.absentDays; g.leaveDays += s.leaveDays;
    g.base += r.base; g.penalty += r.penaltyTotal; g.bonus += r.bonusTotal; g.adjustment += r.adjustment; g.total += r.total;
    map.set(name, g);
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

/** Svod: umumiy jami + filial va bo'lim kesimi + stavkasiz xodimlar ro'yxati. */
export function addSvodSheet(wb: ExcelJS.Workbook, opts: { tenantName: string; month: string; status: PayrollStatus | null; rows: PayrollRow[]; scope: string }) {
  const { rows } = opts;
  const ws = wb.addWorksheet('Svod', { views: [{ state: 'frozen', ySplit: 3 }] });
  ws.addRow([`${opts.tenantName} — buxgalteriya svodi, ${monthTitle(opts.month)}`]).font = { bold: true, size: 13 };
  ws.addRow([`${opts.scope} · Holat: ${opts.status ? PAYROLL_STATUS_LABELS[opts.status] : '—'} · ${rows.length} xodim`]).font = NOTE;
  ws.addRow([]);
  const block = (title: string, groups: SvodGroup[]) => {
    ws.addRow([title]).font = { bold: true, size: 11 };
    const h = ws.addRow(['Nomi', 'Xodim', 'Stavkasiz', 'Ish kuni', 'Soat', 'Kechikish (kun)', 'Kelmagan', 'Ruxsat', 'Asosiy', 'Jarima', 'Bonus', 'Tuzatish', 'Jami']);
    h.font = { bold: true };
    for (const g of groups) ws.addRow([g.name, g.count, g.noRate, g.workedDays, Math.round((g.workedMinutes / 60) * 10) / 10, g.lateDays, g.absentDays, g.leaveDays, g.base, -g.penalty, g.bonus, g.adjustment, g.total]);
    ws.addRow([]);
  };
  block('Umumiy', groupTotals(rows, () => 'Jami'));
  block('Filiallar bo‘yicha', groupTotals(rows, (r) => r.branchName));
  block('Bo‘limlar bo‘yicha', groupTotals(rows, (r) => r.departmentName));
  const missing = rows.filter((r) => !r.rate);
  if (missing.length) {
    ws.addRow([`Stavkasi kiritilmagan xodimlar (${missing.length}) — ish haqi 0 hisoblangan`]).font = { bold: true, color: { argb: 'FFB45309' } };
    for (const r of missing) ws.addRow([r.name, r.branchName ?? '', r.departmentName ?? '']);
  }
  for (const c of [9, 10, 11, 12, 13]) ws.getColumn(c).numFmt = '#,##0';
  [28, 8, 10, 9, 8, 11, 9, 8, 14, 12, 12, 12, 15].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  return ws;
}
