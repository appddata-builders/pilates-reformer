import { and, asc, eq } from "drizzle-orm"
import type { AnyDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { toLocalDateStr } from "@/lib/booking-slot-options"
import type { ReceiptLineDto } from "@/lib/payment-instructions"

export type PendingPaymentLine = {
  id: string
  amount: number
  concept: string
  createdAt: Date
  /** Inicio del plan cuando el cobro es de una suscripción. */
  planStartDate: Date | null
}

function toDate(value: Date | number): Date {
  return value instanceof Date ? value : new Date(value)
}

/** Cobros que la alumna todavía debe, del más viejo al más nuevo. */
export async function loadPendingPaymentLines(
  db: AnyDb,
  userId: string,
): Promise<PendingPaymentLine[]> {
  const rows = await db
    .select({
      id: schema.payment.id,
      amount: schema.payment.amount,
      concept: schema.payment.concept,
      createdAt: schema.payment.createdAt,
      planStartDate: schema.subscription.startDate,
    })
    .from(schema.payment)
    .leftJoin(schema.subscription, eq(schema.payment.subscriptionId, schema.subscription.id))
    .where(
      and(
        eq(schema.payment.userId, userId),
        eq(schema.payment.status, "pending"),
        eq(schema.payment.isNegative, false),
      ),
    )
    .orderBy(asc(schema.payment.createdAt))

  return rows.map((row) => ({
    id: row.id,
    amount: row.amount,
    concept: row.concept ?? "Pago pendiente",
    createdAt: toDate(row.createdAt),
    planStartDate: row.planStartDate == null ? null : toDate(row.planStartDate),
  }))
}

/** Lo mismo, listo para devolverlo desde una server action. */
export async function loadReceiptLineDtos(db: AnyDb, userId: string): Promise<ReceiptLineDto[]> {
  const lines = await loadPendingPaymentLines(db, userId)
  return lines.map((line) => ({
    concept: line.concept,
    amount: line.amount,
    planStartDate: line.planStartDate == null ? null : toLocalDateStr(line.planStartDate),
  }))
}
