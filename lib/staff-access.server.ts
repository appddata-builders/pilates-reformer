import "server-only"

import { cache } from "react"
import { isNavAllowed, isStaffActionAllowed, type StaffActionKey } from "@/lib/nav-permissions"
import { loadNavPermissions } from "@/lib/nav-permissions.server"

/** Módulos del panel cuyas acciones de escritura se pueden delegar a un coach. */
export type StaffModule =
  | "usuarios"
  | "clases"
  | "pagos"
  | "planes"
  | "cupones"
  | "calendario"
  | "configuracion"
  | "sin-cuenta"

const loadPermissionsOnce = cache(loadNavPermissions)

/**
 * Quién puede hacer cambios en un módulo: admin y root siempre; un coach cuando
 * el admin le dio ese módulo en Configuración → Permisos. Antes las acciones
 * exigían admin o root aunque el coach viera el módulo en su menú, así que todo
 * le respondía "No autorizado".
 */
export async function canManageModule(
  role: string | null | undefined,
  module: StaffModule,
): Promise<boolean> {
  if (role === "admin" || role === "root") return true
  if (role !== "coach") return false
  return isNavAllowed(await loadPermissionsOnce(), module, "coach")
}

/**
 * Acciones sueltas del staff (cancelar una clase, dar cortesías): admin y root
 * siempre; un coach mientras su casilla siga marcada en Configuración →
 * Permisos. Vienen marcadas de fábrica.
 */
export async function canDoStaffAction(
  role: string | null | undefined,
  action: StaffActionKey,
): Promise<boolean> {
  if (role === "admin" || role === "root") return true
  if (role !== "coach") return false
  return isStaffActionAllowed(await loadPermissionsOnce(), action, role)
}
