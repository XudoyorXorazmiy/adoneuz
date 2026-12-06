-- Terminal ekranidagi tugmalar (Keldim / Ketdim / Ish yuzasidan chiqish / Ishga qaytdim): bosilgan tugma va hodisaning ish kuni.
-- Yangi kod shu ustunlarni o'qiydi — migratsiya deploydan OLDIN qo'llanadi (0023 saboqi).
ALTER TABLE "device_events" ADD COLUMN IF NOT EXISTS "button" text;--> statement-breakpoint
ALTER TABLE "device_events" ADD COLUMN IF NOT EXISTS "work_date" date;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_events_day_idx" ON "device_events" USING btree ("tenant_id","work_date","employee_id");
