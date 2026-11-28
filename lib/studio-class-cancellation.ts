import type { AnyDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { and, asc, eq, gte, isNull, lte, ne } from "drizzle-orm"
import { withResultTransaction } from "@/lib/db/async-transaction"
import { createNotification } from "@/lib/notifications"
import {
  bookingDateAtNoon,
  dateRangeForDay,
  formatBookingDateEs,
  toLocalDateStr,
} from "@/lib/booking-slot-options"
import { formatTime12h } from "@/lib/time-utils"
import {
  courtesyGrantSentence,
  grantCourtesyClassesLocked,
  returnClassToPlan,
  type CourtesyActor,
} from "@/lib/courtesy"

/**
 * Cuántos días hacia atrás se puede cancelar una clase. Sirve para arreglar una
 * que se suspendió y nadie canceló a tiempo; más atrás ya es cosa de revisar
 * caso por caso.
 */
export const STUDIO_CANCEL_LOOKBACK_DAYS = 7

export type StudioCancelSummary = {
  /** Reservas que se cancelaron. */
  cancelled: number
  /** La clase regresó a su plan. */
  restoredToPlan: number
  /** Era su clase muestra y quedó disponible otra vez. */
  trialRestored: number
  /** Era una clase suelta sin pagar: se anuló el cobro. */
  chargesVoided: number
  /** Ya la había pagado, o no había plan donde regresarla: se le dio una cortesía. */
  courtesies: number
  /** Plan ilimitado o sin nada que regresar. */
  unchanged: number
  /** Ya tenían asistencia registrada y no se tocaron. */
  skippedAttended: number
}

export type StudioCancelResult =
  | { ok: true; summary: StudioCancelSummary; className: string; dateStr: string }
  | { ok: false; error: string }

/** La fecha todavía se puede cancelar: hoy, futura o de los últimos 7 días. */
export function isWithinStudioCancelWindow(dateStr: string, now: Date = new Date()): boolean {
  const oldest = new Date(now)
  oldest.setDate(oldest.getDate() - STUDIO_CANCEL_LOOKBACK_DAYS)
  return dateStr >= toLocalDateStr(oldest)
}

export function validateStudioCancelReason(reason: string): string | null {
  const trimmed = reason.trim()
  if (trimmed.length < 3) return "Escribe el motivo (por ejemplo: «Lluvia»)"
  if (trimmed.length > 200) return "El motivo es muy largo (máximo 200 caracteres)"
  return null
}

function formatMxn(amount: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(amount)
}

/**
 * El estudio cancela una clase en una fecha (lluvia, falta de coach…). A
 * diferencia de que la alumna libere su lugar, aquí no cuenta la anticipación:
 * la clase no se dio por el estudio, así que nadie la pierde.
 *
 * - La fecha queda "No disponible" con el motivo, y ya no se puede reservar.
 * - Cada reserva confirmada se cancela y se compensa:
 *   plan → la clase regresa a su plan; clase muestra → vuelve a estar
 *   disponible; clase suelta sin pagar → se anula el cobro; clase suelta ya
 *   pagada, o un plan que ya no existe o una cortesía vencida → 1 clase de
 *   cortesía (30 días).
 * - Cada alumna recibe un aviso en su panel.
 * - Las reservas con asistencia registrada no se tocan: esa clase sí se dio.
 *
 * Todo va en una transacción: si algo falla no queda la mitad cancelada.
 */
export async function cancelClassByStudio(
  db: AnyDb,
  params: {
    scheduleSlotId: string
    dateStr: string
    reason: string
    actor: CourtesyActor
    now?: Date
  },
): Promise<StudioCancelResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.dateStr)) return { ok: false, error: "Fecha inválida" }
  const invalidReason = validateStudioCancelReason(params.reason)
  if (invalidReason != null) return { ok: false, error: invalidReason }
  const now = params.now ?? new Date()
  if (!isWithinStudioCancelWindow(params.dateStr, now)) {
    return {
      ok: false,
      error: `Sólo se pueden cancelar clases de los últimos ${STUDIO_CANCEL_LOOKBACK_DAYS} días. Para una más antigua, ajusta a cada alumna con una cortesía.`,
    }
  }
  const reason = params.reason.trim()

  return withResultTransaction(db, async (tx): Promise<StudioCancelResult> => {
    const [slot] = await tx
      .select({
        id: schema.scheduleSlot.id,
        className: schema.scheduleSlot.className,
        dayOfWeek: schema.scheduleSlot.dayOfWeek,
        startTime: schema.scheduleSlot.startTime,
      })
      .from(schema.scheduleSlot)
      .where(eq(schema.scheduleSlot.id, params.scheduleSlotId))
      .limit(1)
    if (slot == null) return { ok: false, error: "Horario no encontrado" }
    if (bookingDateAtNoon(params.dateStr).getDay() !== slot.dayOfWeek) {
      return { ok: false, error: "La fecha no coincide con el día de esta clase" }
    }

    // La fecha deja de estar disponible, con el motivo a la vista del staff.
    const { start, end } = dateRangeForDay(params.dateStr)
    const [exception] = await tx
      .select({ id: schema.scheduleSlotException.id })
      .from(schema.scheduleSlotException)
      .where(
        and(
          eq(schema.scheduleSlotException.scheduleSlotId, slot.id),
          gte(schema.scheduleSlotException.exceptionDate, start),
          lte(schema.scheduleSlotException.exceptionDate, end),
        ),
      )
      .limit(1)
    if (exception == null) {
      await tx.insert(schema.scheduleSlotException).values({
        id: crypto.randomUUID(),
        scheduleSlotId: slot.id,
        exceptionDate: bookingDateAtNoon(params.dateStr),
        reason,
      })
    } else {
      await tx
        .update(schema.scheduleSlotException)
        .set({ reason })
        .where(eq(schema.scheduleSlotException.id, exception.id))
    }

    const bookings = await tx
      .select({
        id: schema.booking.id,
        userId: schema.booking.userId,
        attended: schema.booking.attended,
        trialClass: schema.booking.trialClass,
        notes: schema.booking.notes,
        userName: schema.user.name,
      })
      .from(schema.booking)
      .innerJoin(schema.user, eq(schema.booking.userId, schema.user.id))
      .where(
        and(
          eq(schema.booking.scheduleSlotId, slot.id),
          eq(schema.booking.status, "confirmed"),
          gte(schema.booking.bookingDate, start),
          lte(schema.booking.bookingDate, end),
        ),
      )
      .orderBy(asc(schema.user.name))

    const summary: StudioCancelSummary = {
      cancelled: 0,
      restoredToPlan: 0,
      trialRestored: 0,
      chargesVoided: 0,
      courtesies: 0,
      unchanged: 0,
      skippedAttended: 0,
    }
    const whenLabel = `${formatBookingDateEs(params.dateStr)} a las ${formatTime12h(slot.startTime)}`
    const cancelNote = `Cancelada por el estudio (${params.actor.name || "staff"}): ${reason}`

    for (const booking of bookings) {
      if (booking.attended != null) {
        summary.skippedAttended++
        continue
      }

      const cancelled = await tx
        .update(schema.booking)
        .set({
          status: "cancelled",
          cancelledAt: now,
          notes: booking.notes?.trim() ? `${booking.notes.trim()}\n${cancelNote}` : cancelNote,
        })
        .where(and(eq(schema.booking.id, booking.id), eq(schema.booking.status, "confirmed")))
        .returning({ id: schema.booking.id })
      if (cancelled.length === 0) continue
      summary.cancelled++

      const giveCourtesy = async (): Promise<string | null> => {
        const granted = await grantCourtesyClassesLocked(tx, {
          userId: booking.userId,
          classes: 1,
          // Cabe en el tope de 200 del motivo aunque el de la cancelación sea largo.
          reason: `Clase cancelada el ${formatBookingDateEs(params.dateStr)}: ${reason}`.slice(0, 200),
          actor: params.actor,
          source: "clase_cancelada",
          bookingId: booking.id,
          notify: false,
          now,
        })
        if (!granted.ok) return null
        summary.courtesies++
        return `Te dimos 1 clase de cortesía. ${courtesyGrantSentence(granted)}`
      }

      let compensation: string | null = null
      if (booking.trialClass === true) {
        await tx
          .update(schema.user)
          .set({ trialClassUsedAt: null })
          .where(eq(schema.user.id, booking.userId))
        summary.trialRestored++
        compensation = "Tu clase muestra sigue disponible para otra fecha."
      } else {
        // Una clase suelta trae su propio cobro, sin plan de por medio.
        const charges = await tx
          .select({ id: schema.payment.id, amount: schema.payment.amount, status: schema.payment.status })
          .from(schema.payment)
          .where(
            and(
              eq(schema.payment.bookingId, booking.id),
              isNull(schema.payment.subscriptionId),
              eq(schema.payment.isNegative, false),
              ne(schema.payment.status, "cancelled"),
            ),
          )

        if (charges.length > 0) {
          const pending = charges.filter((c) => c.status === "pending")
          if (pending.length > 0) {
            for (const charge of pending) {
              await tx
                .update(schema.payment)
                .set({
                  status: "cancelled",
                  cancelledAt: now,
                  cancelledBy: params.actor.name || "staff",
                  cancelReason: `Clase cancelada por el estudio: ${reason}`,
                })
                .where(eq(schema.payment.id, charge.id))
            }
            summary.chargesVoided++
            const amount = pending.reduce((sum, c) => sum + c.amount, 0)
            compensation = `Cancelamos el cobro de ${formatMxn(amount)} de esa clase.`
          } else {
            // Ya la pagó: el reembolso es decisión del estudio, pero la clase
            // no se pierde.
            compensation = await giveCourtesy()
          }
        } else {
          const outcome = await returnClassToPlan(tx, booking.userId, now)
          if (outcome.kind === "restored") {
            summary.restoredToPlan++
            compensation = `La clase regresó a tu ${outcome.planName} para que la reserves en otra fecha.`
          } else if (outcome.kind === "expired_courtesy") {
            compensation = await giveCourtesy()
          }
        }
      }

      if (compensation == null) {
        summary.unchanged++
        compensation = "Puedes reservar otra clase cuando quieras."
      }

      await createNotification(tx, {
        userId: booking.userId,
        type: "class_cancelled_by_studio",
        title: "Cancelamos tu clase",
        body: `Hola ${booking.userName}, cancelamos la clase de ${slot.className} del ${whenLabel} (${reason}). ${compensation}`,
      })
    }

    console.info(
      `[clases] ${params.actor.name} canceló ${slot.className} ${params.dateStr}: ${summary.cancelled} reservas`,
    )
    return { ok: true, summary, className: slot.className, dateStr: params.dateStr }
  })
}

