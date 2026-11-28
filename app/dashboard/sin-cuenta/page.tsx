export const dynamic = "force-dynamic"

import { asc, eq } from "drizzle-orm"
import { getSession } from "@/lib/session"
import { canDoStaffAction, canManageModule } from "@/lib/staff-access.server"
import { STAFF_ACTION_COURTESY } from "@/lib/nav-permissions"
import { getDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { PageHeader } from "@/components/features/admin/page-header"
import { NoAccessPanel } from "@/components/features/admin/no-access-panel"
import { sortPlansByDisplayOrder } from "@/lib/site/plans"
import { localTodayStr } from "@/lib/booking-slot-options"
import { listGuestAlumnos } from "@/lib/guest-alumnos"
import { ALUMNO_ROLE_LABEL } from "@/lib/user-role"
import { NewGuestDialog } from "./guest-dialogs"
import { GuestsClient, type GuestCardData } from "./guests-client"

/**
 * Alumn@s sin cuenta: la coach o el admin las da de alta con su nombre y
 * teléfono, las suscribe a un plan y les aparta clases. Cuando se registran
 * con el mismo correo, su cuenta se queda con todo; con otro, se vinculan aquí.
 */
export default async function SinCuentaPage() {
  const session = await getSession()
  if (session == null || !(await canManageModule(session.user.role, "sin-cuenta"))) {
    return <NoAccessPanel />
  }

  const canGrantCourtesy = await canDoStaffAction(session.user.role, STAFF_ACTION_COURTESY)
  const db = getDb()
  const [guests, planRows] = await Promise.all([
    listGuestAlumnos(db),
    db
      .select({
        id: schema.plan.id,
        name: schema.plan.name,
        priceMxn: schema.plan.priceMxn,
        planType: schema.plan.planType,
      })
      .from(schema.plan)
      .where(eq(schema.plan.isActive, true))
      .orderBy(asc(schema.plan.name)),
  ])

  const planes = sortPlansByDisplayOrder(planRows.filter((p) => p.planType !== "add_on"))

  const cards: GuestCardData[] = guests.map((g) => ({
    id: g.id,
    name: g.name,
    email: g.email,
    phone: g.phone,
    birthdate: g.birthdate,
    notes: g.notes,
    trialAvailable: g.trialAvailable,
    plan:
      g.plan == null
        ? null
        : {
            planId: g.plan.planId,
            name: g.plan.name,
            billingCycle: g.plan.billingCycle,
            endLabel: g.plan.endDate.toLocaleDateString("es-MX", { day: "numeric", month: "short" }),
            current: g.plan.current,
            classesRemaining: g.plan.classesRemaining,
            isUnlimited: g.plan.isUnlimited,
          },
    pendingAmount: g.pendingAmount,
    upcoming: g.upcoming,
  }))

  const count = guests.length
  return (
    <div className="space-y-6 p-6">
      <PageHeader
        title={`${ALUMNO_ROLE_LABEL}s sin cuenta`}
        description={`${count} ${count === 1 ? "persona" : "personas"} · apártales clases sin que se registren`}
      >
        <NewGuestDialog planes={planes} />
      </PageHeader>

      <div className="rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        Agrega a la persona con su teléfono y, si lo sabes, su correo. Puedes suscribirla a un plan
        y apartarle clases como a cualquier {ALUMNO_ROLE_LABEL.toLowerCase()}; sus reservas, pagos y
        asistencia aparecen en Reservas, Pagos y Horario. Cuando cree su cuenta con ese mismo correo,
        todo pasa a su cuenta solo; si usa otro correo, vincúlala desde su tarjeta.
      </div>

      <GuestsClient
        guests={cards}
        planes={planes}
        todayStr={localTodayStr()}
        canGrantCourtesy={canGrantCourtesy}
      />
    </div>
  )
}
