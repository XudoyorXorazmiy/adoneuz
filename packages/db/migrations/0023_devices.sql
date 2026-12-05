-- Face ID terminallari (Hikvision): qurilmalar, xom hodisalar, xodimning terminal raqami, hodisa manbasi `terminal`.
ALTER TYPE "attendance_source" ADD VALUE IF NOT EXISTS 'terminal';--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "device_code" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "employees_device_code_uq" ON "employees" USING btree ("tenant_id","device_code") WHERE device_code is not null;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid,
	"name" text NOT NULL,
	"vendor" text DEFAULT 'hikvision' NOT NULL,
	"key" text NOT NULL,
	"serial" text,
	"direction" text DEFAULT 'auto' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone,
	"last_serial_no" integer,
	"missed_events" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "devices_direction_ck" CHECK ("direction" in ('auto', 'in', 'out'))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "device_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"serial_no" integer NOT NULL,
	"event_at" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"major" integer,
	"sub" integer,
	"employee_no" text,
	"verify_mode" text,
	"media_id" uuid,
	"status" text DEFAULT 'new' NOT NULL,
	"employee_id" uuid,
	"attendance_event_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_attendance_event_id_attendance_events_id_fk" FOREIGN KEY ("attendance_event_id") REFERENCES "public"."attendance_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "devices_key_uq" ON "devices" USING btree ("key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "devices_tenant_idx" ON "devices" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_events_serial_uq" ON "device_events" USING btree ("device_id","serial_no");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_events_tenant_idx" ON "device_events" USING btree ("tenant_id","status","received_at");--> statement-breakpoint
-- RLS (CLAUDE.md §3a): tenant jadvali — faqat `tenant_id = app_tenant_id()`.
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY devices_app ON devices TO adone_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint
ALTER TABLE device_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY device_events_app ON device_events TO adone_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint
-- Terminal webhook'ida tenant noma'lum — qurilma kalit bo'yicha platforma rolida topiladi va aloqa vaqti yangilanadi (tg_links kabi).
GRANT SELECT, UPDATE ON devices TO adone_platform;--> statement-breakpoint
CREATE POLICY devices_platform ON devices TO adone_platform USING (true) WITH CHECK (true);
