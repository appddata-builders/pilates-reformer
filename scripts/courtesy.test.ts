import assert from "node:assert/strict"
import { test } from "node:test"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { getTableConfig } from "drizzle-orm/sqlite-core"
import { and, eq } from "drizzle-orm"
import type { AnyDb } from "../lib/db"
import * as schema from "../lib/db/schema.sqlite"
import { ensureCourtesyPlan, grantCourtesyClasses } from "../lib/courtesy"
import { COURTESY_PLAN_ID } from "../lib/courtesy-plan"
import { cancelClassByStudio, isWithinStudioCancelWindow } from "../lib/studio-class-cancellation"
import { cancelBookingById, checkBookableSubscriptionForUser } from "../lib/booking-service"
import { applyUserPlan } from "../lib/activate-subscription"
import { getPlanRequestState, requestPlan } from "../lib/plan-requests"
import { toLocalDateStr } from "../lib/booking-slot-options"
import {
  STAFF_ACTION_CANCEL_CLASS,
  STAFF_ACTION_COURTESY,
  isStaffActionAllowed,
  mergeEditableNavPermissions,
  parseNavPermissionsJson,
} from "../lib/nav-permissions"

// DB_DRIVER=sqlite node --import tsx --test scripts/courtesy.test.ts
const DAY = 24 * 60 * 60 * 1000
const actor = { id: "coach", name: "Coach Lucía" }

/** Un día entre lunes y sábado, pasado mañana o el siguiente. */
function futureClassDay(): Date {
  const d = new Date()
  d.setDate(d.getDate() + 2)
  if (d.getDay() === 0) d.setDate(d.getDate() + 1)
  d.setHours(12, 0, 0, 0)
  return d
}

async function fixture() {
  const raw = new Database(":memory:")
  for (const table of [
    schema.user, schema.plan, schema.subscription, schema.payment, schema.booking,
    schema.scheduleSlot, schema.scheduleSlotException, schema.notification,
    schema.studioPolicy, schema.classCourtesy, schema.coupon,
  ]) {
    const config = getTableConfig(table)
    raw.exec(`CREATE TABLE "${config.name}" (${config.columns.map((c) =>
      `"${c.name}" ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}${c.isUnique ? " UNIQUE" : ""}`).join(", ")})`)
  }
  const db = drizzle(raw) as AnyDb
  const day = futureClassDay()
  await db.insert(schema.user).values([
    { id: "ana", name: "Ana", email: "ana@example.test", cognitoId: "sub-ana", role: "alumno" },
    { id: "paty", name: "Paty sin cuenta", email: null, cognitoId: null, role: "alumno" },
    { id: "coach", name: "Coach Lucía", email: "coach@example.test", cognitoId: "sub-coach", role: "coach" },
  ])
  await db.insert(schema.plan).values([
    { id: "plan-individual", name: "Clase individual", priceMxn: 200, totalClasses: 1, planType: "class_pack", daysPerWeek: 0, durationDays: 1 },
    { id: "pack", name: "Paquete 8", priceMxn: 1200, totalClasses: 8, planType: "class_pack", daysPerWeek: 2, durationDays: 30 },
    { id: "ilimitado", name: "Ilimitado", priceMxn: 2500, totalClasses: null, planType: "class_pack", daysPerWeek: 0, durationDays: 30, isUnlimited: true },
  ])
  await db.insert(schema.scheduleSlot).values({
    id: "slot", className: "Studio 57", dayOfWeek: day.getDay(), startTime: "18:00", endTime: "19:00", capacity: 10,
  })
  return { raw, db, day, dateStr: toLocalDateStr(day) }
}

async function addSub(db: AnyDb, values: {
  id: string; userId: string; planId: string; classesRemaining: number | null
  endInDays: number; isUnlimited?: boolean
}) {
  await db.insert(schema.subscription).values({
    id: values.id,
    userId: values.userId,
    planId: values.planId,
    status: "active",
    startDate: new Date(Date.now() - 10 * DAY),
    endDate: new Date(Date.now() + values.endInDays * DAY),
    classesRemaining: values.classesRemaining,
    isUnlimited: values.isUnlimited ?? false,
  })
}

async function sub(db: AnyDb, id: string) {
  const [row] = await db.select().from(schema.subscription).where(eq(schema.subscription.id, id))
  return row
}

async function activeSubs(db: AnyDb, userId: string) {
  return db.select().from(schema.subscription)
    .where(and(eq(schema.subscription.userId, userId), eq(schema.subscription.status, "active")))
}

