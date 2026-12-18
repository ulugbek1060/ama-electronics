-- Panel va statistika sanasi bo'yicha saralaydi/sanaydi: zakazlar va foydalanuvchilar created_at indeksi.
CREATE INDEX IF NOT EXISTS "orders_created_at_idx" ON "orders"("created_at");
CREATE INDEX IF NOT EXISTS "users_created_at_idx" ON "users"("created_at");
