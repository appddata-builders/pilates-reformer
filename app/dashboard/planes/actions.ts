"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/session"
import { canManageModule } from "@/lib/staff-access.server"
import { getDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { count, eq } from "drizzle-orm"
import {
  duplicatePlanErrorMessage,
  findDuplicatePlan,
} from "@/lib/site/plans"
import { requestPlan } from "@/lib/plan-requests"
import { loadReceiptLineDtos } from "@/lib/pending-payments"
import type { ReceiptLineDto } from "@/lib/payment-instructions"
import { previewCoupon, type CouponPreview } from "@/lib/coupons"

export type ActionState = {
  success: boolean
  error?: string
  fieldErrors?: Record<string, string[]>
}

const planSchema = z
  .object({
    name: z.string().min(2),
    planType: z.enum(["class_pack", "monthly"]),
    daysPerWeek: z.coerce.number().min(0).max(7),
    totalClasses: z.preprocess((val) => {
      if (val === "" || val === null || val === undefined) return undefined
      return val
    }, z.coerce.number().min(1).optional()),
    priceMxn: z.coerce.number().min(0),
    durationDays: z.coerce.number().min(1).default(30),
    isPublic: z.enum(["true", "false"]).default("true"),
  })
  .superRefine((data, ctx) => {
    if (data.priceMxn <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "El precio debe ser mayor a 0",
        path: ["priceMxn"],
      })
    }
    if (data.planType === "monthly") {
      if (data.daysPerWeek < 1 || data.daysPerWeek > 7) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Días por semana inválidos",
          path: ["daysPerWeek"],
        })
      }
    } else {
      const tc = data.totalClasses
      if (tc == null || Number.isNaN(tc)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Total de clases requerido",
          path: ["totalClasses"],
        })
      }
    }
  })

function planValuesFromParsed(data: z.infer<typeof planSchema>) {
  const displayName = data.name.trim().replace(/\s+/g, " ")
  const daysPerWeek = data.planType === "monthly" ? data.daysPerWeek : 0
  const totalClasses =
    data.planType === "monthly" ? null : data.totalClasses ?? null
  return {
    name: displayName,
    planType: data.planType,
    priceMxn: data.priceMxn,
    durationDays: data.durationDays,
    daysPerWeek,
    totalClasses,
    isPublic: data.isPublic === "true",
  }
}

async function assertStaff() {
  const session = await getSession()
  const ok =
    session != null && (await canManageModule(session.user.role, "planes"))
  return { session, ok }
}

async function loadPlanCandidates() {
  const db = getDb()
  return db
    .select({
      id: schema.plan.id,
      name: schema.plan.name,
      planType: schema.plan.planType,
      daysPerWeek: schema.plan.daysPerWeek,
      totalClasses: schema.plan.totalClasses,
      priceMxn: schema.plan.priceMxn,
      durationDays: schema.plan.durationDays,
      isActive: schema.plan.isActive,
    })
    .from(schema.plan)
}