test("Sin plan: se abre un paquete Cortesía de $0 por 30 días, queda registro y aviso", async () => {
  const f = await fixture()
  try {
    const result = await grantCourtesyClasses(f.db, { userId: "paty", classes: 2, reason: "Clase cancelada por lluvia", actor })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.appliedTo, "paquete")

    const subs = await activeSubs(f.db, "paty")
    assert.equal(subs.length, 1)
    assert.equal(subs[0].planId, COURTESY_PLAN_ID)
    assert.equal(subs[0].classesRemaining, 2)
    assert.equal(subs[0].paidAmount, 0)
    const days = (subs[0].endDate.getTime() - Date.now()) / DAY
    assert.ok(days > 27 && days < 32, `vence en ~30 días (${days})`)

    const [plan] = await f.db.select().from(schema.plan).where(eq(schema.plan.id, COURTESY_PLAN_ID))
    assert.equal(plan.isActive, false, "el paquete no se vende")
    assert.equal(plan.priceMxn, 0)

    const payments = await f.db.select().from(schema.payment).where(eq(schema.payment.userId, "paty"))
    assert.equal(payments.length, 0, "una cortesía no genera cobro")

    const [log] = await f.db.select().from(schema.classCourtesy)
    assert.equal(log.classes, 2)
    assert.equal(log.grantedByName, "Coach Lucía")
    assert.equal(log.subscriptionId, subs[0].id)

    const notes = await f.db.select().from(schema.notification).where(eq(schema.notification.userId, "paty"))
    assert.equal(notes.length, 1)

    const bookable = await checkBookableSubscriptionForUser(f.db, "paty", f.day)
    assert.equal(bookable.ok, true, "con la cortesía ya puede reservar")
  } finally { f.raw.close() }
})

test("Con plan vigente se suman al plan; con ilimitado se rechaza; una cortesía vigente se alarga", async () => {
  const f = await fixture()
  try {
    await addSub(f.db, { id: "s-ana", userId: "ana", planId: "pack", classesRemaining: 3, endInDays: 5 })
    const toPlan = await grantCourtesyClasses(f.db, { userId: "ana", classes: 1, reason: "Disculpa", actor })
    assert.equal(toPlan.ok && toPlan.appliedTo, "plan")
    assert.equal((await sub(f.db, "s-ana")).classesRemaining, 4)

    await addSub(f.db, { id: "s-paty", userId: "paty", planId: "ilimitado", classesRemaining: null, endInDays: 5, isUnlimited: true })
    const unlimited = await grantCourtesyClasses(f.db, { userId: "paty", classes: 1, reason: "Disculpa", actor })
    assert.equal(unlimited.ok, false)

    const invalid = await grantCourtesyClasses(f.db, { userId: "ana", classes: 0, reason: "x", actor })
    assert.equal(invalid.ok, false)
  } finally { f.raw.close() }

  const g = await fixture()
  try {
    await grantCourtesyClasses(g.db, { userId: "paty", classes: 1, reason: "Primera", actor })
    const [courtesy] = await activeSubs(g.db, "paty")
    // Simula que le quedaban 3 días.
    await g.db.update(schema.subscription).set({ endDate: new Date(Date.now() + 3 * DAY) })
      .where(eq(schema.subscription.id, courtesy.id))
    const again = await grantCourtesyClasses(g.db, { userId: "paty", classes: 2, reason: "Segunda", actor })
    assert.equal(again.ok && again.appliedTo, "paquete")
    const after = await sub(g.db, courtesy.id)
    assert.equal(after.classesRemaining, 3)
    assert.ok(after.endDate.getTime() - Date.now() > 27 * DAY, "la vigencia se alarga a 30 días")
    assert.equal((await activeSubs(g.db, "paty")).length, 1, "no abre un segundo paquete")
  } finally { g.raw.close() }
})

test("Una cortesía vencida ya no se reserva y no pasa al plan siguiente; una vigente sí pasa", async () => {
  const f = await fixture()
  try {
    await ensureCourtesyPlan(f.db)
    await addSub(f.db, { id: "c-old", userId: "paty", planId: COURTESY_PLAN_ID, classesRemaining: 2, endInDays: -2 })
    const bookable = await checkBookableSubscriptionForUser(f.db, "paty", f.day)
    assert.equal(bookable.ok, false)
    assert.match(bookable.ok ? "" : bookable.message, /cortesía vencieron/)

    const assigned = await applyUserPlan(f.db, { userId: "paty", planId: "pack", actor: "admin" })
    assert.equal(assigned.ok, true)
    const [current] = await activeSubs(f.db, "paty")
    assert.equal(current.planId, "pack")
    assert.equal(current.classesRemaining, 8, "las 2 vencidas no pasan")
  } finally { f.raw.close() }

  const g = await fixture()
  try {
    await grantCourtesyClasses(g.db, { userId: "paty", classes: 2, reason: "Lluvia", actor })
    const assigned = await applyUserPlan(g.db, { userId: "paty", planId: "pack", actor: "admin" })
    assert.equal(assigned.ok, true)
    const subs = await activeSubs(g.db, "paty")
    assert.equal(subs.length, 1)
    assert.equal(subs[0].classesRemaining, 10, "8 del paquete + 2 de cortesía")
  } finally { g.raw.close() }
})

