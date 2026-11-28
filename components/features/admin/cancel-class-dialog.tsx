"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { CloudRain } from "lucide-react"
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
import { useDbActionFeedback } from "@/components/features/admin/db-action-feedback"
import { toast } from "@/lib/hooks/use-toast"
import { formatBookingDateEs } from "@/lib/booking-slot-options"
import { cancelClassByStudioAction } from "@/app/dashboard/staff-actions"

/**
 * El estudio cancela una clase en una fecha (lluvia, falta de coach…). Cancela
 * todas sus reservas sin importar la anticipación, regresa la clase a cada
 * alumna y le avisa en su panel.
 */
export function CancelClassDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  scheduleSlotId: string
  dateStr: string
  /** "Reformer · 7:00 a. m." */
  classLabel: string
  /** Reservas confirmadas en esa fecha, si se conocen. */
  bookedCount?: number
  onDone?: () => void
}) {
  const router = useRouter()
  const { showDbActionFeedback } = useDbActionFeedback()
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function close(nextOpen: boolean) {
    if (!nextOpen) {
      setReason("")
      setError(null)
    }
    props.onOpenChange(nextOpen)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (saving || reason.trim().length < 3) return
    setSaving(true)
    setError(null)
    try {
      const result = await cancelClassByStudioAction({
        scheduleSlotId: props.scheduleSlotId,
        dateStr: props.dateStr,
        reason,
      })
      if (!result.success) {
        setError(result.error)
        return
      }
      toast({ title: "Clase cancelada", description: result.message })
      showDbActionFeedback("update")
      close(false)
      props.onDone?.()
      router.refresh()
    } catch {
      setError("No se pudo cancelar. Intenta de nuevo.")
    } finally {
      setSaving(false)
    }
  }

  const booked = props.bookedCount
  const bookedText =
    booked == null
      ? "Todas sus reservas se cancelan"
      : booked === 0
        ? "No tiene reservas"
        : booked === 1
          ? "La reserva que tiene se cancela"
          : `Sus ${booked} reservas se cancelan`

  return (
    <Dialog open={props.open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Cancelar clase</DialogTitle>
          <DialogDescription className="first-letter:uppercase">
            {props.classLabel} · {formatBookingDateEs(props.dateStr)}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            <p>
              {bookedText}, sin importar la anticipación. Nadie pierde su clase: regresa a su plan,
              recupera su clase muestra, se anula su cobro pendiente o, si ya la había pagado,
              recibe una clase de cortesía.
            </p>
            <p>Cada alumna recibe un aviso y la fecha queda como No disponible.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="cancel-class-reason">Motivo (lo verán las alumnas)</Label>
            <Input
              id="cancel-class-reason"
              placeholder="Ej. Lluvia"
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              autoFocus
            />
          </div>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={saving}>
              No, volver
            </Button>
            <Button
              type="submit"
              variant="destructive"
              className="gap-2 text-white"
              disabled={saving || reason.trim().length < 3}
            >
              <CloudRain className="h-4 w-4" />
              {saving ? "Cancelando…" : "Sí, cancelar clase"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
