import type { AnyDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { and, desc, eq, sql } from "drizzle-orm"
import { withResultTransaction } from "@/lib/db/async-transaction"
import { createNotification } from "@/lib/notifications"
import { isSubscriptionCurrent, pickPrimarySubscription } from "@/lib/subscription-display"
import { computeSubscriptionEndDate, toSubscriptionLocalDate } from "@/lib/subscription-dates"
import {
  COURTESY_DURATION_DAYS,
  COURTESY_PLAN_ID,
  COURTESY_PLAN_NAME,
  MAX_COURTESY_CLASSES,
  isCourtesyPlanId,
} from "@/lib/courtesy-plan"

export type CourtesyActor = { id: string | null; name: string }

export type CourtesyGrant = {
  /** "plan": se sumaron a su plan. "paquete": quedaron en el paquete Cortesía. */
  appliedTo: "plan" | "paquete"
  planName: string
  /** Hasta cuándo valen, sólo en el paquete Cortesía. */
  validUntil: Date | null
  classes: number
}

export type CourtesyResult = ({ ok: true } & CourtesyGrant) | { ok: false; error: string }

export type CourtesySource = "manual" | "clase_cancelada"

type GrantParams = {
  userId: string
  classes: number
  reason: string
  actor: CourtesyActor
  source?: CourtesySource
  bookingId?: string | null
  /** false cuando quien llama ya le avisa a la alumna (al cancelar una clase). */
  notify?: boolean
  now?: Date
}

export function formatClassCount(n: number): string {
  return n === 1 ? "1 clase" : `${n} clases`
}

function formatDay(d: Date): string {
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "long" })
}

function toDate(value: Date | number): Date {
  return value instanceof Date ? value : new Date(value)
}

/** El paquete existe en cada base sin depender de un seed: se crea al usarlo. */
export async function ensureCourtesyPlan(db: AnyDb): Promise<void> {
  await db
    .insert(schema.plan)
    .values({
      id: COURTESY_PLAN_ID,
      name: COURTESY_PLAN_NAME,
      planType: "class_pack",
      daysPerWeek: 0,
      totalClasses: 1,
      priceMxn: 0,
      costPerClass: 0,
      durationDays: COURTESY_DURATION_DAYS,
      // Inactivo: así no aparece en ningún catálogo ni se puede asignar a mano.
      isActive: false,
      isPublic: false,
      isAddOn: false,
      isUnlimited: false,
    })
    .onConflictDoNothing()
}

export function validateCourtesyInput(classes: number, reason: string): string | null {
  if (!Number.isInteger(classes) || classes < 1 || classes > MAX_COURTESY_CLASSES) {
    return `Elige de 1 a ${MAX_COURTESY_CLASSES} clases`
  }
  const trimmed = reason.trim()
  if (trimmed.length < 3) return "Escribe el motivo de la cortesía"
  if (trimmed.length > 200) return "El motivo es muy largo (máximo 200 caracteres)"
  return null
}

async function loadActiveSubscriptions(db: AnyDb, userId: string) {
  return db
    .select({
      id: schema.subscription.id,
      userId: schema.subscription.userId,
      planId: schema.subscription.planId,
      planName: schema.plan.name,
      status: schema.subscription.status,
      endDate: schema.subscription.endDate,
      classesRemaining: schema.subscription.classesRemaining,
      isUnlimited: schema.subscription.isUnlimited,
    })
    .from(schema.subscription)
    .innerJoin(schema.plan, eq(schema.subscription.planId, schema.plan.id))
    .where(and(eq(schema.subscription.userId, userId), eq(schema.subscription.status, "active")))
}

/**
 * Da clases de cortesía a una alumn@, tenga o no cuenta. Las clases van a donde
 * ella reserva:
 *
 * - Plan vigente con cupo: se suman a ese plan.
 * - Plan vencido que todavía tiene clases por usar: se suman ahí, porque esas
 *   clases se siguen reservando y pasan al plan siguiente al renovar.
 * - Paquete Cortesía vigente: se suman y su vigencia se alarga a 30 días desde
 *   hoy si terminaba antes.
 * - Nada de lo anterior: se le abre un paquete Cortesía de $0 por 30 días.
 *
 * Un plan ilimitado vigente no necesita cortesías y se rechaza. Cada cortesía
 * queda registrada en `class_courtesy` con quién la dio y por qué.
 */
