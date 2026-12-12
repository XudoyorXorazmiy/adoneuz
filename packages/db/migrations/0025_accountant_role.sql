-- Buxgalter roli: faqat «Buxgalteriya» bo'limi (oylik svod + Excel). Enum qiymati deploydan OLDIN qo'shiladi.
ALTER TYPE "public"."member_role" ADD VALUE IF NOT EXISTS 'accountant';
