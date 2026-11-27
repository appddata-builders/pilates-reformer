import { and, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm"
import type { AnyDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { withResultTransaction } from "@/lib/db/async-transaction"
import { dateRangeForDay, toLocalDateStr } from "@/lib/booking-slot-options"
import { isSubscriptionCurrent, pickPrimarySubscription } from "@/lib/subscription-display"
import { createNotification } from "@/lib/notifications"
import { generateUserId, normalizeEmail } from "@/lib/user-accounts"

/**
 * Alumn@s sin cuenta: gente que reserva por WhatsApp o en el estudio y todavía
 * no se registra. Son filas normales de `user` (rol alumno) con `cognito_id`
 * en NULL y el correo opcional, así que planes, reservas, pagos, asistencia y
 * reportes funcionan igual que con cualquier alumn@. No pueden iniciar sesión.
 *
 * Cuando la persona crea su cuenta:
 * - con el mismo correo, la cuenta se queda con esta fila (lib/user-accounts.ts);
 * - con otro correo, el staff la vincula y todo pasa a la cuenta nueva
 *   (mergeGuestIntoAccount).
 */

export type GuestResult<T = object> = ({ ok: true } & T) | { ok: false; error: string }

export type GuestInput = {
  name: string
  phone: string | null
  email: string | null
  birthdate: string | null
  notes: string | null
}

function cleanEmail(raw: string | null): string | null {
  if (raw == null) return null
  const email = normalizeEmail(raw)
  return email === "" ? null : email
}

async function checkEmailFree(
  db: AnyDb,
  email: string | null,
  exceptUserId?: string,
): Promise<string | null> {
  if (email == null) return null
  const [owner] = await db
    .select({ id: schema.user.id, cognitoId: schema.user.cognitoId })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1)
  if (owner == null || owner.id === exceptUserId) return null
  return owner.cognitoId == null
    ? "Ya hay otra persona sin cuenta con ese correo."
    : "Ese correo ya tiene cuenta. Búscala en Usuarios y apártale la clase a ella."
}

export async function createGuestAlumno(
  db: AnyDb,
  input: GuestInput,
): Promise<GuestResult<{ id: string }>> {
  const email = cleanEmail(input.email)
  const taken = await checkEmailFree(db, email)
  if (taken != null) return { ok: false, error: taken }

  const id = generateUserId()
  await db.insert(schema.user).values({
    id,
    name: input.name.trim(),
    email,
    role: "alumno",
    phone: input.phone,
    birthdate: input.birthdate,
    notes: input.notes,
    enabled: true,
    cognitoId: null,
  })
  return { ok: true, id }
}

/** Sólo una fila sin cuenta: la de alguien con cuenta se edita en Usuarios. */
export async function findGuestAlumno(db: AnyDb, userId: string) {
  const [row] = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      phone: schema.user.phone,
      birthdate: schema.user.birthdate,
      notes: schema.user.notes,
      trialClassUsedAt: schema.user.trialClassUsedAt,
    })
    .from(schema.user)
    .where(
      and(
        eq(schema.user.id, userId),
        eq(schema.user.role, "alumno"),
        isNull(schema.user.cognitoId),
      ),
    )
    .limit(1)
  return row ?? null
}

export async function updateGuestAlumno(
  db: AnyDb,
  userId: string,
  input: GuestInput,
): Promise<GuestResult> {
  const guest = await findGuestAlumno(db, userId)
  if (guest == null) return { ok: false, error: "Esta persona ya tiene cuenta o ya no existe." }

  const email = cleanEmail(input.email)
  const taken = await checkEmailFree(db, email, userId)
  if (taken != null) return { ok: false, error: taken }

  await db
    .update(schema.user)
    .set({
      name: input.name.trim(),
      email,
      phone: input.phone,
      birthdate: input.birthdate,
      notes: input.notes,
      updatedAt: new Date(),
    })
    .where(and(eq(schema.user.id, userId), isNull(schema.user.cognitoId)))
  return { ok: true }
}

/**
 * Borra a la persona y lo que cuelga de ella. Con pagos ya cobrados no se
 * borra: esos ingresos se perderían de Pagos y Reportes.
 */
