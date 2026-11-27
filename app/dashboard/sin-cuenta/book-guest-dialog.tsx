"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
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
import { formatMxn } from "@/lib/payment-instructions"
import type { StaffBookingDay } from "@/lib/staff-booking"
import { bookGuestClassAction, loadGuestBookingDayAction } from "./actions"

/**
 * Aparta una clase por alguien sin cuenta. Muestra el cupo real de la fecha y
 * cómo se va a cubrir -su plan, su clase muestra o un adeudo- antes de guardar.
 */
export function BookGuestDialog(props: {
  guestId: string
  guestName: string
  todayStr: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const { showDbActionFeedback } = useDbActionFeedback()
  const [dateStr, setDateStr] = useState(props.todayStr)
  const [slotId, setSlotId] = useState("")
  const [useTrial, setUseTrial] = useState(false)
  const [day, setDay] = useState<{ key: string; data: StaffBookingDay } | null>(null)
  const [revision, setRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const requestKey = `${props.guestId}|${dateStr}|${revision}`
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
  const loading = props.open && validDate && day?.key !== requestKey
  const data = day?.key === requestKey ? day.data : null

  useEffect(() => {
    if (!props.open || !validDate) return
    let cancelled = false
    loadGuestBookingDayAction(props.guestId, dateStr)
      .then((result) => {
        if (cancelled) return
        setDay({ key: requestKey, data: result })
        // La clase muestra viene marcada si la tiene: es gratis y de una vez.
        setUseTrial(result.ok && result.coverage.kind === "charge" && result.coverage.trialAvailable)
      })
      .catch(() => {
        if (!cancelled) setDay({ key: requestKey, data: { ok: false, error: "No se pudo cargar el horario" } })
      })
    return () => {
      cancelled = true
    }
  }, [props.open, props.guestId, dateStr, requestKey, validDate])

  const slots = data?.ok ? data.slots : []
  const selected = slots.find((slot) => slot.id === slotId) ?? null
  const coverage = data?.ok ? data.coverage : null

  function reset(nextOpen: boolean) {
    if (!nextOpen) {
      setSlotId("")
      setError(null)
      setDone(null)
    }
    props.onOpenChange(nextOpen)
  }

  async function save() {
    if (selected == null || selected.closedReason != null || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await bookGuestClassAction({
        userId: props.guestId,
        scheduleSlotId: selected.id,
        dateStr,
        useTrialClass: coverage?.kind === "charge" && useTrial,
      })
      if (!result.ok) {
        setError(result.error)
        return
      }
      setDone(result.message)
      setSlotId("")
      setRevision((n) => n + 1)
      showDbActionFeedback("create")
      router.refresh()
    } catch {
      setError("No se pudo apartar la clase. Intenta de nuevo.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={reset}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Apartar clase</DialogTitle>
          <DialogDescription>Para {props.guestName}.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`book-date-${props.guestId}`}>Fecha</Label>
            <Input
              id={`book-date-${props.guestId}`}
              type="date"
              min={props.todayStr}
              value={dateStr}
              onChange={(e) => {
                setDateStr(e.target.value)
                setSlotId("")
                setError(null)
                setDone(null)
              }}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor={`book-slot-${props.guestId}`}>Clase</Label>
            {!validDate ? (
              <p className="text-sm text-muted-foreground">Elige primero la fecha.</p>
            ) : loading ? (
              <p className="text-sm text-muted-foreground">Revisando el cupo…</p>
            ) : data != null && !data.ok ? (
              <p className="text-sm text-destructive">{data.error}</p>
            ) : slots.length === 0 ? (
              <p className="text-sm text-muted-foreground">No hay clases ese día.</p>
            ) : (
              <select
                id={`book-slot-${props.guestId}`}
                value={slotId}
                onChange={(e) => {
                  setSlotId(e.target.value)
                  setError(null)
                  setDone(null)
                }}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                <option value="">Elige la clase</option>
                {slots.map((slot) => {
                  const free = Math.max(0, slot.capacity - slot.booked)
                  return (
                    <option key={slot.id} value={slot.id} disabled={slot.closedReason != null}>
                      {slot.label} ·{" "}
                      {slot.closedReason ?? (free === 1 ? "1 lugar" : `${free} lugares`)}
                    </option>
                  )
                })}
              </select>
            )}
          </div>

          {selected != null && coverage != null ? (
            coverage.kind === "plan" ? (
              <div className="space-y-1 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">
                <p>Se descuenta de su plan.</p>
                {coverage.planWarning ? <p className="text-xs">{coverage.planWarning}</p> : null}
                {coverage.overWeeklySuggestion ? (
                  <p className="text-xs">
                    Ya lleva {coverage.overWeeklySuggestion.usedThisWeek} clases esta semana; su plan
                    sugiere {coverage.overWeeklySuggestion.limit}. Se aparta igual.
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                <p>{coverage.reason}</p>
                {coverage.trialAvailable ? (
                  <div className="space-y-1">
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`cover-${props.guestId}`}
                        checked={useTrial}
                        onChange={() => setUseTrial(true)}
                      />
                      Usar su clase muestra (gratis, una sola vez)
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`cover-${props.guestId}`}
                        checked={!useTrial}
                        onChange={() => setUseTrial(false)}
                      />
                      Cobrar clase individual
                      {coverage.priceMxn != null ? ` (${formatMxn(coverage.priceMxn)})` : ""}
                    </label>
                  </div>
                ) : null}
                {!useTrial || !coverage.trialAvailable ? (
                  <p className="text-xs">
                    {coverage.priceMxn != null
                      ? `Queda un adeudo de ${formatMxn(coverage.priceMxn)}. Pídele su comprobante y confírmalo en Pagos.`
                      : "No hay precio de clase individual configurado: el lugar se aparta y la cobras a mano."}
                  </p>
                ) : null}
              </div>
            )
          ) : null}

          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {done ? (
            <p className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
              {done}
            </p>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-2">
            <Button
              type="button"
              disabled={selected == null || selected.closedReason != null || saving}
              onClick={() => void save()}
            >
              {saving ? "Apartando…" : "Apartar lugar"}
            </Button>
            <Button type="button" variant="outline" onClick={() => reset(false)}>
              {done ? "Listo" : "Cancelar"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
