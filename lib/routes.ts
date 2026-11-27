export const routes = {
  registry: "/registry",
  login: "/login",
  recuperarPassword: "/recuperar-password",
  restablecerPassword: "/restablecer-password",
  agendar: "/agendar",
  dashboard: "/dashboard",
  cuenta: "/dashboard",
  usuarios: "/dashboard/usuarios",
  usuarioDetail: (id: string) => `/dashboard/usuarios/${id}`,
  sinCuenta: "/dashboard/sin-cuenta",
  clases: "/dashboard/clases",
  reservas: "/dashboard/reservas",
  pagos: "/dashboard/pagos",
  planes: "/dashboard/planes",
  cupones: "/dashboard/cupones",
  coaches: "/dashboard/coaches",
  coachAttendance: "/dashboard/coaches/attendance",
  coachSchedule: "/dashboard/coaches/schedule",
  reportes: "/dashboard/reportes",
  politica: "/dashboard/politica",
  configuracion: "/dashboard/configuracion",
  calendario: "/dashboard/calendario",
  historico: "/dashboard/historico",
} as const

/** Secciones de la página principal a las que se enlaza desde el panel. */
export const siteSections = {
  planes: "/#planes",
} as const
