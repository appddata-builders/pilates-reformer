"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/session"
import { canManageModule } from "@/lib/staff-access.server"
import { getDb } from "@/lib/db"
import { routes } from "@/lib/routes"
import { normalizeBirthdateInput } from "@/lib/birthdate"
import { sanitizePhone } from "@/lib/hidden-registry"
import { applyUserPlan } from "@/lib/activate-subscription"
import { checkCoupon, previewCoupon, type CouponPreview } from "@/lib/coupons"
import { cancelBookingById } from "@/lib/booking-service"
import {
  createGuestAlumno,
  deleteGuestAlumno,
  findGuestAlumno,
  mergeGuestIntoAccount,
  searchAlumnoAccounts,
  updateGuestAlumno,
  type GuestInput,
} from "@/lib/guest-alumnos"
import {
  bookClassForAlumno,
  loadStaffBookingDay,
  type StaffBookingDay,
  type StaffBookingResult,
} from "@/lib/staff-booking"

export type GuestActionState = {
  success: boolean
  error?: string
  fieldErrors?: Record<string, string[]>
  message?: string
}

/** Coach y admin por defecto; Configuración → Permisos puede quitárselo al coach. */
async function requireStaff() {
  const session = await getSession()
  const ok = session != null && (await canManageModule(session.user.role, "sin-cuenta"))
  return ok ? session : null
}

// Todo lo que muestra a estas personas: la sección y las listas donde también
// aparecen sus reservas, planes y pagos.
function revalidateGuestViews() {
  for (const path of [
    routes.sinCuenta,
    routes.usuarios,
    routes.reservas,
    routes.pagos,
    routes.historico,
    routes.coachSchedule,
    routes.coachAttendance,
    routes.agendar,
  ]) {
    revalidatePath(path)
  }
}

const guestSchema = z.object({
  name: z.string().trim().min(2, "Escribe su nombre"),
  phone: z.string().optional(),
  email: z.string().trim().email("Correo inválido").or(z.literal("")).optional(),
  birthdate: z.string().optional(),
  notes: z.string().optional(),
})

type ParsedGuest = { ok: true; input: GuestInput } | { ok: false; state: GuestActionState }

function parseGuestForm(formData: FormData): ParsedGuest {
  const parsed = guestSchema.safeParse({
    name: formData.get("name"),
    phone: formData.get("phone") ?? undefined,
    email: formData.get("email") ?? undefined,
    birthdate: formData.get("birthdate") ?? undefined,
    notes: formData.get("notes") ?? undefined,
  })
  if (!parsed.success) {
    return { ok: false, state: { success: false, fieldErrors: parsed.error.flatten().fieldErrors } }
  }

  const phoneRaw = parsed.data.phone?.trim() ?? ""
  const phone = sanitizePhone(phoneRaw)
  if (phoneRaw !== "" && phone == null) {
    return {
      ok: false,
      state: { success: false, fieldErrors: { phone: ["Teléfono inválido (10 a 15 dígitos)"] } },
    }
  }

  const birthdateRaw = parsed.data.birthdate?.trim() ?? ""
  const birthdate = birthdateRaw === "" ? null : normalizeBirthdateInput(birthdateRaw)
  if (birthdateRaw !== "" && birthdate == null) {
    return {
      ok: false,
      state: { success: false, fieldErrors: { birthdate: ["Usa formato AAAA-MM-DD o DD/MM/AAAA"] } },
    }
  }

  const notes = parsed.data.notes?.trim() ?? ""
  return {
    ok: true,
    input: {
      name: parsed.data.name,
      phone,
      email: parsed.data.email?.trim() || null,
      birthdate,
      notes: notes === "" ? null : notes,
    },
  }
}

function readPlanFields(formData: FormData) {
  const text = (key: string) => {
    const raw = formData.get(key)
    return typeof raw === "string" ? raw.trim() : ""
  }
  const startStr = text("startDate")
  return {
    planId: text("planId"),
    billingCycle: text("billingCycle") || "mensual",
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(startStr) ? new Date(`${startStr}T12:00:00`) : undefined,
    couponCode: text("couponCode") || null,
  }
}

