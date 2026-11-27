import assert from "node:assert/strict"
import { test } from "node:test"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { getTableConfig } from "drizzle-orm/sqlite-core"
import { eq } from "drizzle-orm"
import type { AnyDb } from "../lib/db"
import * as schema from "../lib/db/schema.sqlite"
import {
  createGuestAlumno,
  deleteGuestAlumno,
  listGuestAlumnos,
  mergeGuestIntoAccount,
  updateGuestAlumno,
} from "../lib/guest-alumnos"
import { bookClassForAlumno, loadStaffBookingDay } from "../lib/staff-booking"
import { toLocalDateStr } from "../lib/booking-slot-options"

// DB_DRIVER=sqlite node --import tsx --test scripts/guest-alumnos.test.ts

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
    schema.studioPolicy, schema.saleItem, schema.studioEvent,
  ]) {
    const config = getTableConfig(table)
    raw.exec(`CREATE TABLE "${config.name}" (${config.columns.map((c) =>
      `"${c.name}" ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}${c.isUnique ? " UNIQUE" : ""}`).join(", ")})`)
  }
  const db = drizzle(raw) as AnyDb
  const day = futureClassDay()
  await db.insert(schema.user).values({
    id: "cuenta", name: "Ana con cuenta", email: "ana@example.test", cognitoId: "sub-ana", role: "alumno",
  })
  await db.insert(schema.plan).values([
    { id: "plan-individual", name: "Clase individual", priceMxn: 200, totalClasses: 1, planType: "class_pack", daysPerWeek: 0, durationDays: 1 },
    { id: "pack", name: "Paquete 8", priceMxn: 1200, totalClasses: 8, planType: "class_pack", daysPerWeek: 2, durationDays: 30 },
  ])
  await db.insert(schema.scheduleSlot).values({
    id: "slot", className: "Studio 57", dayOfWeek: day.getDay(), startTime: "18:00", endTime: "19:00", capacity: 10,
  })
  return { raw, db, day, dateStr: toLocalDateStr(day) }
}

const guestInput = (overrides: Partial<{ name: string; email: string | null; phone: string | null }> = {}) => ({
  name: "Paty sin cuenta",
  phone: "5512345678",
  email: null,
  birthdate: null,
  notes: null,
  ...overrides,
})

test("Una persona sin cuenta se da de alta sin correo ni Cognito, y el correo no se repite", async () => {
  const f = await fixture()
  try {
    const created = await createGuestAlumno(f.db, guestInput())
    assert.equal(created.ok, true)
    const second = await createGuestAlumno(f.db, guestInput({ name: "Otra", email: null }))
    assert.equal(second.ok, true, "varias sin correo conviven")

    const [row] = await f.db.select().from(schema.user).where(eq(schema.user.name, "Paty sin cuenta"))
    assert.equal(row.cognitoId, null)
    assert.equal(row.email, null)
    assert.equal(row.role, "alumno")

    const withAccountEmail = await createGuestAlumno(f.db, guestInput({ name: "X", email: "ANA@example.test" }))
    assert.equal(withAccountEmail.ok, false, "el correo de una cuenta no se reusa")

    if (!created.ok) return
    assert.equal((await updateGuestAlumno(f.db, created.id, { ...guestInput(), email: "paty@example.test" })).ok, true)
    const dup = await createGuestAlumno(f.db, guestInput({ name: "Y", email: "paty@example.test" }))
    assert.equal(dup.ok, false)
    assert.equal((await updateGuestAlumno(f.db, "cuenta", guestInput())).ok, false, "una cuenta no se edita aquí")
  } finally { f.raw.close() }
})

