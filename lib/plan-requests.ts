import { and, asc, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm"
import type { AnyDb } from "@/lib/db"
import { withResultTransaction } from "@/lib/db/async-transaction"
import * as schema from "@/lib/db/schema"
import {
  activateSubscriptionForUser,
  closeExpiredSubscriptionsCarryingClasses,
} from "@/lib/activate-subscription"
import { INDIVIDUAL_CLASS_PLAN_ID } from "@/lib/class-charge"
import { normalizeCouponCode } from "@/lib/coupon-pricing"
import { createNotification } from "@/lib/notifications"
import { subscriptionEndOfDay } from "@/lib/subscription-dates"
import { isSubscriptionCurrent, pickPrimarySubscription } from "@/lib/subscription-display"
import { isCourtesyPlanId } from "@/lib/courtesy-plan"

/**
 * La alumna pide o renueva su plan desde "Mis planes". Reglas del estudio:
 * - el plan queda activo de inmediato, a cuenta: reserva desde ya y el cobro
 *   nace pendiente hasta que el admin lo confirma en Pagos;
 * - no se pide ni se renueva un plan si se debe el anterior (las clases
 *   individuales pendientes no cuentan);
 * - se renueva cuando termina el periodo, igual que cuando lo renueva el admin:
 *   dos periodos activos a la vez confundirían qué plan cubre cada reserva;
 * - las clases que quedaron sin usar del periodo vencido pasan al nuevo.
 */

export type RequestablePlan = {
  id: string
  name: string
  planType: string
  daysPerWeek: number
  durationDays: number
  totalClasses: number | null
  priceMxn: number
}

/** Planes públicos con precio; la clase muestra y la individual no son planes. */
export async function listRequestablePlans(db: AnyDb): Promise<RequestablePlan[]> {
  return db
    .select({
      id: schema.plan.id,
      name: schema.plan.name,
      planType: schema.plan.planType,
      daysPerWeek: schema.plan.daysPerWeek,
      durationDays: schema.plan.durationDays,
      totalClasses: schema.plan.totalClasses,
      priceMxn: schema.plan.priceMxn,
    })
    .from(schema.plan)
    .where(
      and(
        eq(schema.plan.isActive, true),
        eq(schema.plan.isPublic, true),
        gt(schema.plan.priceMxn, 0),
        ne(schema.plan.id, INDIVIDUAL_CLASS_PLAN_ID),
      ),
    )
    .orderBy(asc(schema.plan.durationDays), asc(schema.plan.priceMxn))
}

/** Lo que se debe de planes: cobros pendientes ligados a una suscripción. */
async function pendingPlanDebt(db: AnyDb, userId: string): Promise<number> {
  const rows = await db
    .select({ amount: schema.payment.amount })
    .from(schema.payment)
    .where(
      and(
        eq(schema.payment.userId, userId),
        eq(schema.payment.status, "pending"),
        isNotNull(schema.payment.subscriptionId),
      ),
    )
  return rows.reduce((sum, row) => sum + row.amount, 0)
}

async function loadActiveSubscriptionRows(db: AnyDb, userId: string) {
  return db
    .select({
      id: schema.subscription.id,
      userId: schema.subscription.userId,
      planId: schema.subscription.planId,
      planName: schema.plan.name,
      status: schema.subscription.status,
      startDate: schema.subscription.startDate,
      endDate: schema.subscription.endDate,
      classesRemaining: schema.subscription.classesRemaining,
      isUnlimited: schema.subscription.isUnlimited,
    })
    .from(schema.subscription)
    .innerJoin(schema.plan, eq(schema.subscription.planId, schema.plan.id))
    .where(and(eq(schema.subscription.userId, userId), eq(schema.subscription.status, "active")))
}

async function loadPrimarySubscription(db: AnyDb, userId: string) {
  return pickPrimarySubscription(await loadActiveSubscriptionRows(db, userId))
}

function toDate(value: Date | number): Date {
  return value instanceof Date ? value : new Date(value)
}

function formatMxn(amount: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(amount)
}

function formatDay(d: Date): string {
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "short" })
}

export type PlanRequestState = {
  plans: RequestablePlan[]
  pendingPlanDebt: number
  /** Plan con periodo en curso: no se pide otro hasta que termine. */
  current: { planName: string; endDate: Date } | null
  /**
   * Paquete Cortesía vigente. No impide contratar un plan: al contratarlo sus
   * clases pasan al plan nuevo.
   */
  courtesy: { classesLeft: number; endDate: Date } | null
  /** Plan cuyo periodo ya terminó: se puede renovar o elegir otro. */
  renewable: {
    planId: string
    planName: string
    endDate: Date
    available: boolean
    /** Clases sin usar; se pueden tomar y se suman al renovar. */
    classesLeft: number
  } | null
}