export async function deleteGuestAlumno(db: AnyDb, userId: string): Promise<GuestResult> {
  const guest = await findGuestAlumno(db, userId)
  if (guest == null) return { ok: false, error: "Esta persona ya tiene cuenta o ya no existe." }

  const [paid] = await db
    .select({ id: schema.payment.id })
    .from(schema.payment)
    .where(and(eq(schema.payment.userId, userId), eq(schema.payment.status, "succeeded")))
    .limit(1)
  if (paid != null) {
    return {
      ok: false,
      error: "Tiene pagos registrados. Vincúlala a su cuenta cuando se registre, o inhabilítala en Usuarios.",
    }
  }

  await db.update(schema.saleItem).set({ userId: null }).where(eq(schema.saleItem.userId, userId))
  await db.delete(schema.user).where(and(eq(schema.user.id, userId), isNull(schema.user.cognitoId)))
  return { ok: true }
}

/**
 * Pasa todo lo de una alumn@ sin cuenta a la cuenta que abrió después con otro
 * correo, y borra la fila sin cuenta. Es una sola transacción: o se mueve todo,
 * o nada.
 *
 * Se detiene si las dos tienen un plan vigente (no se sabría cuál cubre cada
 * reserva) o una reserva en la misma clase y fecha (quedaría duplicada).
 */
