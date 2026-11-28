"use server"

import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/session"
import { getDb } from "@/lib/db"
import { routes } from "@/lib/routes"
import { canDoStaffAction } from "@/lib/staff-access.server"
import { STAFF_ACTION_CANCEL_CLASS, STAFF_ACTION_COURTESY } from "@/lib/nav-permissions"
import {
  courtesyGrantStaffSentence,
  formatClassCount,
  grantCourtesyClasses,
} from "@/lib/courtesy"
import {
  cancelClassByStudio,
  describeStudioCancelSummary,
} from "@/lib/studio-class-cancellation"
import { searchAttendanceCandidates, type AttendanceCandidate } from "@/lib/coach-attendance"

export type StaffActionResult = { success: true; message: string } | { success: false; error: string }

/** Todo lo que muestra planes, reservas o clases de una alumna. */
const AFFECTED_PATHS = [
  routes.clases,
  routes.reservas,
  routes.calendario,
  routes.coachSchedule,
  routes.coachAttendance,
  routes.sinCuenta,
  routes.usuarios,
  routes.planes,
  routes.historico,
  routes.reportes,
  routes.agendar,
]

function revalidateAffected(userId?: string) {
  for (const path of AFFECTED_PATHS) revalidatePath(path)
  if (userId != null) revalidatePath(routes.usuarioDetail(userId))
}

async function staffActor(action: typeof STAFF_ACTION_CANCEL_CLASS | typeof STAFF_ACTION_COURTESY) {
  const session = await getSession()
  if (session == null || !(await canDoStaffAction(session.user.role, action))) return null
  return {
    id: session.user.id,
    name: session.user.name?.trim() || session.user.email || "Staff",
  }
}

/**
 * El estudio cancela una clase en una fecha: cancela todas sus reservas sin
 * importar la anticipación, compensa a cada alumna y le avisa.
 */
export async function cancelClassByStudioAction(input: {
  scheduleSlotId: string
  dateStr: string
  reason: string
}): Promise<StaffActionResult> {
  const actor = await staffActor(STAFF_ACTION_CANCEL_CLASS)
  if (actor == null) return { success: false, error: "No tienes permiso para cancelar clases" }
  if (
    typeof input?.scheduleSlotId !== "string" ||
    typeof input.dateStr !== "string" ||
    typeof input.reason !== "string"
  ) {
    return { success: false, error: "Datos inválidos" }
  }

  const result = await cancelClassByStudio(getDb(), {
    scheduleSlotId: input.scheduleSlotId,
    dateStr: input.dateStr,
    reason: input.reason,
    actor,
  })
  if (!result.ok) return { success: false, error: result.error }

  revalidateAffected()
  return { success: true, message: describeStudioCancelSummary(result.summary) }
}

/** Clases de cortesía para una alumn@, con o sin cuenta. */
export async function grantCourtesyAction(input: {
  userId: string
  classes: number
  reason: string
}): Promise<StaffActionResult> {
  const actor = await staffActor(STAFF_ACTION_COURTESY)
  if (actor == null) return { success: false, error: "No tienes permiso para dar cortesías" }
  if (
    typeof input?.userId !== "string" ||
    typeof input.classes !== "number" ||
    typeof input.reason !== "string"
  ) {
    return { success: false, error: "Datos inválidos" }
  }

  const result = await grantCourtesyClasses(getDb(), {
    userId: input.userId,
    classes: input.classes,
    reason: input.reason,
    actor,
  })
  if (!result.ok) return { success: false, error: result.error }

  revalidateAffected(input.userId)
  return {
    success: true,
    message: `Listo: ${formatClassCount(result.classes)} de cortesía. ${courtesyGrantStaffSentence(result)}`,
  }
}

/** Alumn@s por nombre o correo, con o sin cuenta, para darles una cortesía. */
export async function searchCourtesyCandidatesAction(query: string): Promise<AttendanceCandidate[]> {
  if ((await staffActor(STAFF_ACTION_COURTESY)) == null) return []
  if (typeof query !== "string") return []
  return searchAttendanceCandidates(getDb(), query.slice(0, 120))
}
