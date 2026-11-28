"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { CalendarPlus, Gift, Link2, Pencil, Search, Tag, Trash2, X } from "lucide-react"
import { FaWhatsapp } from "react-icons/fa6"
import { Badge } from "@/components/shared/ui/badge"
import { Button } from "@/components/shared/ui/button"
import { Card, CardContent } from "@/components/shared/ui/card"
import { Input } from "@/components/shared/ui/input"
import { ConfirmRemoveDialog } from "@/components/features/admin/confirm-remove-dialog"
import { useDbActionFeedback } from "@/components/features/admin/db-action-feedback"
import { toast } from "@/lib/hooks/use-toast"
import { formatBookingDateEs } from "@/lib/booking-slot-options"
import { formatTimeRange12h } from "@/lib/time-utils"
import { formatMxn } from "@/lib/payment-instructions"
import type { PlanOption } from "@/app/dashboard/usuarios/plan-picker-fields"
import { cancelGuestBookingAction, deleteGuestAction } from "./actions"
import { AssignPlanDialog, EditGuestDialog } from "./guest-dialogs"
import { BookGuestDialog } from "./book-guest-dialog"
import { LinkGuestDialog } from "./link-guest-dialog"
import { CourtesyDialog } from "@/components/features/admin/courtesy-dialog"

