"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Search } from "lucide-react"
import { Button } from "@/components/shared/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/shared/ui/dialog"
import { Input } from "@/components/shared/ui/input"
import { useDbActionFeedback } from "@/components/features/admin/db-action-feedback"
import { linkGuestToAccountAction, searchAccountsForLinkAction } from "./actions"

type Account = { id: string; name: string; email: string | null }

/**
 * Para quien se registró con otro correo: se busca su cuenta y todo lo que
 * tenía aquí -plan, reservas, pagos- pasa a ella.
 */
export function LinkGuestDialog(props: {
  guestId: string
  guestName: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const { showDbActionFeedback } = useDbActionFeedback()
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<{ q: string; items: Account[] } | null>(null)
  const [chosen, setChosen] = useState<Account | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const q = query.trim()
  const searchable = q.length >= 2

  useEffect(() => {
    if (!props.open || !searchable) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      searchAccountsForLinkAction(q)
        .then((items) => {
          if (!cancelled) setResults({ q, items })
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
      setChosen(null)
      setError(null)
    }
    props.onOpenChange(nextOpen)
  }

  async function link() {
    if (chosen == null || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await linkGuestToAccountAction({ guestId: props.guestId, accountId: chosen.id })
      if (!result.success) {
        setError(result.error ?? "No se pudo vincular")
        return
      }
      showDbActionFeedback("update")
      close(false)
      router.refresh()
    } catch {
      setError("No se pudo vincular. Intenta de nuevo.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Vincular con su cuenta</DialogTitle>
          <DialogDescription>
            Si {props.guestName} ya se registró con otro correo, búscala aquí. Su plan, sus clases
            apartadas y sus pagos pasan a esa cuenta, y este registro sin cuenta desaparece.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              autoComplete="off"
              placeholder="Buscar cuenta por nombre o correo"
              aria-label="Buscar cuenta por nombre o correo"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setChosen(null)
                setError(null)
              }}
              className="pl-9"
            />
          </div>

          {searching ? (
            <p className="text-sm text-muted-foreground">Buscando…</p>
          ) : searchable && items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Ninguna cuenta coincide. Si aún no se registra, pídele que lo haga con el correo que
              tengas aquí y se liga sola.
            </p>
          ) : items.length > 0 ? (
            <ul className="divide-y rounded-md border" role="radiogroup" aria-label="Cuentas">
              {items.map((account) => (
                <li key={account.id}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={chosen?.id === account.id}
                    onClick={() => setChosen(account)}
                    className={`flex w-full flex-col items-start px-3 py-2 text-left text-sm transition-colors ${
                      chosen?.id === account.id ? "bg-primary/10" : "hover:bg-muted"
                    }`}
                  >
                    <span className="font-medium">{account.name}</span>
                    <span className="text-xs text-muted-foreground">{account.email ?? "—"}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

          <Button type="button" className="w-full" disabled={chosen == null || saving} onClick={() => void link()}>
            {saving
              ? "Vinculando…"
              : chosen != null
                ? `Pasar todo a ${chosen.name}`
                : "Elige una cuenta"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
