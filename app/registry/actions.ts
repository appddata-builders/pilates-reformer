"use server"

import { getDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { eq } from "drizzle-orm"
import { normalizeBirthdateInput } from "@/lib/birthdate"
import {
  REGISTRY_EMAIL_TAKEN_ERROR,
  REGISTRY_GENERIC_ERROR,
} from "@/lib/registry-errors"
import { sendWelcomeNotification } from "@/lib/welcome-message"
import { DEFAULT_STUDIO_NAME } from "@/lib/studio-branding-constants"
import { CognitoPasswordError, EmailTakenError } from "@/lib/cognito"
import { createUserAccount } from "@/lib/user-accounts"
import { getPlanRequestState, requestPlan } from "@/lib/plan-requests"
import {
  canAccessHiddenRegistry,
  hiddenRegistrySchema,
  isRegistryPolicyComplete,
  sanitizeEmail,
  sanitizePersonName,
  sanitizePhone,
} from "@/lib/hidden-registry"

export type RegistryActionState = {
  success: boolean
  error?: string
  fieldErrors?: Record<string, string[]>
  /** Correo de la cuenta creada, para pedir el código de confirmación. */
  email?: string
  /** El plan elegido quedó activo con la cuenta. */
  planMessage?: string
  /** La cuenta se creó, pero el plan elegido no se pudo activar. */
  planError?: string
}

function getRegistryTokenFromForm(formData: FormData): string | undefined {
  const raw = formData.get("registryToken")
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  return trimmed === "" ? undefined : trimmed
}

function getPlanIdFromForm(formData: FormData): string | null {
  const raw = formData.get("planId")
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed === "" ? null : trimmed
}

export async function hiddenRegistryAction(
  _prev: RegistryActionState,
  formData: FormData,
): Promise<RegistryActionState> {
  const registryToken = getRegistryTokenFromForm(formData)
  if (!canAccessHiddenRegistry(registryToken)) {
    return { success: false, error: "Registro no disponible" }
  }

  const honeypot = formData.get("company")
  if (typeof honeypot === "string" && honeypot.trim() !== "") {
    return { success: true }
  }

  if (!isRegistryPolicyComplete(formData)) {
    return {
      success: false,
      error: "Debes aceptar las políticas, términos y condiciones para registrarte",
    }
  }

  const parsed = hiddenRegistrySchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    phone: formData.get("phone") ?? undefined,
    birthdate: formData.get("birthdate"),
    company: formData.get("company") ?? undefined,
  })

  if (!parsed.success) {
    return { success: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  if (formData.get("confirmPassword") !== parsed.data.password) {
    return { success: false, fieldErrors: { confirmPassword: ["Las contraseñas no coinciden"] } }
  }

  const name = sanitizePersonName(parsed.data.name)
  const email = sanitizeEmail(parsed.data.email)
  const phoneRaw = parsed.data.phone?.trim() ?? ""
  const phone = sanitizePhone(parsed.data.phone)

  if (phoneRaw !== "" && phone == null) {
    return {
      success: false,
      fieldErrors: { phone: ["Teléfono inválido (10 a 15 dígitos)"] },
    }
  }

  if (name.length < 2) {
    return { success: false, fieldErrors: { name: ["Nombre inválido"] } }
  }

  const birthdateRaw = (parsed.data.birthdate ?? "").trim()
  let birthdateIso: string | null = null
  if (birthdateRaw !== "") {
    birthdateIso = normalizeBirthdateInput(birthdateRaw)
    if (!birthdateIso) {
      return {
        success: false,
        fieldErrors: { birthdate: ["Usa formato AAAA-MM-DD"] },
      }
    }
  }

  const db = getDb()

  const [emailTaken] = await db
    .select({ id: schema.user.id, cognitoId: schema.user.cognitoId, role: schema.user.role })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1)

  // Una alumn@ que el estudio dio de alta sin cuenta sí se registra con su
  // correo: la cuenta se queda con lo que ya tenía apartado.
  const isGuest = emailTaken != null && emailTaken.cognitoId == null && emailTaken.role === "alumno"
  if (emailTaken != null && !isGuest) {
    return {
      success: false,
      fieldErrors: { email: [REGISTRY_EMAIL_TAKEN_ERROR] },
    }
  }

  try {
    const created = await createUserAccount(db, {
      name,
      email,
      password: parsed.data.password,
      role: "alumno",
      phone,
      birthdate: birthdateIso,
    })

    const [policy] = await db
      .select({ studioName: schema.studioPolicy.studioName })
      .from(schema.studioPolicy)
      .where(eq(schema.studioPolicy.id, "main"))
      .limit(1)

    await sendWelcomeNotification({
      userId: created.id,
      nombre: name,
      phone,
      estudio: policy?.studioName ?? DEFAULT_STUDIO_NAME,
    })

    // Si el estudio ya le tenía un plan apartado, ése es su plan: pedir otro
    // encima fallaría y confunde.
    const linkedMessage = created.claimedGuest
      ? "Encontramos lo que el estudio ya tenía registrado a tu nombre: tu plan, tus clases apartadas y tus pagos quedaron en tu cuenta."
      : undefined
    const guestHasPlan =
      created.claimedGuest && (await getPlanRequestState(db, created.id)).current != null

    // El plan se activa aquí, en el servidor y junto con la cuenta, y no al
    // confirmar el código: así no se pierde si cierra la pantalla y confirma
    // después desde el login. Un fallo del plan no deshace la cuenta.
    const planId = getPlanIdFromForm(formData)
    if (planId == null || guestHasPlan) return { success: true, email, planMessage: linkedMessage }
    try {
      const plan = await requestPlan(db, { userId: created.id, planId })
      return plan.ok
        ? {
            success: true,
            email,
            planMessage: [linkedMessage, plan.message].filter(Boolean).join(" "),
          }
        : { success: true, email, planMessage: linkedMessage, planError: plan.error }
    } catch {
      return {
        success: true,
        email,
        planError: "No pudimos activar tu plan. Puedes suscribirte al agendar tu primera clase.",
      }
    }
  } catch (e) {
    if (e instanceof EmailTakenError) {
      return {
        success: false,
        fieldErrors: { email: [REGISTRY_EMAIL_TAKEN_ERROR] },
      }
    }
    if (e instanceof CognitoPasswordError) {
      return { success: false, fieldErrors: { password: [e.message] } }
    }
    const msg = e instanceof Error ? e.message : ""
    if (msg.toLowerCase().includes("unique")) {
      return {
        success: false,
        fieldErrors: { email: [REGISTRY_EMAIL_TAKEN_ERROR] },
      }
    }
    return { success: false, error: REGISTRY_GENERIC_ERROR }
  }
}
