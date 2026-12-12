import ExcelJS from 'exceljs';
import { can, isUuid } from '@adone/core';
import { addTabelSheet, XLSX_TYPE } from '@/server/excel-sheets';
import { currentUser, type TenantUser } from '@/lib/auth/session';
import { monthGrid, today } from '@/server/attendance';

/** Oylik tabel — Excel (.xlsx). Ruxsat va bo'lim cheklovi panel bilan bir xil. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user?.tenantId || !user.role || !can(user.role, 'attendance')) return new Response('Unauthorized', { status: 401 });
  const u = user as TenantUser;
  const url = new URL(req.url);
  const cur = today(u).slice(0, 7);
  const oy = url.searchParams.get('oy') ?? cur;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(oy) ? oy : cur;
  const bolim = url.searchParams.get('bolim');
  const xodim = url.searchParams.get('xodim');
  const grid = await monthGrid(u, month, isUuid(bolim) ? bolim : undefined);
  // Bitta xodim (profil sahifasidan) — ro'yxat baribir bo'lim cheklovi bilan olingan, shu ichidan
  const emps = xodim ? grid.emps.filter((e) => e.id === xodim) : grid.emps;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'adone.uz';
  addTabelSheet(wb, { tenantName: u.tenantName, month, emps, cells: grid.cells });

  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, {
    headers: {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': `attachment; filename="tabel-${month}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  });
}