export async function grantCourtesyClasses(db: AnyDb, params: GrantParams): Promise<CourtesyResult> {
  const invalid = validateCourtesyInput(params.classes, params.reason)
  if (invalid != null) return { ok: false, error: invalid }

  return withResultTransaction(db, async (tx) => {
    // Bloquea a la alumna: dos clics seguidos no deben abrir dos paquetes.
    await tx
      .update(schema.user)
      .set({ updatedAt: sql`${schema.user.updatedAt}` })
      .where(eq(schema.user.id, params.userId))
    return grantCourtesyClassesLocked(tx, params)
  })
}

/** Igual que grantCourtesyClasses, dentro de una transacción que ya abrió quien llama. */
export async function grantCourtesyClassesLocked(db: AnyDb, params: GrantParams): Promise<CourtesyResult> {
  const invalid = validateCourtesyInput(params.classes, params.reason)
  if (invalid != null) return { ok: false, error: invalid }

  const [user] = await db
    .select({ name: schema.user.name, role: schema.user.role, enabled: schema.user.enabled })
    .from(schema.user)
    .where(eq(schema.user.id, params.userId))
    .limit(1)
  if (user == null || user.role !== "alumno") {
    return { ok: false, error: "Las cortesías sólo se dan a alumn@s" }
  }
  if (user.enabled === false) {
    return { ok: false, error: "Esta cuenta está inhabilitada" }
  }

  const now = params.now ?? new Date()
  const n = params.classes
  const reason = params.reason.trim()
  const subs = await loadActiveSubscriptions(db, params.userId)
  const primary = pickPrimarySubscription(subs, now)
  const current = primary != null && isSubscriptionCurrent(primary.status, primary.endDate, now)
  const courtesyEnd = computeSubscriptionEndDate(toSubscriptionLocalDate(now), COURTESY_DURATION_DAYS)

  let grant: CourtesyGrant
  let subscriptionId: string

  if (primary != null && current && !isCourtesyPlanId(primary.planId)) {
    if (primary.isUnlimited === true || primary.classesRemaining == null) {
      return {
        ok: false,
        error: `${user.name} tiene ${primary.planName} vigente, sin límite de clases. Dale la cortesía cuando termine su plan.`,
      }
    }
    await db
      .update(schema.subscription)
      .set({ classesRemaining: sql`${schema.subscription.classesRemaining} + ${n}` })
      .where(eq(schema.subscription.id, primary.id))
    subscriptionId = primary.id
    grant = { appliedTo: "plan", planName: primary.planName, validUntil: null, classes: n }
  } else if (
    primary != null &&
    !current &&
    !isCourtesyPlanId(primary.planId) &&
    primary.isUnlimited !== true &&
    (primary.classesRemaining ?? 0) > 0
  ) {
    await db
      .update(schema.subscription)
      .set({ classesRemaining: sql`${schema.subscription.classesRemaining} + ${n}` })
      .where(eq(schema.subscription.id, primary.id))
    subscriptionId = primary.id
    grant = { appliedTo: "plan", planName: primary.planName, validUntil: null, classes: n }
  } else if (primary != null && current && isCourtesyPlanId(primary.planId)) {
    const end = toDate(primary.endDate)
    const validUntil = end.getTime() >= courtesyEnd.getTime() ? end : courtesyEnd
    await db
      .update(schema.subscription)
      .set({
        classesRemaining: sql`${schema.subscription.classesRemaining} + ${n}`,
        endDate: validUntil,
      })
      .where(eq(schema.subscription.id, primary.id))
    subscriptionId = primary.id
    grant = { appliedTo: "paquete", planName: COURTESY_PLAN_NAME, validUntil, classes: n }
  } else {
    // Sin un plan con el que reservar. Una cortesía anterior que ya venció se
    // cierra: sus clases caducaron con ella.
    await db
      .update(schema.subscription)
      .set({ status: "expired", classesRemaining: 0 })
      .where(
        and(
          eq(schema.subscription.userId, params.userId),
          eq(schema.subscription.status, "active"),
          eq(schema.subscription.planId, COURTESY_PLAN_ID),
        ),
      )
    await ensureCourtesyPlan(db)
    subscriptionId = crypto.randomUUID()
    await db.insert(schema.subscription).values({
      id: subscriptionId,
      userId: params.userId,
      planId: COURTESY_PLAN_ID,
      status: "active",
      startDate: toSubscriptionLocalDate(now),
      endDate: courtesyEnd,
      classesRemaining: n,
      daysUsedThisWeek: 0,
      isUnlimited: false,
      billingCycle: "cortesia",
      discountReason: "cortesia",
      costPerClass: 0,
      paidAmount: 0,
    })
    grant = { appliedTo: "paquete", planName: COURTESY_PLAN_NAME, validUntil: courtesyEnd, classes: n }
  }

  await db.insert(schema.classCourtesy).values({
    id: crypto.randomUUID(),
    userId: params.userId,
    subscriptionId,
    classes: n,
    reason,
    source: params.source ?? "manual",
    bookingId: params.bookingId ?? null,
    grantedById: params.actor.id,
    grantedByName: params.actor.name.trim() || "Staff",
    createdAt: now,
  })

  if (params.notify !== false) {
    await createNotification(db, {
      userId: params.userId,
      type: "class_courtesy",
      title: `Te regalamos ${formatClassCount(n)} de cortesía`,
      body: `Hola ${user.name}, el estudio te dio ${formatClassCount(n)} de cortesía (${reason}). ${courtesyGrantSentence(grant)}`,
    })
  }

  return { ok: true, ...grant }
}

