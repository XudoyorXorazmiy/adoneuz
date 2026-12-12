import ExcelJS from 'exceljs';
import { can, isUuid } from '@adone/core';
import { addPayrollSheet, XLSX_TYPE } from '@/server/excel-sheets';
import { currentUser, type TenantUser } from '@/lib/auth/session';
import { today } from '@/server/attendance';
import { isMonth, payrollView } from '@/server/payroll';

/** Ish haqi vedomosti — Excel (.xlsx). Ruxsat — `payroll` (egasi, admin). Summalar butun so'm, son formatida. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user?.tenantId || !user.role || !can(user.role, 'payroll')) return new Response('Unauthorized', { status: 401 });
  const u = user as TenantUser;
  const url = new URL(req.url);
  const cur = today(u).slice(0, 7);
  const oy = url.searchParams.get('oy');
  const month = isMonth(oy) && oy <= cur ? oy : cur;
  const bolim = url.searchParams.get('bolim');
  const { period, rows } = await payrollView(u.tenantId, month, isUuid(bolim) ? bolim : undefined);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'adone.uz';
  addPayrollSheet(wb, { tenantName: u.tenantName, month, status: period?.status ?? null, rows });

  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, {
    headers: {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': `attachment; filename="ish-haqi-${month}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  });
}
