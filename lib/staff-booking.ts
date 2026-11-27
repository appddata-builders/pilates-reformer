import { and, asc, eq, gte, lte } from "drizzle-orm"
import type { AnyDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { dateRangeForDay, filterSlotsForBookingDate, formatSlotLabel } from "@/lib/booking-slot-options"
import { createBookingForUser, checkBookableSubscriptionForUser } from "@/lib/booking-service"
import { classEndFromBooking, evaluateBookingAllowed, loadStudioCancellationPolicy } from "@/lib/cancellation-policy"
import { getIndividualClassPlan, hasUsedTrialClass, settleUncoveredBooking } from "@/lib/class-charge"
import { listDisabledSlotDateKeys } from "@/lib/slot-exceptions"

/**
 * El staff aparta una clase por una alumn@ -sobre todo por quien todavía no
 * tiene cuenta-. Pasa por createBookingForUser, así que el cupo, la edad, la
 * ventana de reserva y el plan se revisan igual que cuando reserva ella; lo
 * que ningún plan cubre se resuelve con settleUncoveredBooking, la misma regla
 * de /agendar.
 */

export type StaffBookingSlot = {
  id: string
  label: string
  capacity: number
  booked: number
  /** Ya tiene un lugar en esta clase. */
  mine: boolean
  /** Por qué ya no se puede apartar; null si se puede. */
  closedReason: string | null
}

export type StaffBookingCoverage =
  | { kind: "plan"; planWarning?: string; overWeeklySuggestion?: { limit: number; usedThisWeek: number } }
  | { kind: "charge"; priceMxn: number | null; planName: string | null; trialAvailable: boolean; reason: string }

export type StaffBookingDay =
  | { ok: true; slots: StaffBookingSlot[]; coverage: StaffBookingCoverage }
  | { ok: false; error: string }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

async function findBookableAlumno(db: AnyDb, userId: string) {
  const [row] = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      birthdate: schema.user.birthdate,
      role: schema.user.role,
      enabled: schema.user.enabled,
    })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1)
  if (row == null || row.role !== "alumno") return { ok: false as const, error: "Sólo se apartan clases de alumn@s" }
  if (row.enabled === false) return { ok: false as const, error: "Esta persona está inhabilitada" }
  return { ok: true as const, alumno: row }
}

/** Clases de una fecha con su cupo y cómo se cubriría la reserva. */
export async function loadStaffBookingDay(
  db: AnyDb,
  params: { userId: string; dateStr: string },
): Promise<StaffBookingDay> {
  if (!DATE_RE.test(params.dateStr)) return { ok: false, error: "Fecha inválida" }
  const found = await findBookableAlumno(db, params.userId)
  if (!found.ok) return found

  const slotRows = await db
    .select({
      id: schema.scheduleSlot.id,
      dayOfWeek: schema.scheduleSlot.dayOfWeek,
      startTime: schema.scheduleSlot.startTime,
      endTime: schema.scheduleSlot.endTime,
      className: schema.scheduleSlot.className,
      capacity: schema.scheduleSlot.capacity,
    })
    .from(schema.scheduleSlot)
    .where(eq(schema.scheduleSlot.isActive, true))
    .orderBy(asc(schema.scheduleSlot.startTime))

  const { start, end } = dateRangeForDay(params.dateStr)
  const [disabledKeys, bookings, policy] = await Promise.all([
    listDisabledSlotDateKeys(db, start, end),
    db
      .select({ slotId: schema.booking.scheduleSlotId, userId: schema.booking.userId })
      .from(schema.booking)
      .where(
        and(
          eq(schema.booking.status, "confirmed"),
          gte(schema.booking.bookingDate, start),
          lte(schema.booking.bookingDate, end),
        ),
      ),
    loadStudioCancellationPolicy(db),
  ])

  const bookingDate = new Date(`${params.dateStr}T12:00:00`)
  const now = new Date()
  const slots = filterSlotsForBookingDate(slotRows, params.dateStr, disabledKeys).map((slot) => {
    const booked = bookings.filter((b) => b.slotId === slot.id).length
    const mine = bookings.some((b) => b.slotId === slot.id && b.userId === params.userId)
    const timing = evaluateBookingAllowed(
      now,
      classEndFromBooking(bookingDate, slot.startTime, slot.endTime),
      policy,
    )
    return {
      id: slot.id,
      label: formatSlotLabel(slot),
      capacity: slot.capacity,
      booked,
      mine,
      closedReason: mine
        ? "Ya tiene lugar en esta clase"
        : !timing.ok
          ? timing.message
          : booked >= slot.capacity
            ? "Clase llena"
            : null,
    }
  })

  const sub = await checkBookableSubscriptionForUser(db, params.userId, bookingDate)
  if (sub.ok) {
    return {
      ok: true,
      slots,
      coverage: {
        kind: "plan",
        planWarning: sub.warning,
        overWeeklySuggestion: sub.overWeeklySuggestion,
      },
    }
  }

  const [individual, trialUsed] = await Promise.all([
    getIndividualClassPlan(db),
    hasUsedTrialClass(db, params.userId),
  ])
  return {
    ok: true,
    slots,
    coverage: {
      kind: "charge",
      priceMxn: individual?.priceMxn ?? null,
      planName: individual?.name ?? null,
      trialAvailable: !trialUsed,
      reason: sub.message,
    },
  }
}

export type StaffBookingResult =
  | {
      ok: true
      message: string
      pendingAmount?: number
      trialRedeemed: boolean
      chargeFailed: boolean
    }
  | { ok: false; error: string }

export async function bookClassForAlumno(
  db: AnyDb,
  params: { userId: string; scheduleSlotId: string; dateStr: string; useTrialClass: boolean },
): Promise<StaffBookingResult> {
  if (!DATE_RE.test(params.dateStr)) return { ok: false, error: "Fecha inválida" }
  const found = await findBookableAlumno(db, params.userId)
  if (!found.ok) return found

  const bookingDate = new Date(`${params.dateStr}T12:00:00`)
  const result = await createBookingForUser(db, {
    userId: params.userId,
    scheduleSlotId: params.scheduleSlotId,
    bookingDate,
    birthdate: found.alumno.birthdate,
  })
  if (!result.ok) return { ok: false, error: result.message }

  const outcome = result.coveredByPlan
    ? { trialRedeemed: false, chargeFailed: false, pendingAmount: undefined }
    : await settleUncoveredBooking(db, {
        userId: params.userId,
        userName: result.userName,
        bookingId: result.bookingId,
        scheduleSlotId: params.scheduleSlotId,
        bookingDate,
        useTrialClass: params.useTrialClass,
      })

  const fmt = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", maximumFractionDigits: 0 })
  const message = result.coveredByPlan
    ? `Listo: ${result.userName} tiene su lugar y la clase se descontó de su plan.`
    : outcome.trialRedeemed
      ? `Listo: ${result.userName} tiene su lugar con su clase muestra, sin costo.`
      : outcome.pendingAmount != null
        ? `Listo: ${result.userName} tiene su lugar. Quedó un adeudo de ${fmt.format(outcome.pendingAmount)}; pídele su comprobante.`
        : `Listo: ${result.userName} tiene su lugar, pero no hay precio de clase individual configurado: cóbrala a mano.`

  return { ok: true, message, ...outcome }
}