test("La cortesía vigente no le impide a la alumna pedir un plan, y sus clases pasan a él", async () => {
  const f = await fixture()
  try {
    await f.db.update(schema.plan).set({ isPublic: true })
    await grantCourtesyClasses(f.db, { userId: "ana", classes: 1, reason: "Lluvia", actor })
    const state = await getPlanRequestState(f.db, "ana")
    assert.equal(state.current, null)
    assert.equal(state.courtesy?.classesLeft, 1)

    const requested = await requestPlan(f.db, { userId: "ana", planId: "pack" })
    assert.equal(requested.ok, true)
    const subs = await activeSubs(f.db, "ana")
    assert.equal(subs.length, 1)
    assert.equal(subs[0].planId, "pack")
    assert.equal(subs[0].classesRemaining, 9)
  } finally { f.raw.close() }
})

test("Cancelar la clase por el estudio cancela todas las reservas y compensa a cada una", async () => {
  const f = await fixture()
  try {
    await f.db.insert(schema.user).values([
      { id: "muestra", name: "Mia muestra", cognitoId: "sub-mia", email: "mia@example.test", role: "alumno", trialClassUsedAt: new Date() },
      { id: "suelta", name: "Sol suelta", cognitoId: "sub-sol", email: "sol@example.test", role: "alumno" },
      { id: "pagada", name: "Pau pagada", cognitoId: "sub-pau", email: "pau@example.test", role: "alumno" },
      { id: "vino", name: "Vale vino", cognitoId: "sub-vale", email: "vale@example.test", role: "alumno" },
    ])
    await addSub(f.db, { id: "s-ana", userId: "ana", planId: "pack", classesRemaining: 3, endInDays: 20 })
    await addSub(f.db, { id: "s-paty", userId: "paty", planId: "pack", classesRemaining: 0, endInDays: 20 })
    await addSub(f.db, { id: "s-vale", userId: "vino", planId: "pack", classesRemaining: 5, endInDays: 20 })

    const booking = (id: string, userId: string, extra: Partial<typeof schema.booking.$inferInsert> = {}) => ({
      id, userId, scheduleSlotId: "slot", bookingDate: f.day, status: "confirmed", ...extra,
    })
    await f.db.insert(schema.booking).values([
      booking("b-ana", "ana", { takenAt: new Date() }),
      booking("b-paty", "paty"),
      booking("b-mia", "muestra", { trialClass: true }),
      booking("b-sol", "suelta"),
      booking("b-pau", "pagada"),
      booking("b-vale", "vino", { attended: true }),
    ])
    await f.db.insert(schema.payment).values([
      { id: "p-sol", userId: "suelta", bookingId: "b-sol", amount: 200, status: "pending" },
      { id: "p-pau", userId: "pagada", bookingId: "b-pau", amount: 200, status: "succeeded" },
    ])

    const result = await cancelClassByStudio(f.db, { scheduleSlotId: "slot", dateStr: f.dateStr, reason: "Lluvia", actor })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.summary, {
      cancelled: 5, restoredToPlan: 2, trialRestored: 1, chargesVoided: 1, courtesies: 1, unchanged: 0, skippedAttended: 1,
    })

    assert.equal((await sub(f.db, "s-ana")).classesRemaining, 4, "regresa aunque la hubiera marcado como tomada")
    assert.equal((await sub(f.db, "s-paty")).classesRemaining, 1, "sin cuenta igual que con cuenta")
    assert.equal((await sub(f.db, "s-vale")).classesRemaining, 5, "con asistencia no se toca")
    const [mia] = await f.db.select().from(schema.user).where(eq(schema.user.id, "muestra"))
    assert.equal(mia.trialClassUsedAt, null)
    const [sol] = await f.db.select().from(schema.payment).where(eq(schema.payment.id, "p-sol"))
    assert.equal(sol.status, "cancelled")
    const pauSubs = await activeSubs(f.db, "pagada")
    assert.equal(pauSubs[0]?.planId, COURTESY_PLAN_ID, "la que ya pagó recibe una cortesía")
    const [log] = await f.db.select().from(schema.classCourtesy).where(eq(schema.classCourtesy.userId, "pagada"))
    assert.equal(log.source, "clase_cancelada")
    assert.equal(log.bookingId, "b-pau")

    const [vale] = await f.db.select().from(schema.booking).where(eq(schema.booking.id, "b-vale"))
    assert.equal(vale.status, "confirmed")
    const cancelled = await f.db.select().from(schema.booking).where(eq(schema.booking.status, "cancelled"))
    assert.equal(cancelled.length, 5)
    assert.match(cancelled[0].notes ?? "", /Lluvia/)

    const [exception] = await f.db.select().from(schema.scheduleSlotException)
    assert.equal(exception.reason, "Lluvia")
    const notes = await f.db.select().from(schema.notification).where(eq(schema.notification.type, "class_cancelled_by_studio"))
    assert.equal(notes.length, 5, "un aviso por alumna, sin avisos duplicados de la cortesía")

    const again = await cancelClassByStudio(f.db, { scheduleSlotId: "slot", dateStr: f.dateStr, reason: "Lluvia", actor })
    assert.equal(again.ok && again.summary.cancelled, 0, "repetirla no regresa clases dos veces")
    assert.equal((await sub(f.db, "s-ana")).classesRemaining, 4)
  } finally { f.raw.close() }
})