export async function createPlanAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ok } = await assertStaff()
  if (!ok) return { success: false, error: "No autorizado" }

  const parsed = planSchema.safeParse({
    name: formData.get("name"),
    planType: formData.get("planType"),
    daysPerWeek: formData.get("daysPerWeek"),
    totalClasses: formData.get("totalClasses"),
    priceMxn: formData.get("priceMxn"),
    durationDays: formData.get("durationDays"),
    isPublic: formData.get("isPublic") || "true",
  })
  if (!parsed.success) {
    return { success: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const values = planValuesFromParsed(parsed.data)
  const candidates = await loadPlanCandidates()
  const duplicate = findDuplicatePlan(candidates, values)
  if (duplicate != null) {
    return { success: false, error: duplicatePlanErrorMessage(duplicate) }
  }

  const db = getDb()
  await db.insert(schema.plan).values({
    id: crypto.randomUUID(),
    ...values,
    isActive: true,
  })

  revalidatePath("/dashboard/planes")
  revalidatePath("/dashboard/configuracion")
  revalidatePath("/dashboard/usuarios")
  revalidatePath("/")
  return { success: true }
}

export async function updatePlanAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ok } = await assertStaff()
  if (!ok) return { success: false, error: "No autorizado" }

  const id = formData.get("id")
  if (typeof id !== "string" || id.trim() === "") {
    return { success: false, error: "ID inválido" }
  }

  const parsed = planSchema.safeParse({
    name: formData.get("name"),
    planType: formData.get("planType"),
    daysPerWeek: formData.get("daysPerWeek"),
    totalClasses: formData.get("totalClasses"),
    priceMxn: formData.get("priceMxn"),
    durationDays: formData.get("durationDays"),
    isPublic: formData.get("isPublic") || "true",
  })
  if (!parsed.success) {
    return { success: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const values = planValuesFromParsed(parsed.data)
  const candidates = await loadPlanCandidates()
  const duplicate = findDuplicatePlan(candidates, values, id)
  if (duplicate != null) {
    return { success: false, error: duplicatePlanErrorMessage(duplicate) }
  }

  const db = getDb()
  await db
    .update(schema.plan)
    .set(values)
    .where(eq(schema.plan.id, id))

  revalidatePath("/dashboard/planes")
  revalidatePath("/dashboard/configuracion")
  revalidatePath("/dashboard/usuarios")
  revalidatePath("/")
  return { success: true }
}

export async function togglePlanPublicAction(formData: FormData): Promise<ActionState> {
  const { ok } = await assertStaff()
  if (!ok) return { success: false, error: "No autorizado" }

  const id = formData.get("id")
  if (typeof id !== "string" || id.trim() === "") {
    return { success: false, error: "ID inválido" }
  }

  const db = getDb()
  const [row] = await db
    .select({ id: schema.plan.id, isPublic: schema.plan.isPublic })
    .from(schema.plan)
    .where(eq(schema.plan.id, id))
    .limit(1)

  if (row == null) {
    return { success: false, error: "Plan no encontrado" }
  }

  await db
    .update(schema.plan)
    .set({ isPublic: !row.isPublic })
    .where(eq(schema.plan.id, id))

  revalidatePath("/dashboard/planes")
  revalidatePath("/dashboard/configuracion")
  revalidatePath("/dashboard/usuarios")
  revalidatePath("/")
  return { success: true }
}

export async function togglePlanAction(formData: FormData): Promise<void> {
  const { ok } = await assertStaff()
  if (!ok) return

  const id = formData.get("id")
  const isActive = formData.get("isActive") === "true"
  if (typeof id !== "string") return

  const db = getDb()
  await db.update(schema.plan).set({ isActive: !isActive }).where(eq(schema.plan.id, id))
  revalidatePath("/dashboard/planes")
  revalidatePath("/dashboard/configuracion")
  revalidatePath("/dashboard/usuarios")
  revalidatePath("/")
}

export async function deletePlanAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { ok } = await assertStaff()
  if (!ok) return { success: false, error: "No autorizado" }

  const idRaw = formData.get("id")
  if (typeof idRaw !== "string" || idRaw.trim() === "") {
    return { success: false, error: "ID inválido" }
  }
  const id = idRaw.trim()

  const db = getDb()
  const [existing] = await db
    .select({ id: schema.plan.id })
    .from(schema.plan)
    .where(eq(schema.plan.id, id))
    .limit(1)

  if (existing == null) {
    return { success: false, error: "Plan no encontrado" }
  }

  const [{ linked }] = await db
    .select({ linked: count() })
    .from(schema.subscription)
    .where(eq(schema.subscription.planId, id))

  const linkedCount = Number(linked)

  if (linkedCount > 0) {
    await db
      .update(schema.plan)
      .set({ isActive: false })
      .where(eq(schema.plan.id, id))
  } else {
    try {
      await db.delete(schema.plan).where(eq(schema.plan.id, id))
    } catch {
      await db
        .update(schema.plan)
        .set({ isActive: false })
        .where(eq(schema.plan.id, id))
    }
  }

  const [still] = await db
    .select({ id: schema.plan.id, isActive: schema.plan.isActive })
    .from(schema.plan)
    .where(eq(schema.plan.id, id))
    .limit(1)

  if (still != null && still.isActive) {
    return { success: false, error: "No se pudo borrar el plan" }
  }

  revalidatePath("/dashboard/planes")
  revalidatePath("/dashboard/configuracion")
  revalidatePath("/dashboard/usuarios")
  revalidatePath("/")
  revalidatePath("/agendar")
  return { success: true }
}

export type PlanRequestActionState = {
  success: boolean
  error?: string
  message?: string
  /** Lo que debe tras activar el plan, para pedirle el comprobante. */
  pendingPayments?: ReceiptLineDto[]
}

/** La alumna solicita un plan o renueva el que terminó, a cuenta. */
export async function requestPlanAction(
  _prev: PlanRequestActionState,
  formData: FormData,
): Promise<PlanRequestActionState> {
  const session = await getSession()
  if (session == null || session.user.role !== "alumno") {
    return { success: false, error: "No autorizado" }
  }

  const planId = formData.get("planId")
  if (typeof planId !== "string" || planId.trim() === "") {
    return { success: false, error: "Elige un plan" }
  }

  const couponCode = formData.get("couponCode")
  const db = getDb()
  const result = await requestPlan(db, {
    userId: session.user.id,
    planId: planId.trim(),
    renewal: formData.get("renewal") === "true",
    couponCode: typeof couponCode === "string" ? couponCode : null,
  })
  if (!result.ok) return { success: false, error: result.error }

  revalidatePath("/dashboard/planes")
  revalidatePath("/dashboard/reservas")
  revalidatePath("/dashboard/pagos")
  revalidatePath("/dashboard/usuarios")
  revalidatePath("/agendar")
  return {
    success: true,
    message: result.message,
    pendingPayments: await loadReceiptLineDtos(db, session.user.id).catch(() => []),
  }
}

/** Precio con cupón antes de solicitar o renovar el plan. */
export async function previewMyPlanCouponAction(
  code: string,
  planId: string,
): Promise<CouponPreview> {
  const session = await getSession()
  if (session == null || session.user.role !== "alumno") {
    return { ok: false, message: "No autorizado" }
  }
  return previewCoupon(getDb(), { code, planId, userId: session.user.id })
}