export async function getPlanRequestState(db: AnyDb, userId: string): Promise<PlanRequestState> {
  const [plans, debt, rows] = await Promise.all([
    listRequestablePlans(db),
    pendingPlanDebt(db, userId),
    loadActiveSubscriptionRows(db, userId),
  ])

  const state: PlanRequestState = {
    plans,
    pendingPlanDebt: debt,
    current: null,
    courtesy: null,
    renewable: null,
  }

  // La cortesía es un regalo del estudio, no un plan contratado: se reporta
  // aparte y el resto de las reglas se calculan con los planes pagados.
  const courtesy = pickPrimarySubscription(rows.filter((row) => isCourtesyPlanId(row.planId)))
  if (courtesy != null && isSubscriptionCurrent(courtesy.status, courtesy.endDate)) {
    state.courtesy = {
      classesLeft: Math.max(0, courtesy.classesRemaining ?? 0),
      endDate: toDate(courtesy.endDate),
    }
  }

  const primary = pickPrimarySubscription(rows.filter((row) => !isCourtesyPlanId(row.planId)))
  if (primary == null) return state

  const endDate = toDate(primary.endDate)
  if (isSubscriptionCurrent(primary.status, endDate)) {
    state.current = { planName: primary.planName, endDate }
  } else {
    state.renewable = {
      planId: primary.planId,
      planName: primary.planName,
      endDate,
      available: plans.some((p) => p.id === primary.planId),
      classesLeft: primary.isUnlimited ? 0 : Math.max(0, primary.classesRemaining ?? 0),
    }
  }
  return state
}

export type PlanRequestResult = { ok: true; message: string } | { ok: false; error: string }

/**
 * Por qué la alumna no puede contratar un plan ahora, o null si puede. Con un
 * plan vigente no contrata otro: dos periodos a la vez confundirían qué plan
 * cubre cada reserva y duplicarían el cobro. Elige el siguiente cuando termine
 * su suscripción.
 */
export function planRequestBlockReason(state: PlanRequestState): string | null {
  if (state.current != null) {
    return `Tu plan vigente es ${state.current.planName}, hasta el ${formatDay(state.current.endDate)}. Podrás contratar otro plan cuando termine tu suscripción.`
  }
  if (state.pendingPlanDebt > 0) {
    return `Debes ${formatMxn(state.pendingPlanDebt)} de tu plan anterior. Págalo en el estudio y después podrás contratar otro.`
  }
  return null
}

async function notifyStaff(db: AnyDb, title: string, body: string): Promise<void> {
  const staff = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(and(inArray(schema.user.role, ["admin", "root"]), ne(schema.user.enabled, false)))
  for (const row of staff) {
    await createNotification(db, { userId: row.id, type: "plan_requested", title, body })
  }
}

type PlanRequestParams = { userId: string; planId: string; renewal?: boolean; couponCode?: string | null }

/**
 * Solicitar un plan, o renovar el que terminó (`renewal`). Va en una
 * transacción que bloquea a la alumna: un doble clic, dos pestañas o un
 * reintento de red leían "sin plan" al mismo tiempo y abrían dos planes con dos
 * cobros. Ahora la segunda espera a la primera y ya ve el plan vigente. Si el
 * plan no se abre -un cupón que ya no aplica- el periodo vencido no se cierra.
 */
export async function requestPlan(db: AnyDb, params: PlanRequestParams): Promise<PlanRequestResult> {
  return withResultTransaction(db, async (tx) => {
    await tx.update(schema.user)
      .set({ updatedAt: sql`${schema.user.updatedAt}` })
      .where(eq(schema.user.id, params.userId))
    return requestPlanLocked(tx, params)
  })
}