/** Lo que llega del servidor; las fechas ya vienen como texto. */
export type GuestCardData = {
  id: string
  name: string
  email: string | null
  phone: string | null
  birthdate: string | null
  notes: string | null
  trialAvailable: boolean
  plan: {
    planId: string
    name: string
    billingCycle: string
    endLabel: string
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

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
}

function whatsAppUrl(phone: string): string {
  const digits = phone.replace(/\D/g, "")
  // Un número de 10 dígitos es de México: wa.me lo necesita con el 52.
  return `https://wa.me/${digits.length === 10 ? `52${digits}` : digits}`
}

function PlanBadge(props: { plan: GuestCardData["plan"] }) {
  const plan = props.plan
  if (plan == null) return <Badge variant="outline">Sin plan</Badge>
  const classes = plan.isUnlimited
    ? "ilimitado"
    : plan.classesRemaining === 1
      ? "1 clase"
      : `${plan.classesRemaining ?? 0} clases`
  return plan.current ? (
    <Badge className="border-green-200 bg-green-100 text-green-700">
      {plan.name} · {classes} · vence {plan.endLabel}
    </Badge>
  ) : (
    <Badge className="border-orange-200 bg-orange-100 text-orange-800">
      {plan.name} venció {plan.endLabel}
      {!plan.isUnlimited && (plan.classesRemaining ?? 0) > 0 ? ` · ${classes} por usar` : ""}
    </Badge>
  )
}

function planLabelFor(plan: GuestCardData["plan"]): string {
  if (plan == null) return "Sin plan"
  if (plan.isUnlimited) return `${plan.name} · ilimitado`
  const classes = plan.classesRemaining === 1 ? "1 clase" : `${plan.classesRemaining ?? 0} clases`
  return plan.current ? `${plan.name} · ${classes}` : `${plan.name} venció · ${classes}`
}

function GuestCard(props: {
  guest: GuestCardData
  planes: PlanOption[]
  todayStr: string
  canGrantCourtesy: boolean
}) {
  const g = props.guest
  const router = useRouter()
  const { showDbActionFeedback } = useDbActionFeedback()
  const [bookOpen, setBookOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [courtesyOpen, setCourtesyOpen] = useState(false)
  const [releaseId, setReleaseId] = useState<string | null>(null)
  const releasing = g.upcoming.find((b) => b.bookingId === releaseId) ?? null

  async function release(formData: FormData) {
    const id = formData.get("id")
    const result = await cancelGuestBookingAction(typeof id === "string" ? id : "")
    if (!result.success) {
      toast({ variant: "destructive", title: "No se pudo liberar", description: result.error })
      return
    }
    toast({ title: result.message })
    showDbActionFeedback("update")
    setReleaseId(null)
    router.refresh()
  }

  async function remove(formData: FormData) {
    const result = await deleteGuestAction({ success: false }, formData)
    if (!result.success) {
      toast({ variant: "destructive", title: "No se pudo borrar", description: result.error })
      return
    }
    showDbActionFeedback("delete")
    setDeleteOpen(false)
    router.refresh()
  }

  return (
    <Card className="flex h-full flex-col border shadow-sm">
      <CardContent className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-base font-semibold">{g.name}</h3>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {g.phone ? (
                <a
                  href={whatsAppUrl(g.phone)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono hover:text-foreground"
                >
                  <FaWhatsapp className="h-3.5 w-3.5 text-[#25D366]" aria-hidden />
                  {g.phone}
                </a>
              ) : (
                <span>Sin teléfono</span>
              )}
              <span className="break-all">{g.email ?? "Sin correo"}</span>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-destructive hover:text-destructive"
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 className="h-4 w-4" />
            <span className="sr-only">Borrar</span>
          </Button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <PlanBadge plan={g.plan} />
          {g.pendingAmount > 0 ? (
            <Badge className="border-amber-200 bg-amber-100 text-amber-900">
              Debe {formatMxn(g.pendingAmount)}
            </Badge>
          ) : null}
          {g.trialAvailable ? (
            <Badge variant="outline" className="text-muted-foreground">
              Clase muestra disponible
            </Badge>
          ) : null}
        </div>

        {g.notes ? <p className="text-xs text-muted-foreground">{g.notes}</p> : null}

        <div className="space-y-1.5">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Próximas clases
          </p>
          {g.upcoming.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ninguna apartada.</p>
          ) : (
            <ul className="space-y-1">
              {g.upcoming.map((b) => (
                <li key={b.bookingId} className="flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0">
                    <span className="first-letter:uppercase">{formatBookingDateEs(b.dateStr)}</span>
                    <span className="text-muted-foreground">
                      {" · "}
                      {formatTimeRange12h(b.startTime, b.endTime)}
                      {b.trialClass ? " · muestra" : ""}
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => setReleaseId(b.bookingId)}
                  >
                    <X className="h-4 w-4" />
                    <span className="sr-only">Liberar</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-auto grid grid-cols-2 gap-2 pt-2">
          <Button type="button" size="sm" className="col-span-2 gap-2" onClick={() => setBookOpen(true)}>
            <CalendarPlus className="h-4 w-4" />
            Apartar clase
          </Button>
          <Button type="button" size="sm" variant="outline" className="gap-2" onClick={() => setPlanOpen(true)}>
            <Tag className="h-4 w-4" />
            {g.plan == null ? "Suscribir" : "Plan"}
          </Button>
          <Button type="button" size="sm" variant="outline" className="gap-2" onClick={() => setEditOpen(true)}>
            <Pencil className="h-4 w-4" />
            Editar
          </Button>
          {props.canGrantCourtesy ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="col-span-2 gap-2"
              onClick={() => setCourtesyOpen(true)}
            >
              <Gift className="h-4 w-4" />
              Dar cortesía
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="col-span-2 gap-2 text-muted-foreground"
            onClick={() => setLinkOpen(true)}
          >
            <Link2 className="h-4 w-4" />
            Ya tiene cuenta: vincular
          </Button>
        </div>
      </CardContent>

      <BookGuestDialog
        guestId={g.id}
        guestName={g.name}
        todayStr={props.todayStr}
        open={bookOpen}
        onOpenChange={setBookOpen}
      />
      <EditGuestDialog guest={g} open={editOpen} onOpenChange={setEditOpen} />
      <AssignPlanDialog
        guestId={g.id}
        guestName={g.name}
        planes={props.planes}
        currentPlan={g.plan}
        open={planOpen}
        onOpenChange={setPlanOpen}
      />
      <LinkGuestDialog guestId={g.id} guestName={g.name} open={linkOpen} onOpenChange={setLinkOpen} />
      {props.canGrantCourtesy ? (
        <CourtesyDialog
          open={courtesyOpen}
          onOpenChange={setCourtesyOpen}
          target={{ id: g.id, name: g.name, planLabel: planLabelFor(g.plan) }}
        />
      ) : null}
      <ConfirmRemoveDialog
        open={releasing != null}
        onOpenChange={(open) => {
          if (!open) setReleaseId(null)
        }}
        title="¿Liberar este lugar?"
        description={
          releasing == null
            ? ""
            : `${g.name} deja su lugar del ${formatBookingDateEs(releasing.dateStr)} a las ${formatTimeRange12h(releasing.startTime, releasing.endTime)}. Si la cubría su plan, la clase regresa; si era un adeudo, se cancela.`
        }
        confirmLabel="Sí, liberar"
        clientFormAction={release}
        hiddenFields={[{ name: "id", value: releaseId ?? "" }]}
      />
      <ConfirmRemoveDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`¿Borrar a ${g.name}?`}
        description="Se borran su plan, sus clases apartadas y sus adeudos. Si ya pagó algo no se puede borrar: vincúlala a su cuenta cuando se registre."
        confirmLabel="Sí, borrar"
        clientFormAction={remove}
        hiddenFields={[{ name: "id", value: g.id }]}
      />
    </Card>
  )
}

export function GuestsClient(props: {
  guests: GuestCardData[]
  planes: PlanOption[]
  todayStr: string
  canGrantCourtesy: boolean
}) {
  const [query, setQuery] = useState("")
  const q = normalize(query)
  const visible =
    q === ""
      ? props.guests
      : props.guests.filter((g) =>
          [g.name, g.email ?? "", g.phone ?? "", g.plan?.name ?? ""].some((v) => normalize(v).includes(q)),
        )

  return (
    <div className="space-y-4">
      {props.guests.length > 0 ? (
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por nombre, teléfono, correo o plan…"
            aria-label="Buscar personas sin cuenta"
            className="pl-9"
          />
        </div>
      ) : null}

      {props.guests.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card px-6 py-16 text-center text-sm text-muted-foreground">
          Nadie por aquí todavía. Agrega a quien te escribe por WhatsApp o llega al estudio sin cuenta
          para apartarle su clase.
        </div>
      ) : visible.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Nadie coincide con «{query.trim()}».
        </p>
      ) : (
        <div data-tour="page-table" className="grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((guest) => (
            <GuestCard
              key={guest.id}
              guest={guest}
              planes={props.planes}
              todayStr={props.todayStr}
              canGrantCourtesy={props.canGrantCourtesy}
            />
          ))}
        </div>
      )}
    </div>
  )
}
