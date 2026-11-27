-- ---------------------------------------------------------------------------
-- 25 · Alumn@s sin cuenta
--
-- La coach o el admin dan de alta a quien todavía no se registra para
-- suscribirla a un plan y apartarle clases (Dashboard → Sin cuenta). Es una
-- fila normal de "user" con rol alumno, pero:
--
-- user.cognito_id  NULL mientras no tenga cuenta. Al registrarse con el mismo
--                  correo, la cuenta se queda con esta fila; con otro correo,
--                  el staff la vincula y sus datos pasan a la cuenta nueva.
-- user.email       opcional: muchas llegan sólo con su WhatsApp.
--
-- Postgres permite varios NULL en un índice UNIQUE, así que los dos índices
-- únicos se quedan como están.
--
-- Idempotente: se puede correr varias veces.
-- ---------------------------------------------------------------------------

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE "user" ALTER COLUMN "cognito_id" DROP NOT NULL;
ALTER TABLE "user" ALTER COLUMN "email" DROP NOT NULL;

COMMIT;