export async function createGuestAction(
  _prev: GuestActionState,
  formData: FormData,
): Promise<GuestActionState> {
  const session = await requireStaff()
  if (session == null) return { success: false, error: "No autorizado" }

  const parsed = parseGuestForm(formData)
  if (!parsed.ok) return parsed.state

  const db = getDb()
  const plan = readPlanFields(formData)
  if (plan.couponCode != null) {
    if (plan.planId === "") return { success: false, error: "Elige un plan para aplicar el cupón" }
    const coupon = await checkCoupon(db, plan.couponCode, { userId: null })
    if (!coupon.ok) return { success: false, error: coupon.message }
  }

  const created = await createGuestAlumno(db, parsed.input)
  if (!created.ok) return { success: false, error: created.error }

  if (plan.planId !== "") {
    const applied = await applyUserPlan(db, {
      userId: created.id,
      planId: plan.planId,
      billingCycle: plan.billingCycle,
      startDate: plan.startDate,
      couponCode: plan.couponCode,
      actor: session.user.name ?? session.user.id,
    })
    if (!applied.ok) {
      // Sin cuenta de por medio, deshacer el alta es borrar la fila: así el
      // staff corrige el plan y reintenta sin encontrarse un duplicado.
      await deleteGuestAlumno(db, created.id)
      return { success: false, error: applied.error }
    }
  }

  revalidateGuestViews()
  return { success: true, message: `${parsed.input.name} quedó registrada. Ya puedes apartarle clases.` }
}

export async function updateGuestAction(
  _prev: GuestActionState,
  formData: FormData,
): Promise<GuestActionState> {
  const session = await requireStaff()
  if (session == null) return { success: false, error: "No autorizado" }

  const id = formData.get("id")
  if (typeof id !== "string" || id === "") return { success: false, error: "Persona no válida" }

  const parsed = parseGuestForm(formData)
  if (!parsed.ok) return parsed.state

  const updated = await updateGuestAlumno(getDb(), id, parsed.input)
  if (!updated.ok) return { success: false, error: updated.error }

  revalidateGuestViews()
  return { success: true, message: "Cambios guardados." }
}

/**
 * Suscribe a la persona a un plan, con las reglas de Usuarios
 * (applyUserPlan): un plan distinto cambia el actual, el mismo ya vencido lo
 * renueva y el mismo vigente no hace nada. Va aparte de editar sus datos para
 * que corregir un teléfono nunca renueve ni dé de baja un plan.
 */
export async function assignGuestPlanAction(
  _prev: GuestActionState,
  formData: FormData,
): Promise<GuestActionState> {
  const session = await requireStaff()
  if (session == null) return { success: false, error: "No autorizado" }

  const id = formData.get("id")
  if (typeof id !== "string" || id === "") return { success: false, error: "Persona no válida" }

  const db = getDb()
  const guest = await findGuestAlumno(db, id)
  if (guest == null) return { success: false, error: "Esta persona ya tiene cuenta o ya no existe." }

  const plan = readPlanFields(formData)
  if (plan.planId === "") return { success: false, error: "Elige un plan" }

  const applied = await applyUserPlan(db, {
    userId: id,
    planId: plan.planId,
    billingCycle: plan.billingCycle,
    startDate: plan.startDate,
    couponCode: plan.couponCode,
    actor: session.user.name ?? session.user.id,
  })
  if (!applied.ok) return { success: false, error: applied.error }

  revalidateGuestViews()
  return { success: true, message: `Plan guardado para ${guest.name}.` }
}

export async function deleteGuestAction(
  _prev: GuestActionState,
  formData: FormData,
): Promise<GuestActionState> {
  const session = await requireStaff()
  if (session == null) return { success: false, error: "No autorizado" }

  const id = formData.get("id")
  if (typeof id !== "string" || id === "") return { success: false, error: "Persona no válida" }

  const result = await deleteGuestAlumno(getDb(), id)
  if (!result.ok) return { success: false, error: result.error }

  revalidateGuestViews()
  return { success: true }
}

