"use client"

import { useEffect, useState } from "react"
import { AttendanceControls } from "../attendance/attendance-controls"
import { CloudRain, Gift, Users } from "lucide-react"
import { Badge } from "@/components/shared/ui/badge"
import { Button } from "@/components/shared/ui/button"
import { CancelClassDialog } from "@/components/features/admin/cancel-class-dialog"
import { CourtesyDialog, type CourtesyTarget } from "@/components/features/admin/courtesy-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/shared/ui/dialog"
import { getSlotRosterAction, type SlotRoster } from "./actions"

export function SlotRosterDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  scheduleSlotId: string
  bookingDateStr: string
  timeLabel: string
  /** Día que ya pasó: se muestra la lista sin los botones de asistencia. */
  readOnly?: boolean
  /** La fecha ya está marcada como No disponible. */
  disabled?: boolean
  /** Puede cancelar la clase de esta fecha (permiso y ventana de 7 días). */
  cancellable?: boolean
  canGrantCourtesy?: boolean
}) {
  const [loaded, setLoaded] = useState<{ key: string; roster: SlotRoster } | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  // Se conserva la alumna al cerrar, para que el diálogo no cambie mientras se va.
  const [courtesyFor, setCourtesyFor] = useState<CourtesyTarget | null>(null)
  const [courtesyOpen, setCourtesyOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const requestKey = `${props.scheduleSlotId}:${props.bookingDateStr}:${revision}`
  const loading = loaded?.key !== requestKey
  const roster = loading ? null : loaded.roster

  useEffect(() => {
    if (!props.open) return
    let cancelled = false
    getSlotRosterAction(props.scheduleSlotId, props.bookingDateStr)
      .then((roster) => { if (!cancelled) setLoaded({ key: requestKey, roster }) })
      .catch(() => { if (!cancelled) setLoaded({ key: requestKey, roster: { ok: false, error: "No se pudo cargar la lista" } }) })
    return () => { cancelled = true }
  }, [props.open, props.scheduleSlotId, props.bookingDateStr, requestKey])

  const students = roster?.ok ? roster.students : []

  return (
    <>
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-md flex-col gap-0 p-0">
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <DialogTitle>
            {roster?.ok ? roster.className : "Alumn@s inscritas"} · {props.timeLabel}
          </DialogTitle>
          <DialogDescription className="first-letter:uppercase">
            {roster?.ok ? roster.dateLabel : "Cargando fecha…"}
            {props.readOnly ? " · Solo lectura" : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {loading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Cargando…</p>
          ) : roster == null || !roster.ok ? (
            <p className="py-8 text-center text-sm text-destructive">
              {roster?.ok === false ? roster.error : "No se pudo cargar la lista"}
            </p>
          ) : students.length === 0 ? (
            <div className="py-10 text-center">
              <Users className="mx-auto h-8 w-8 text-muted-foreground/40" />
              <p className="mt-3 text-sm text-muted-foreground">
                Nadie ha reservado esta clase todavía
              </p>
            </div>
          ) : (
            <ul className="divide-y">
              {students.map((s, i) => (
                <li key={s.bookingId} className="flex items-center gap-3 py-2.5">
                  <span className="w-5 shrink-0 text-xs tabular-nums text-muted-foreground">
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{s.name}</p>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {s.phone ?? "—"}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{s.email ?? "Sin cuenta"}</p>
                    {/* Cualquier coach puede cubrir la clase: los botones van en
                        cualquier día que no haya pasado. */}
                    {props.readOnly ? null : (
                      <div className="mt-2">
                        <AttendanceControls bookingId={s.bookingId} attended={s.attended}
                          catalog={roster.catalog} onSaved={() => setRevision((value) => value + 1)} />
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    {s.attended === true ? (
                      <Badge className="border-green-200 bg-green-100 text-[10px] text-green-700">
                        Asistió
                      </Badge>
                    ) : s.attended === false ? (
                      <Badge variant="outline" className="text-[10px] text-muted-foreground">
                        No asistió
                      </Badge>
                    ) : null}
                    {props.canGrantCourtesy ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                        title={`Dar clases de cortesía a ${s.name}`}
                        onClick={() => {
                          setCourtesyFor({ id: s.userId, name: s.name })
                          setCourtesyOpen(true)
                        }}
                      >
                        <Gift className="h-3.5 w-3.5" />
                        Cortesía
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {roster?.ok ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t px-6 py-3 text-sm text-muted-foreground">
            <span>
              {students.length} de {roster.capacity} lugares ocupados
              {props.disabled ? " · No se imparte" : ""}
            </span>
            {/* Ya cancelada y sin nadie apartado no queda nada por hacer. */}
            {props.cancellable && (!props.disabled || students.length > 0) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setCancelOpen(true)}
              >
                <CloudRain className="h-4 w-4" />
                Cancelar clase
              </Button>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>

    {roster?.ok ? (
      <CancelClassDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        scheduleSlotId={props.scheduleSlotId}
        dateStr={props.bookingDateStr}
        classLabel={`${roster.className} · ${props.timeLabel}`}
        bookedCount={students.filter((s) => s.attended == null).length}
        onDone={() => setRevision((value) => value + 1)}
      />
    ) : null}
    {courtesyFor != null ? (
      <CourtesyDialog open={courtesyOpen} onOpenChange={setCourtesyOpen} target={courtesyFor} />
    ) : null}
    </>
  )
}