test("Cancelar por el estudio: motivo obligatorio, fecha del día correcto y hasta 7 días atrás", async () => {
  const f = await fixture()
  try {
    const noReason = await cancelClassByStudio(f.db, { scheduleSlotId: "slot", dateStr: f.dateStr, reason: " ", actor })
    assert.equal(noReason.ok, false)
    const wrongDay = new Date(f.day)
    wrongDay.setDate(wrongDay.getDate() + 1)
    const mismatch = await cancelClassByStudio(f.db, { scheduleSlotId: "slot", dateStr: toLocalDateStr(wrongDay), reason: "Lluvia", actor })
    assert.equal(mismatch.ok, false)

    const now = new Date("2026-11-28T10:00:00")
    assert.equal(isWithinStudioCancelWindow("2026-11-27", now), true, "ayer sí")
    assert.equal(isWithinStudioCancelWindow("2026-11-21", now), true)
    assert.equal(isWithinStudioCancelWindow("2026-11-20", now), false)
  } finally { f.raw.close() }
})

test("Al liberar su lugar, la clase regresa al plan con el que reserva", async () => {
  const f = await fixture()
  try {
    // Plan vencido sin clases y cortesía vigente: la clase debe volver a la cortesía.
    await addSub(f.db, { id: "s-old", userId: "ana", planId: "pack", classesRemaining: 0, endInDays: -5 })
    await grantCourtesyClasses(f.db, { userId: "ana", classes: 1, reason: "Lluvia", actor })
    const courtesy = (await activeSubs(f.db, "ana")).find((s) => s.planId === COURTESY_PLAN_ID)!
    await f.db.update(schema.subscription).set({ classesRemaining: 0 }).where(eq(schema.subscription.id, courtesy.id))
    await f.db.insert(schema.booking).values({
      id: "b1", userId: "ana", scheduleSlotId: "slot", bookingDate: f.day, status: "confirmed",
    })
    const result = await cancelBookingById(f.db, "b1", { bypassPolicy: true })
    assert.equal(result.ok, true)
    assert.equal((await sub(f.db, courtesy.id)).classesRemaining, 1)
    assert.equal((await sub(f.db, "s-old")).classesRemaining, 0)
  } finally { f.raw.close() }
})

test("Permisos: root y admin siempre; el coach por defecto sí y el admin se lo puede quitar", () => {
  const legacy = parseNavPermissionsJson(JSON.stringify({ reservas: { root: true, admin: true, coach: true, alumno: true } }))
  assert.equal(isStaffActionAllowed(legacy, STAFF_ACTION_CANCEL_CLASS, "coach"), true)
  assert.equal(isStaffActionAllowed(legacy, STAFF_ACTION_COURTESY, "coach"), true)
  assert.equal(isStaffActionAllowed(legacy, STAFF_ACTION_COURTESY, "alumno"), false)

  const submitted = { ...legacy, [STAFF_ACTION_COURTESY]: { root: false, admin: false, coach: false, alumno: true } }
  const merged = mergeEditableNavPermissions(legacy, submitted, ["coach", "alumno"])
  assert.equal(isStaffActionAllowed(merged, STAFF_ACTION_COURTESY, "coach"), false, "el admin se lo quitó")
  assert.equal(merged[STAFF_ACTION_COURTESY].alumno, false, "la alumna nunca")
  assert.equal(isStaffActionAllowed(merged, STAFF_ACTION_COURTESY, "admin"), true)
  assert.equal(isStaffActionAllowed(merged, STAFF_ACTION_COURTESY, "root"), true)
  assert.equal(isStaffActionAllowed(merged, STAFF_ACTION_CANCEL_CLASS, "coach"), true)

  const reparsed = parseNavPermissionsJson(JSON.stringify(merged))
  assert.equal(isStaffActionAllowed(reparsed, STAFF_ACTION_COURTESY, "coach"), false, "se guarda")
})