/** "Se sumaron a tu Paquete 8." / "Úsalas antes del 28 de diciembre." */
export function courtesyGrantSentence(grant: CourtesyGrant): string {
  const plural = grant.classes !== 1
  if (grant.appliedTo === "plan") {
    return `${plural ? "Se sumaron" : "Se sumó"} a tu ${grant.planName}.`
  }
  const until = grant.validUntil != null ? ` antes del ${formatDay(grant.validUntil)}` : ""
  return `${plural ? "Úsalas" : "Úsala"}${until}.`
}

/** Lo mismo, contado al staff: "Se sumó a su Paquete 8." */
export function courtesyGrantStaffSentence(grant: CourtesyGrant): string {
  const plural = grant.classes !== 1
  if (grant.appliedTo === "plan") {
    return `${plural ? "Se sumaron" : "Se sumó"} a su ${grant.planName}.`
  }
  const until = grant.validUntil != null ? ` hasta el ${formatDay(grant.validUntil)}` : ""
  return `Quedó en un paquete Cortesía válido${until}.`
}

export type ReturnClassOutcome =
  | { kind: "restored"; subscriptionId: string; planName: string }
  /** Su plan no lleva cuenta de clases: no hay nada que regresar. */
  | { kind: "unlimited" }
  /** Se descontó de una cortesía que ya venció: ahí ya no se puede usar. */
  | { kind: "expired_courtesy" }
  | { kind: "none" }

/**
 * Regresa una clase al plan con el que la alumna reserva (el principal), no a
 * cualquier suscripción activa: con un plan vencido y una cortesía a la vez la
 * clase debe ir a la que está usando.
 */
export async function returnClassToPlan(
  db: AnyDb,
  userId: string,
  now: Date = new Date(),
): Promise<ReturnClassOutcome> {
  const subs = await loadActiveSubscriptions(db, userId)
  const primary = pickPrimarySubscription(subs, now)
  if (primary == null) return { kind: "none" }
  if (primary.isUnlimited === true || primary.classesRemaining == null) return { kind: "unlimited" }
  if (isCourtesyPlanId(primary.planId) && !isSubscriptionCurrent(primary.status, primary.endDate, now)) {
    return { kind: "expired_courtesy" }
  }
  await db
    .update(schema.subscription)
    .set({ classesRemaining: sql`${schema.subscription.classesRemaining} + 1` })
    .where(eq(schema.subscription.id, primary.id))
  return { kind: "restored", subscriptionId: primary.id, planName: primary.planName }
}

export type CourtesyHistoryRow = {
  id: string
  classes: number
  reason: string
  source: string
  grantedByName: string
  createdAt: Date
  planName: string | null
}

export async function listCourtesiesForUser(
  db: AnyDb,
  userId: string,
  limit = 20,
): Promise<CourtesyHistoryRow[]> {
  const rows = await db
    .select({
      id: schema.classCourtesy.id,
      classes: schema.classCourtesy.classes,
      reason: schema.classCourtesy.reason,
      source: schema.classCourtesy.source,
      grantedByName: schema.classCourtesy.grantedByName,
      createdAt: schema.classCourtesy.createdAt,
      planName: schema.plan.name,
    })
    .from(schema.classCourtesy)
    .leftJoin(schema.subscription, eq(schema.classCourtesy.subscriptionId, schema.subscription.id))
    .leftJoin(schema.plan, eq(schema.subscription.planId, schema.plan.id))
    .where(eq(schema.classCourtesy.userId, userId))
    .orderBy(desc(schema.classCourtesy.createdAt))
    .limit(limit)
  return rows.map((row) => ({ ...row, createdAt: toDate(row.createdAt) }))
}
