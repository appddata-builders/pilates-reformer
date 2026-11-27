"use client"

import { useActionState, useEffect, useState } from "react"
import { Button } from "@/components/shared/ui/button"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/shared/ui/alert-dialog"
import { CouponField } from "@/components/features/admin/coupon-field"
import { previewMyPlanCouponAction, requestPlanAction, type PlanRequestActionState } from "./actions"
import { PaymentReceiptInstructions } from "@/components/features/site/payment-receipt-instructions"
import { receiptLinesFromDto } from "@/lib/payment-instructions"
import { authClient } from "@/lib/auth-client"

const initial: PlanRequestActionState = { success: false }

function formatMxn(amount: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(amount)
}

/** Solicitar o renovar un plan a cuenta, con confirmación del adeudo. */
export function RequestPlanButton(props: {
  planId: string
  planName: string
  priceMxn: number
  renewal?: boolean
  disabled?: boolean
  variant?: "default" | "outline"
}) {
  const { data: session } = authClient.useSession()
  const [open, setOpen] = useState(false)
  const [state, formAction, pending] = useActionState(requestPlanAction, initial)
  const verb = props.renewal ? "Renovar" : "Solicitar"

  useEffect(() => {
    if (state.success) setOpen(false)
  }, [state.success])

  return (
    <>
      <Button
        type="button"
        className="w-full"
        variant={props.variant ?? "default"}
        disabled={props.disabled}
        onClick={() => setOpen(true)}
      >
        {verb}
      </Button>
      {state.success && state.message ? (
        <p className="mt-2 text-xs text-green-700">{state.message}</p>
      ) : null}
      {state.success && (state.pendingPayments?.length ?? 0) > 0 ? (
        <PaymentReceiptInstructions
          userName={session?.user.name ?? ""}
          lines={receiptLinesFromDto(state.pendingPayments)}
          className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
        />
      ) : null}

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              ¿{verb} {props.planName}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Queda activo hoy y puedes reservar de inmediato. Se genera un pago pendiente de{" "}
              {formatMxn(props.priceMxn)}: lo pagas en el estudio o por transferencia y mandas tu
              comprobante por WhatsApp.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {state.error ? <p className="px-6 text-sm text-destructive">{state.error}</p> : null}
          <form action={formAction}>
            <input type="hidden" name="planId" value={props.planId} />
            <input type="hidden" name="renewal" value={props.renewal ? "true" : "false"} />
            <div className="pb-4">
              <CouponField
                id={`coupon-${props.planId}`}
                planId={props.planId}
                preview={previewMyPlanCouponAction}
              />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel type="button" disabled={pending}>
                Cancelar
              </AlertDialogCancel>
              <Button type="submit" disabled={pending}>
                {pending ? "Activando..." : `Sí, ${verb.toLowerCase()}`}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
