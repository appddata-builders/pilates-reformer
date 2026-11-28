"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Gift, Search } from "lucide-react"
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
import { MAX_COURTESY_CLASSES } from "@/lib/courtesy-plan"
import { grantCourtesyAction, searchCourtesyCandidatesAction } from "@/app/dashboard/staff-actions"

export type CourtesyTarget = {
  id: string
  name: string
  /** "Plan vigente · 3 clases", "Sin plan"… para saber a dónde van. */
  planLabel?: string
}

/**
 * Da clases de cortesía. Con `target` la alumna ya viene elegida; sin él, el
 * diálogo empieza buscándola por nombre o correo (con o sin cuenta).
 */
export function CourtesyDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  target?: CourtesyTarget | null
  defaultReason?: string
}) {
  const router = useRouter()
  const { showDbActionFeedback } = useDbActionFeedback()
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<{ q: string; items: CourtesyTarget[] } | null>(null)
  const [chosen, setChosen] = useState<CourtesyTarget | null>(null)
  const [classes, setClasses] = useState("1")
  const [reason, setReason] = useState(props.defaultReason ?? "")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const target = props.target ?? chosen
  const q = query.trim()
  const searchable = props.target == null && q.length >= 2

  useEffect(() => {
    if (!props.open || !searchable) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      searchCourtesyCandidatesAction(q)
        .then((items) => {
          if (cancelled) return
          setResults({ q, items: items.map((c) => ({ id: c.id, name: c.name, planLabel: c.planLabel })) })
        })
        .catch(() => {
          if (!cancelled) setResults({ q, items: [] })
        })
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [props.open, q, searchable])

  const items = searchable && results?.q === q ? results.items : []
  const searching = searchable && results?.q !== q

  function close(nextOpen: boolean) {
    if (!nextOpen) {
      setQuery("")
      setResults(null)
      setChosen(null)
      setClasses("1")
      setReason(props.defaultReason ?? "")
      setError(null)
    }
    props.onOpenChange(nextOpen)
  }

  const count = Number.parseInt(classes, 10)
  const validCount = Number.isInteger(count) && count >= 1 && count <= MAX_COURTESY_CLASSES
  const canSubmit = target != null && validCount && reason.trim().length >= 3 && !saving

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!canSubmit || target == null) return
    setSaving(true)
    setError(null)
    try {
      const result = await grantCourtesyAction({ userId: target.id, classes: count, reason })
      if (!result.success) {
        setError(result.error)
        return
      }
      toast({ title: `Cortesía para ${target.name}`, description: result.message })
      showDbActionFeedback("update")
      close(false)
      router.refresh()
    } catch {
      setError("No se pudo guardar. Intenta de nuevo.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Dar clases de cortesía</DialogTitle>
          <DialogDescription>
            Se suman a su plan. Si no tiene uno con el que reservar, se le abre un paquete Cortesía
            sin costo, válido 30 días. Le llega un aviso a su panel.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          {props.target == null ? (
            <div className="space-y-2">
              <Label htmlFor="courtesy-search">Alumn@</Label>
              {chosen != null ? (
                <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{chosen.name}</p>
                    {chosen.planLabel ? (
                      <p className="truncate text-xs text-muted-foreground">{chosen.planLabel}</p>
                    ) : null}
                  </div>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setChosen(null)}>
                    Cambiar
                  </Button>
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="courtesy-search"
                      type="search"
                      autoComplete="off"
                      placeholder="Buscar por nombre o correo"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      className="pl-9"
                    />
                  </div>
                  {searching ? (
                    <p className="text-sm text-muted-foreground">Buscando…</p>
                  ) : searchable && items.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Nadie coincide con esa búsqueda.</p>
                  ) : items.length > 0 ? (
                    <ul className="max-h-48 divide-y overflow-y-auto rounded-md border">
                      {items.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => setChosen(item)}
                            className="flex w-full flex-col items-start px-3 py-2 text-left text-sm hover:bg-muted"
                          >
                            <span className="font-medium">{item.name}</span>
                            {item.planLabel ? (
                              <span className="text-xs text-muted-foreground">{item.planLabel}</span>
                            ) : null}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              )}
            </div>
          ) : (
            <div className="rounded-md border px-3 py-2 text-sm">
              <p className="font-medium">{props.target.name}</p>
              {props.target.planLabel ? (
                <p className="text-xs text-muted-foreground">{props.target.planLabel}</p>
              ) : null}
            </div>
          )}

          <div className="grid grid-cols-[96px_1fr] gap-3">
            <div className="space-y-2">
              <Label htmlFor="courtesy-classes">Clases</Label>
              <Input
                id="courtesy-classes"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_COURTESY_CLASSES}
                value={classes}
                onChange={(e) => setClasses(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="courtesy-reason">Motivo</Label>
              <Input
                id="courtesy-reason"
                placeholder="Ej. clase cancelada por lluvia"
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          </div>
          {!validCount && classes !== "" ? (
            <p className="text-xs text-destructive">Elige de 1 a {MAX_COURTESY_CLASSES} clases.</p>
          ) : null}

          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <Button type="submit" className="w-full gap-2" disabled={!canSubmit}>
            <Gift className="h-4 w-4" />
            {saving ? "Guardando…" : validCount ? `Dar ${count === 1 ? "1 clase" : `${count} clases`}` : "Dar clases"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Botón con su diálogo, para ponerlo en páginas de servidor. */
export function CourtesyButton(props: {
  target?: CourtesyTarget | null
  label?: string
  variant?: "default" | "outline" | "ghost"
  size?: "default" | "sm"
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        type="button"
        variant={props.variant ?? "outline"}
        size={props.size ?? "default"}
        className={`gap-2 ${props.className ?? ""}`}
        onClick={() => setOpen(true)}
      >
        <Gift className="h-4 w-4" />
        {props.label ?? "Dar cortesía"}
      </Button>
      <CourtesyDialog open={open} onOpenChange={setOpen} target={props.target} />
    </>
  )
}