/** "Se cancelaron 6 reservas: 5 regresaron a su plan y 1 recibió cortesía." */
export function describeStudioCancelSummary(summary: StudioCancelSummary): string {
  if (summary.cancelled === 0) {
    return summary.skippedAttended > 0
      ? `La clase quedó cancelada. ${summary.skippedAttended} con asistencia registrada no se tocaron.`
      : "La clase quedó cancelada; no tenía reservas."
  }
  const parts: string[] = []
  if (summary.restoredToPlan > 0) parts.push(`${summary.restoredToPlan} regresaron a su plan`)
  if (summary.trialRestored > 0) parts.push(`${summary.trialRestored} recuperaron su clase muestra`)
  if (summary.chargesVoided > 0) parts.push(`${summary.chargesVoided} sin cobro pendiente`)
  if (summary.courtesies > 0) parts.push(`${summary.courtesies} recibieron una cortesía`)
  if (summary.unchanged > 0) parts.push(`${summary.unchanged} sin nada que regresar`)
  const total = summary.cancelled === 1 ? "1 reserva" : `${summary.cancelled} reservas`
  const detail = parts.length > 0 ? `: ${parts.join(", ")}` : ""
  const skipped =
    summary.skippedAttended > 0 ? ` ${summary.skippedAttended} con asistencia registrada no se tocaron.` : ""
  return `Se cancelaron ${total}${detail}. Todas recibieron aviso.${skipped}`
}
