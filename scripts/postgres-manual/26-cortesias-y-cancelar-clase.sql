-- ---------------------------------------------------------------------------
-- 26 · Clases de cortesía y cancelar una clase por el estudio
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/postgres-manual/26-cortesias-y-cancelar-clase.sql
--
-- OBLIGATORIO antes de desplegar: el detalle de usuario y las acciones de
-- cortesía leen "class_courtesy"; sin la tabla esas pantallas fallan.
--
-- class_courtesy   Registro de cada cortesía: a quién, cuántas clases, por qué,
--                  quién la dio y a qué suscripción se sumó. Las clases en sí
--                  viven en subscription.classes_remaining (lib/courtesy.ts).
-- plan-cortesia    Paquete interno de $0 y 30 días para quien no tiene un plan
--                  donde sumar la cortesía. Inactivo: no aparece en catálogos
--                  ni se puede asignar a mano. La app también lo crea sola si
--                  falta.
--
-- Los permisos "Cancelar una clase" y "Dar clases de cortesía" viven en
-- studio_policy.nav_permissions y nacen activos para root, admin y coach; no
-- requieren cambios aquí.
--
-- Idempotente: se puede correr varias veces.
-- ---------------------------------------------------------------------------

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS "class_courtesy" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "subscription_id" text REFERENCES "subscription"("id") ON DELETE SET NULL,
  "classes" integer NOT NULL,
  "reason" text NOT NULL,
  "source" text DEFAULT 'manual' NOT NULL,
  "booking_id" text REFERENCES "booking"("id") ON DELETE SET NULL,
  "granted_by_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  "granted_by_name" text NOT NULL,
  "created_at" timestamp(3) DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "class_courtesy_user_id_idx" ON "class_courtesy" USING btree ("user_id");

INSERT INTO "plan" (
  "id", "name", "plan_type", "days_per_week", "total_classes", "price_mxn", "cost_per_class",
  "duration_days", "is_active", "is_public", "is_add_on", "is_unlimited", "created_at"
) VALUES (
  'plan-cortesia', 'Cortesía', 'class_pack', 0, 1, 0, 0,
  30, false, false, false, false, now()
)
ON CONFLICT ("id") DO NOTHING;

COMMIT;
