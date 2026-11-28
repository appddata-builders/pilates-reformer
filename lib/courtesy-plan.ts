/**
 * Paquete interno "Cortesía": las clases que el estudio regala a quien no tiene
 * un plan donde sumarlas. Vale $0, no se vende (está inactivo, así que no sale
 * en ningún catálogo) y dura 30 días. A diferencia de un plan pagado, sus clases
 * sí caducan: vencido ya no se reserva con él ni pasan al plan siguiente.
 */
export const COURTESY_PLAN_ID = "plan-cortesia"
export const COURTESY_PLAN_NAME = "Cortesía"
export const COURTESY_DURATION_DAYS = 30
/** Tope por movimiento, para que un error de dedo no regale un paquete entero. */
export const MAX_COURTESY_CLASSES = 10

export function isCourtesyPlanId(planId: string | null | undefined): boolean {
  return planId === COURTESY_PLAN_ID
}