test("El staff le aparta una clase: sin plan queda adeudo o usa su clase muestra", async () => {
  const f = await fixture()
  try {
    const guest = await createGuestAlumno(f.db, guestInput())
    assert.equal(guest.ok, true)
    if (!guest.ok) return

    const dayInfo = await loadStaffBookingDay(f.db, { userId: guest.id, dateStr: f.dateStr })
    assert.equal(dayInfo.ok, true)
    if (dayInfo.ok) {
      assert.equal(dayInfo.slots.length, 1)
      assert.equal(dayInfo.slots[0].closedReason, null)
      assert.equal(dayInfo.coverage.kind, "charge")
      if (dayInfo.coverage.kind === "charge") {
        assert.equal(dayInfo.coverage.priceMxn, 200)
        assert.equal(dayInfo.coverage.trialAvailable, true)
      }
    }

    const charged = await bookClassForAlumno(f.db, {
      userId: guest.id, scheduleSlotId: "slot", dateStr: f.dateStr, useTrialClass: false,
    })
    assert.equal(charged.ok, true)
    if (charged.ok) assert.equal(charged.pendingAmount, 200)
    const payments = await f.db.select().from(schema.payment).where(eq(schema.payment.userId, guest.id))
    assert.equal(payments.length, 1)
    assert.equal(payments[0].status, "pending")
    assert.ok(payments[0].bookingId != null)

    const again = await bookClassForAlumno(f.db, {
      userId: guest.id, scheduleSlotId: "slot", dateStr: f.dateStr, useTrialClass: false,
    })
    assert.equal(again.ok, false, "no se aparta dos veces la misma clase")

    const other = await createGuestAlumno(f.db, guestInput({ name: "Lucía" }))
    if (!other.ok) return
    const trial = await bookClassForAlumno(f.db, {
      userId: other.id, scheduleSlotId: "slot", dateStr: f.dateStr, useTrialClass: true,
    })
    assert.equal(trial.ok, true)
    if (trial.ok) assert.equal(trial.trialRedeemed, true)
    assert.equal((await f.db.select().from(schema.payment).where(eq(schema.payment.userId, other.id))).length, 0)

    const listed = await listGuestAlumnos(f.db)
    const paty = listed.find((g) => g.id === guest.id)
    assert.equal(paty?.upcoming.length, 1)
    assert.equal(paty?.pendingAmount, 200)
    assert.equal(listed.find((g) => g.id === other.id)?.trialAvailable, false)
    assert.equal(listed.some((g) => g.id === "cuenta"), false, "las cuentas no aparecen")
  } finally { f.raw.close() }
})

test("Vincular pasa reservas, planes y pagos a la cuenta y borra la fila sin cuenta", async () => {
  const f = await fixture()
  try {
    const guest = await createGuestAlumno(f.db, { ...guestInput(), notes: "Prefiere la tarde" })
    if (!guest.ok) throw new Error(guest.error)
    await bookClassForAlumno(f.db, { userId: guest.id, scheduleSlotId: "slot", dateStr: f.dateStr, useTrialClass: true })
    await f.db.insert(schema.payment).values({ id: "pagado", userId: guest.id, amount: 1200, status: "succeeded" })

    const merged = await mergeGuestIntoAccount(f.db, { guestId: guest.id, accountId: "cuenta", actor: "Coach" })
    assert.deepEqual(merged, { ok: true, accountName: "Ana con cuenta" })

    assert.equal((await f.db.select().from(schema.user).where(eq(schema.user.id, guest.id))).length, 0)
    const bookings = await f.db.select().from(schema.booking)
    assert.equal(bookings.length, 1)
    assert.equal(bookings[0].userId, "cuenta")
    const payments = await f.db.select().from(schema.payment)
    assert.deepEqual(payments.map((p) => p.userId), ["cuenta"])
    const [account] = await f.db.select().from(schema.user).where(eq(schema.user.id, "cuenta"))
    assert.ok(account.trialClassUsedAt != null, "la clase muestra usada viaja con ella")
    assert.equal(account.phone, "5512345678")
    assert.equal(account.notes, "Prefiere la tarde")
  } finally { f.raw.close() }
})

test("No se vincula si las dos tienen la misma clase apartada; no se borra a quien ya pagó", async () => {
  const f = await fixture()
  try {
    const guest = await createGuestAlumno(f.db, guestInput())
    if (!guest.ok) throw new Error(guest.error)
    await bookClassForAlumno(f.db, { userId: guest.id, scheduleSlotId: "slot", dateStr: f.dateStr, useTrialClass: true })
    await bookClassForAlumno(f.db, { userId: "cuenta", scheduleSlotId: "slot", dateStr: f.dateStr, useTrialClass: true })

    const merged = await mergeGuestIntoAccount(f.db, { guestId: guest.id, accountId: "cuenta", actor: "Coach" })
    assert.equal(merged.ok, false)
    // Nada se movió.
    const bookings = await f.db.select().from(schema.booking).where(eq(schema.booking.userId, guest.id))
    assert.equal(bookings.length, 1)

    await f.db.insert(schema.payment).values({ id: "pagado", userId: guest.id, amount: 200, status: "succeeded" })
    assert.equal((await deleteGuestAlumno(f.db, guest.id)).ok, false)
    assert.equal((await deleteGuestAlumno(f.db, "cuenta")).ok, false, "una cuenta no se borra desde aquí")
  } finally { f.raw.close() }
})