export async function mergeGuestIntoAccount(
  db: AnyDb,
  params: { guestId: string; accountId: string; actor: string },
): Promise<GuestResult<{ accountName: string }>> {
  if (params.guestId === params.accountId) {
    return { ok: false, error: "Elige otra cuenta" }
  }

  return withResultTransaction(db, async (tx): Promise<GuestResult<{ accountName: string }>> => {
    const guest = await findGuestAlumno(tx, params.guestId)
    if (guest == null) return { ok: false, error: "Esta persona ya tiene cuenta o ya no existe." }

    const [account] = await tx
      .select({
        id: schema.user.id,
        name: schema.user.name,
        phone: schema.user.phone,
        birthdate: schema.user.birthdate,
        notes: schema.user.notes,
        trialClassUsedAt: schema.user.trialClassUsedAt,
      })
      .from(schema.user)
      .where(
        and(
          eq(schema.user.id, params.accountId),
          eq(schema.user.role, "alumno"),
          isNotNull(schema.user.cognitoId),
        ),
      )
      .limit(1)
    if (account == null) return { ok: false, error: "Esa cuenta no existe o no es de alumn@." }

    // Bloquea a las dos mientras se mueven sus datos.
    await tx
      .update(schema.user)
      .set({ updatedAt: sql`${schema.user.updatedAt}` })
      .where(inArray(schema.user.id, [guest.id, account.id]))

    const subs = await tx
      .select({
        id: schema.subscription.id,
        userId: schema.subscription.userId,
        status: schema.subscription.status,
        endDate: schema.subscription.endDate,
      })
      .from(schema.subscription)
      .where(
        and(
          inArray(schema.subscription.userId, [guest.id, account.id]),
          eq(schema.subscription.status, "active"),
        ),
      )
    const guestPlan = pickPrimarySubscription(subs.filter((s) => s.userId === guest.id))
    const accountPlan = pickPrimarySubscription(subs.filter((s) => s.userId === account.id))
    if (
      guestPlan != null &&
      accountPlan != null &&
      isSubscriptionCurrent(guestPlan.status, guestPlan.endDate) &&
      isSubscriptionCurrent(accountPlan.status, accountPlan.endDate)
    ) {
      return {
        ok: false,
        error: `${account.name} ya tiene un plan vigente. Da de baja uno de los dos planes en Usuarios antes de vincular.`,
      }
    }

    const now = new Date()
    const { start: today } = dateRangeForDay(toLocalDateStr(now))
    const bookings = await tx
      .select({
        userId: schema.booking.userId,
        slotId: schema.booking.scheduleSlotId,
        bookingDate: schema.booking.bookingDate,
      })
      .from(schema.booking)
      .where(
        and(
          inArray(schema.booking.userId, [guest.id, account.id]),
          eq(schema.booking.status, "confirmed"),
          gte(schema.booking.bookingDate, today),
        ),
      )
    const accountKeys = new Set(
      bookings
        .filter((b) => b.userId === account.id)
        .map((b) => `${b.slotId}|${toLocalDateStr(b.bookingDate)}`),
    )
    const clash = bookings.find(
      (b) => b.userId === guest.id && accountKeys.has(`${b.slotId}|${toLocalDateStr(b.bookingDate)}`),
    )
    if (clash != null) {
      return {
        ok: false,
        error: `Las dos tienen reservada la misma clase el ${toLocalDateStr(clash.bookingDate)}. Libera una de las dos reservas antes de vincular.`,
      }
    }

    await tx.update(schema.booking).set({ userId: account.id }).where(eq(schema.booking.userId, guest.id))
    await tx
      .update(schema.subscription)
      .set({ userId: account.id })
      .where(eq(schema.subscription.userId, guest.id))
    await tx.update(schema.payment).set({ userId: account.id }).where(eq(schema.payment.userId, guest.id))
    await tx
      .update(schema.notification)
      .set({ userId: account.id })
      .where(eq(schema.notification.userId, guest.id))
    await tx.update(schema.saleItem).set({ userId: account.id }).where(eq(schema.saleItem.userId, guest.id))
    await tx
      .update(schema.studioEvent)
      .set({ relatedUserId: account.id })
      .where(eq(schema.studioEvent.relatedUserId, guest.id))

    // Lo que la cuenta no tenía se completa con lo que capturó el estudio.
    const mergedNotes = [account.notes?.trim(), guest.notes?.trim()].filter(Boolean).join("\n")
    await tx
      .update(schema.user)
      .set({
        phone: account.phone ?? guest.phone,
        birthdate: account.birthdate ?? guest.birthdate,
        notes: mergedNotes === "" ? null : mergedNotes,
        // La clase muestra es una por persona, no por fila.
        trialClassUsedAt: account.trialClassUsedAt ?? guest.trialClassUsedAt,
        updatedAt: now,
      })
      .where(eq(schema.user.id, account.id))

    await tx.delete(schema.user).where(eq(schema.user.id, guest.id))

    await createNotification(tx, {
      userId: account.id,
      type: "account_linked",
      title: "Tus clases del estudio ya están en tu cuenta",
      body: `Hola ${account.name}, el estudio pasó a tu cuenta el plan, las clases apartadas y los pagos que tenía registrados a tu nombre.`,
    })

    console.info(`[sin-cuenta] ${params.actor} vinculó ${guest.id} a la cuenta ${account.id}`)
    return { ok: true, accountName: account.name }
  })
}

export type GuestAlumnoRow = {
  id: string
  name: string
  email: string | null
  phone: string | null
  birthdate: string | null
  notes: string | null
  createdAt: Date
  trialAvailable: boolean
  plan: {
    planId: string
    name: string
    billingCycle: string
    endDate: Date
    current: boolean
    classesRemaining: number | null
    isUnlimited: boolean
  } | null
  pendingAmount: number
  upcoming: {
    bookingId: string
    dateStr: string
    startTime: string
    endTime: string | null
    className: string
    trialClass: boolean
  }[]
}

function toDate(value: Date | number): Date {
  return value instanceof Date ? value : new Date(value)
}