async function requestPlanLocked(db: AnyDb, params: PlanRequestParams): Promise<PlanRequestResult> {
  const [user] = await db
    .select({ name: schema.user.name, role: schema.user.role, enabled: schema.user.enabled })
    .from(schema.user)
    .where(eq(schema.user.id, params.userId))
    .limit(1)
  if (user == null || user.enabled === false || user.role !== "alumno") {
    return { ok: false, error: "Esta cuenta no puede solicitar planes" }
  }

  const state = await getPlanRequestState(db, params.userId)
  const plan = state.plans.find((p) => p.id === params.planId)
  if (plan == null) {
    return { ok: false, error: "Ese plan ya no está disponible. Elige otro." }
  }
  const blocked = planRequestBlockReason(state)
  if (blocked != null) return { ok: false, error: blocked }

  // El periodo anterior terminó: se cierra como vencido, no como baja, y sus
  // clases sin usar pasan al plan nuevo.
  const carriedClasses =
    state.renewable != null || state.courtesy != null
      ? await closeExpiredSubscriptionsCarryingClasses(db, params.userId)
      : 0

  const couponCode = params.couponCode?.trim() || null
  const activated = await activateSubscriptionForUser(db, {
    userId: params.userId,
    planId: plan.id,
    carriedClasses,
    couponCode,
  })
  if (!activated.ok) return { ok: false, error: activated.error }
  const couponNote = couponCode != null ? ` con el cupón ${normalizeCouponCode(couponCode)}` : ""

  const created = await loadPrimarySubscription(db, params.userId)
  const endLabel = created != null ? formatDay(toDate(created.endDate)) : ""
  const name = user.name?.trim() || "Usuario"
  const isRenewal = state.renewable != null && state.renewable.planId === plan.id
  const carriedNote =
    carriedClasses > 0
      ? ` Se sumaron ${carriedClasses === 1 ? "1 clase" : `${carriedClasses} clases`} que te quedaban${state.renewable != null ? " de tu plan anterior" : " de cortesía"}.`
      : ""

  await createNotification(db, {
    userId: params.userId,
    type: "plan_requested",
    title: isRenewal ? "Renovaste tu plan" : "Tu plan quedó activo",
    body: `Hola ${name}, ${plan.name} está activo hasta el ${endLabel}. Ya puedes reservar.${carriedNote} Quedó pendiente el pago de ${formatMxn(activated.amount)}${couponNote}: págalo en el estudio y ahí lo registran.`,
  })
  await notifyStaff(
    db,
    `${name} ${isRenewal ? "renovó" : "solicitó"} ${plan.name}`,
    `Quedó activo a cuenta hasta el ${endLabel}, con ${formatMxn(activated.amount)} pendiente${couponNote}. Confírmalo en Pagos cuando lo recibas.`,
  )

  return {
    ok: true,
    message: `${plan.name} quedó activo hasta el ${endLabel}.${carriedNote} Paga ${formatMxn(activated.amount)}${couponNote} en el estudio.`,
  }
}

/**
 * Avisa a la alumna que su plan está por vencer (con los días de
 * Configuración) o que ya terminó. Se llama al abrir el panel, como los
 * cumpleaños: no hay tareas programadas. Cada aviso sale una sola vez.
 */
export async function sendPlanRenewalReminders(db: AnyDb, userId: string): Promise<void> {
  const primary = await loadPrimarySubscription(db, userId)
  if (primary == null) return
  if (isCourtesyPlanId(primary.planId)) {
    await sendCourtesyExpiryReminder(db, userId, primary)
    return
  }

  const [policy] = await db
    .select({ days: schema.studioPolicy.alertDaysBeforeExpiry })
    .from(schema.studioPolicy)
    .limit(1)
  const daysBefore = policy?.days ?? 3

  const endDate = toDate(primary.endDate)
  const endOfPeriod = subscriptionEndOfDay(endDate)
  const now = new Date()
  const msLeft = endOfPeriod.getTime() - now.getTime()

  let title: string
  let body: string
  if (msLeft < 0) {
    title = `Tu plan terminó el ${formatDay(endDate)}`
    body = `Tu ${primary.planName} ya terminó. Renuévalo en «Mis planes» para seguir reservando con tu plan.`
  } else if (msLeft <= daysBefore * 24 * 60 * 60 * 1000) {
    title = `Tu plan vence el ${formatDay(endDate)}`
    body = `Tu ${primary.planName} vence el ${formatDay(endDate)}. Cuando termine podrás renovarlo en «Mis planes».`
  } else {
    return
  }

  const [already] = await db
    .select({ id: schema.notification.id })
    .from(schema.notification)
    .where(
      and(
        eq(schema.notification.userId, userId),
        eq(schema.notification.type, "plan_expiry"),
        eq(schema.notification.title, title),
      ),
    )
    .limit(1)
  if (already != null) return

  await createNotification(db, { userId, type: "plan_expiry", title, body })
}

/**
 * La cortesía no se renueva: sólo se avisa una vez, unos días antes, si todavía
 * le quedan clases por usar.
 */
async function sendCourtesyExpiryReminder(
  db: AnyDb,
  userId: string,
  courtesy: { endDate: Date | number; classesRemaining: number | null },
): Promise<void> {
  const left = Math.max(0, courtesy.classesRemaining ?? 0)
  if (left === 0) return
  const [policy] = await db
    .select({ days: schema.studioPolicy.alertDaysBeforeExpiry })
    .from(schema.studioPolicy)
    .limit(1)
  const daysBefore = policy?.days ?? 3
  const endDate = toDate(courtesy.endDate)
  const msLeft = subscriptionEndOfDay(endDate).getTime() - Date.now()
  if (msLeft < 0 || msLeft > daysBefore * 24 * 60 * 60 * 1000) return

  const title = `Tus clases de cortesía vencen el ${formatDay(endDate)}`
  const [already] = await db
    .select({ id: schema.notification.id })
    .from(schema.notification)
    .where(
      and(
        eq(schema.notification.userId, userId),
        eq(schema.notification.type, "plan_expiry"),
        eq(schema.notification.title, title),
      ),
    )
    .limit(1)
  if (already != null) return

  await createNotification(db, {
    userId,
    type: "plan_expiry",
    title,
    body: `Te ${left === 1 ? "queda 1 clase" : `quedan ${left} clases`} de cortesía. Resérvalas antes del ${formatDay(endDate)}.`,
  })
}
