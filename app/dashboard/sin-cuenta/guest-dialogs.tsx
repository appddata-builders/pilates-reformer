"use client"

import { useActionState, useState } from "react"
import { useRouter } from "next/navigation"
import { UserRoundPlus } from "lucide-react"
import { Button } from "@/components/shared/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/shared/ui/dialog"
import { Input } from "@/components/shared/ui/input"
import { Label } from "@/components/shared/ui/label"
import { Textarea } from "@/components/shared/ui/textarea"
import { DbActionSuccessEffect } from "@/components/features/admin/db-action-feedback"
import { PlanPickerFields, type PlanOption } from "@/app/dashboard/usuarios/plan-picker-fields"
import {
  assignGuestPlanAction,
  createGuestAction,
  previewGuestCouponAction,
  updateGuestAction,
  type GuestActionState,
} from "./actions"

const initial: GuestActionState = { success: false }

export type GuestFormData = {
  id: string
  name: string
  phone: string | null
  email: string | null
  birthdate: string | null
  notes: string | null
}

function FieldError(props: { errors?: string[] }) {
  if (props.errors == null || props.errors.length === 0) return null
  return <p className="text-sm text-destructive">{props.errors[0]}</p>
}

/** Datos de contacto; sólo el nombre es obligatorio. */
function GuestFields(props: { idPrefix: string; state: GuestActionState; guest?: GuestFormData }) {
  const g = props.guest
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${props.idPrefix}-name`}>Nombre completo</Label>
        <Input id={`${props.idPrefix}-name`} name="name" required defaultValue={g?.name ?? ""} />
        <FieldError errors={props.state.fieldErrors?.name} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${props.idPrefix}-phone`}>Teléfono (WhatsApp)</Label>
        <Input
          id={`${props.idPrefix}-phone`}
          name="phone"
          type="tel"
          placeholder="5512345678"
          defaultValue={g?.phone ?? ""}
        />
        <FieldError errors={props.state.fieldErrors?.phone} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${props.idPrefix}-email`}>Correo (opcional)</Label>
        <Input
          id={`${props.idPrefix}-email`}
          name="email"
          type="email"
          defaultValue={g?.email ?? ""}
        />
        <p className="text-xs text-muted-foreground">
          Si se registra con este correo, su cuenta se queda con su plan, sus clases y sus pagos.
        </p>
        <FieldError errors={props.state.fieldErrors?.email} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${props.idPrefix}-birthdate`}>Fecha de cumpleaños (opcional)</Label>
        <Input
          id={`${props.idPrefix}-birthdate`}
          name="birthdate"
          type="date"
          defaultValue={g?.birthdate?.slice(0, 10) ?? ""}
        />
        <FieldError errors={props.state.fieldErrors?.birthdate} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${props.idPrefix}-notes`}>Notas</Label>
        <Textarea
          id={`${props.idPrefix}-notes`}
          name="notes"
          rows={2}
          placeholder="Cómo llegó, preferencias, lesiones…"
          defaultValue={g?.notes ?? ""}
        />
      </div>
    </>
  )
}

/** Alta de alguien sin cuenta, con su plan si ya lo eligió. */
export function NewGuestDialog(props: { planes: PlanOption[] }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [formKey, setFormKey] = useState(0)
  // Se cierra desde la acción, no desde un efecto: así no hay un render de más.
  const [state, action, pending] = useActionState(
    async (prev: GuestActionState, formData: FormData) => {
      const result = await createGuestAction(prev, formData)
      if (result.success) {
        setOpen(false)
        setFormKey((k) => k + 1)
        router.refresh()
      }
      return result
    },
    initial,
  )

  return (
    <>
      <DbActionSuccessEffect success={state.success} kind="create" />
      <Button className="gap-2" onClick={() => setOpen(true)}>
        <UserRoundPlus className="h-4 w-4" />
        Agregar persona
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] max-w-md flex-col gap-0 p-0">
          <DialogHeader className="shrink-0 border-b px-6 py-4">
            <DialogTitle>Persona sin cuenta</DialogTitle>
            <DialogDescription>
              Para apartarle clases a quien todavía no se registra. No necesita contraseña.
            </DialogDescription>
          </DialogHeader>
          <form key={formKey} action={action} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
              <GuestFields idPrefix="new-guest" state={state} />
              <div className="space-y-4 border-t pt-4">
                <p className="text-sm font-medium">Suscripción (opcional)</p>
                <PlanPickerFields
                  idPrefix="new-guest"
                  planes={props.planes}
                  showStartDate
                  previewCoupon={previewGuestCouponAction}
                />
                <p className="text-xs text-muted-foreground">
                  El plan queda activo con su pago pendiente; lo confirmas en Pagos al recibirlo.
                </p>
              </div>
              {state.error ? <p className="text-sm text-destructive">{state.error}</p> : null}
            </div>
            <div className="shrink-0 border-t px-6 py-4">
              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? "Guardando…" : "Registrar persona"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function EditGuestDialog(props: {
  guest: GuestFormData
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const [state, action, pending] = useActionState(
    async (prev: GuestActionState, formData: FormData) => {
      const result = await updateGuestAction(prev, formData)
      if (result.success) {
        props.onOpenChange(false)
        router.refresh()
      }
      return result
    },
    initial,
  )

  return (
    <>
      <DbActionSuccessEffect success={state.success} kind="update" />
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogContent className="flex max-h-[85vh] max-w-md flex-col gap-0 p-0">
          <DialogHeader className="shrink-0 border-b px-6 py-4">
            <DialogTitle>Editar datos</DialogTitle>
          </DialogHeader>
          <form action={action} className="flex min-h-0 flex-1 flex-col">
            <input type="hidden" name="id" value={props.guest.id} />
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
              <GuestFields idPrefix={`edit-guest-${props.guest.id}`} state={state} guest={props.guest} />
              {state.error ? <p className="text-sm text-destructive">{state.error}</p> : null}
            </div>
            <div className="shrink-0 border-t px-6 py-4">
              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? "Guardando…" : "Guardar cambios"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Suscribir, cambiar o renovar el plan de la persona. */
export function AssignPlanDialog(props: {
  guestId: string
  guestName: string
  planes: PlanOption[]
  /** Plan vigente o vencido: elegirlo de nuevo lo renueva si ya venció. */
  currentPlan: { planId: string; name: string; current: boolean; billingCycle: string } | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const [state, action, pending] = useActionState(
    async (prev: GuestActionState, formData: FormData) => {
      const result = await assignGuestPlanAction(prev, formData)
      if (result.success) {
        props.onOpenChange(false)
        router.refresh()
      }
      return result
    },
    initial,
  )

  const current = props.currentPlan
  return (
    <>
      <DbActionSuccessEffect success={state.success} kind="update" />
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Plan de {props.guestName}</DialogTitle>
            <DialogDescription>
              {current == null
                ? "Elige su plan. Queda activo con su pago pendiente."
                : current.current
                  ? `Tiene ${current.name} vigente. Elegir otro plan lo cambia.`
                  : `Su ${current.name} ya venció. Elegirlo de nuevo lo renueva; las clases que le quedaban pasan al nuevo periodo.`}
            </DialogDescription>
          </DialogHeader>
          <form action={action} className="space-y-4">
            <input type="hidden" name="id" value={props.guestId} />
            <PlanPickerFields
              idPrefix={`plan-guest-${props.guestId}`}
              planes={props.planes}
              defaultPlanId={current != null && !current.current ? current.planId : ""}
              defaultBillingCycle={current?.billingCycle}
              showStartDate
              userId={props.guestId}
              previewCoupon={previewGuestCouponAction}
              requirePlan
            />
            {state.error ? <p className="text-sm text-destructive">{state.error}</p> : null}
            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? "Guardando…" : "Guardar plan"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
