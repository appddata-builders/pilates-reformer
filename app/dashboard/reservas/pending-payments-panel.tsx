import { Badge } from "@/components/shared/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/shared/ui/card"
import { PaymentReceiptInstructions } from "@/components/features/site/payment-receipt-instructions"
import { formatMxn } from "@/lib/payment-instructions"
import type { PendingPaymentLine } from "@/lib/pending-payments"

export type PendingPaymentRow = PendingPaymentLine

/** Lo que la alumna debe regularizar; el estudio marca el pago al recibirlo. */
export function PendingPaymentsPanel(props: { rows: PendingPaymentRow[]; userName: string }) {
  if (props.rows.length === 0) return null

  const total = props.rows.reduce((sum, row) => sum + row.amount, 0)

  return (
    <Card className="border-amber-200 bg-amber-50/60 shadow-sm">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-medium">
          Pagos pendientes · {formatMxn(total)}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <ul className="space-y-2">
          {props.rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-4">
              <span>
                {row.concept}
                <span className="text-muted-foreground">
                  {" · "}
                  {row.createdAt.toLocaleDateString("es-MX", {
                    day: "numeric",
                    month: "short",
                  })}
                </span>
              </span>
              <Badge variant="outline" className="shrink-0">
                {formatMxn(row.amount)}
              </Badge>
            </li>
          ))}
        </ul>
        <PaymentReceiptInstructions
          userName={props.userName}
          lines={props.rows}
          className="border-t border-amber-200 pt-3 text-muted-foreground"
        />
      </CardContent>
    </Card>
  )
}
