import ExcelJS from 'exceljs';
import { can, isUuid } from '@adone/core';
import { currentUser, type TenantUser } from '@/lib/auth/session';
import { monthGrid, today } from '@/server/attendance';
import { isMonth, payrollView } from '@/server/payroll';
import { employeeOptions } from '@/server/employees';
import { addPayrollSheet, addSvodSheet, addTabelSheet, XLSX_TYPE } from '@/server/excel-sheets';

/** Buxgalteriya — bitta Excel: Svod (filial/bo'lim kesimi), Tabel, Ish haqi. Ruxsat — `accounting` (egasi, admin, buxgalter). */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user?.tenantId || !user.role || !can(user.role, 'accounting')) return new Response('Unauthorized', { status: 401 });
  const u = user as TenantUser;
  const url = new URL(req.url);
  const cur = today(u).slice(0, 7);
  const oy = url.searchParams.get('oy');
  const month = isMonth(oy) && oy <= cur ? oy : cur;
  const bolim = url.searchParams.get('bolim');
  const filial = url.searchParams.get('filial');
  const departmentId = isUuid(bolim) ? bolim : undefined;
  const branchId = isUuid(filial) ? filial : undefined;
  const [{ period, rows }, grid, options] = await Promise.all([
    payrollView(u.tenantId, month, departmentId, branchId),
    monthGrid(u, month, departmentId),
    employeeOptions(u.tenantId),
  ]);
  const scope = [
    options.branches.find((b) => b.id === branchId)?.name ?? 'Barcha filiallar',
    options.departments.find((d) => d.id === departmentId)?.name ?? "Barcha bo'limlar",
  ].join(' · ');
  const status = period?.status ?? null;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'adone.uz';
  addSvodSheet(wb, { tenantName: u.tenantName, month, status, rows, scope });
  addTabelSheet(wb, { tenantName: u.tenantName, month, emps: branchId ? grid.emps.filter((e) => e.branchId === branchId) : grid.emps, cells: grid.cells, name: 'Tabel' });
  addPayrollSheet(wb, { tenantName: u.tenantName, month, status, rows, place: true, name: 'Ish haqi' });

  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, {
    headers: {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': `attachment; filename="buxgalteriya-${month}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  });
}