/** Precio con cupón al asignar un plan desde esta sección. */
export async function previewGuestCouponAction(
  code: string,
  planId: string,
  userId: string | null,
): Promise<CouponPreview> {
  if ((await requireStaff()) == null) return { ok: false, message: "No autorizado" }
  return previewCoupon(getDb(), { code, planId, userId })
}

export async function loadGuestBookingDayAction(userId: string, dateStr: string): Promise<StaffBookingDay> {
  if ((await requireStaff()) == null) return { ok: false, error: "No autorizado" }
  if (typeof userId !== "string" || typeof dateStr !== "string") {
    return { ok: false, error: "Datos inválidos" }
  }
  return loadStaffBookingDay(getDb(), { userId, dateStr })
}

export async function bookGuestClassAction(input: {
  userId: string
  scheduleSlotId: string
  dateStr: string
  useTrialClass: boolean
}): Promise<StaffBookingResult> {
  if ((await requireStaff()) == null) return { ok: false, error: "No autorizado" }
  if (
    typeof input?.userId !== "string" ||
    typeof input.scheduleSlotId !== "string" ||
    typeof input.dateStr !== "string"
  ) {
    return { ok: false, error: "Datos inválidos" }
  }

  const result = await bookClassForAlumno(getDb(), {
    userId: input.userId,
    scheduleSlotId: input.scheduleSlotId,
    dateStr: input.dateStr,
    useTrialClass: input.useTrialClass === true,
  })
  if (result.ok) revalidateGuestViews()
  return result
}

/** Libera un lugar apartado desde esta sección. */
export async function cancelGuestBookingAction(
  bookingId: string,
): Promise<{ success: boolean; error?: string; message?: string }> {
  const session = await requireStaff()
  if (session == null) return { success: false, error: "No autorizado" }
  if (typeof bookingId !== "string" || bookingId === "") {
    return { success: false, error: "Reserva no válida" }
  }

  const result = await cancelBookingById(getDb(), bookingId, {
    bypassPolicy: session.user.role === "root",
  })
  if (!result.ok) return { success: false, error: result.message }

  revalidateGuestViews()
  return {
    success: true,
    message: result.restoredTrial
      ? "Lugar liberado; su clase muestra quedó disponible otra vez."
      : result.restoredClass
        ? "Lugar liberado; la clase regresó a su plan."
        : result.voidedChargeAmount > 0
          ? "Lugar liberado y se canceló el cobro pendiente de esa clase."
          : "Lugar liberado.",
  }
}

export async function searchAccountsForLinkAction(
  query: string,
): Promise<{ id: string; name: string; email: string | null }[]> {
  if ((await requireStaff()) == null) return []
  if (typeof query !== "string") return []
  return searchAlumnoAccounts(getDb(), query.slice(0, 120))
}

export async function linkGuestToAccountAction(input: {
  guestId: string
  accountId: string
}): Promise<{ success: boolean; error?: string; message?: string }> {
  const session = await requireStaff()
  if (session == null) return { success: false, error: "No autorizado" }
  if (typeof input?.guestId !== "string" || typeof input.accountId !== "string") {
    return { success: false, error: "Datos inválidos" }
  }

  const db = getDb()
  const guest = await findGuestAlumno(db, input.guestId)
  const result = await mergeGuestIntoAccount(db, {
    guestId: input.guestId,
    accountId: input.accountId,
    actor: session.user.name ?? session.user.id,
  })
  if (!result.ok) return { success: false, error: result.error }

  revalidateGuestViews()
  revalidatePath(routes.usuarioDetail(input.accountId))
  return {
    success: true,
    message: `Todo lo de ${guest?.name ?? "esta persona"} pasó a la cuenta de ${result.accountName}.`,
  }
}