/** Lo que muestra la sección «Sin cuenta»: plan, adeudo y próximas clases. */
export async function listGuestAlumnos(db: AnyDb): Promise<GuestAlumnoRow[]> {
  const guests = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      phone: schema.user.phone,
      birthdate: schema.user.birthdate,
      notes: schema.user.notes,
      createdAt: schema.user.createdAt,
      trialClassUsedAt: schema.user.trialClassUsedAt,
    })
    .from(schema.user)
    .where(and(eq(schema.user.role, "alumno"), isNull(schema.user.cognitoId)))
    .orderBy(schema.user.name)
  if (guests.length === 0) return []

  const ids = guests.map((g) => g.id)
  const { start: today } = dateRangeForDay(toLocalDateStr(new Date()))
  const horizon = new Date(today)
  horizon.setDate(horizon.getDate() + 120)

  const [subs, pending, bookings] = await Promise.all([
    db
      .select({
        id: schema.subscription.id,
        userId: schema.subscription.userId,
        status: schema.subscription.status,
        endDate: schema.subscription.endDate,
        billingCycle: schema.subscription.billingCycle,
        classesRemaining: schema.subscription.classesRemaining,
        isUnlimited: schema.subscription.isUnlimited,
        planId: schema.plan.id,
        planName: schema.plan.name,
      })
      .from(schema.subscription)
      .innerJoin(schema.plan, eq(schema.subscription.planId, schema.plan.id))
      .where(and(inArray(schema.subscription.userId, ids), eq(schema.subscription.status, "active"))),
    db
      .select({ userId: schema.payment.userId, amount: schema.payment.amount })
      .from(schema.payment)
      .where(
        and(
          inArray(schema.payment.userId, ids),
          eq(schema.payment.status, "pending"),
          eq(schema.payment.isNegative, false),
        ),
      ),
    db
      .select({
        bookingId: schema.booking.id,
        userId: schema.booking.userId,
        bookingDate: schema.booking.bookingDate,
        trialClass: schema.booking.trialClass,
        startTime: schema.scheduleSlot.startTime,
        endTime: schema.scheduleSlot.endTime,
        className: schema.scheduleSlot.className,
      })
      .from(schema.booking)
      .innerJoin(schema.scheduleSlot, eq(schema.booking.scheduleSlotId, schema.scheduleSlot.id))
      .where(
        and(
          inArray(schema.booking.userId, ids),
          eq(schema.booking.status, "confirmed"),
          gte(schema.booking.bookingDate, today),
          lte(schema.booking.bookingDate, horizon),
        ),
      )
      .orderBy(schema.booking.bookingDate, schema.scheduleSlot.startTime),
  ])

  return guests.map((g) => {
    const primary = pickPrimarySubscription(subs.filter((s) => s.userId === g.id))
    const sub = primary == null ? null : subs.find((s) => s.id === primary.id) ?? null
    const endDate = sub == null ? null : toDate(sub.endDate)
    return {
      id: g.id,
      name: g.name,
      email: g.email,
      phone: g.phone,
      birthdate: g.birthdate,
      notes: g.notes,
      createdAt: toDate(g.createdAt),
      trialAvailable: g.trialClassUsedAt == null,
      plan:
        sub == null || endDate == null
          ? null
          : {
              planId: sub.planId,
              name: sub.planName,
              billingCycle: sub.billingCycle,
              endDate,
              current: isSubscriptionCurrent(sub.status, endDate),
              classesRemaining: sub.isUnlimited ? null : (sub.classesRemaining ?? 0),
              isUnlimited: sub.isUnlimited === true,
            },
      pendingAmount: pending.filter((p) => p.userId === g.id).reduce((sum, p) => sum + p.amount, 0),
      upcoming: bookings
        .filter((b) => b.userId === g.id)
        .map((b) => ({
          bookingId: b.bookingId,
          dateStr: toLocalDateStr(toDate(b.bookingDate)),
          startTime: b.startTime,
          endTime: b.endTime,
          className: b.className,
          trialClass: b.trialClass === true,
        })),
    }
  })
}

/** Cuentas de alumn@ por nombre o correo, para vincular a quien se registró. */
export async function searchAlumnoAccounts(
  db: AnyDb,
  query: string,
): Promise<{ id: string; name: string; email: string | null }[]> {
  const q = query.trim().toLowerCase().replace(/[%_]/g, "")
  if (q.length < 2) return []
  const pattern = `%${q}%`
  return db
    .select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
    .from(schema.user)
    .where(
      and(
        eq(schema.user.role, "alumno"),
        isNotNull(schema.user.cognitoId),
        sql`(lower(${schema.user.name}) like ${pattern} or lower(${schema.user.email}) like ${pattern})`,
      ),
    )
    .orderBy(schema.user.name)
    .limit(8)
}
