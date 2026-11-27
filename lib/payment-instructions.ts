import { siteWhatsAppUrl } from "@/lib/site/routes"

/** Cuenta a la que se transfiere. Es la misma que dicen las políticas. */
export const STUDIO_BANK_TRANSFER = {
  bank: "Banco Azteca",
  account: "5263-5401-5974-3604",
  holder: "ADALBERTO RESENDIZ RAGEL",
} as const

/** Un cobro pendiente tal como se le explica a la alumna. */
export type ReceiptLine = {
  concept: string
  amount: number
  /** Inicio del plan cuando el cobro es de una suscripción. */
  planStartDate?: Date | null
}

export function formatMxn(amount: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(amount)
}

function formatDay(d: Date): string {
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" })
}

/**
 * Mensaje de WhatsApp ya escrito con lo que el estudio necesita para ubicar el
 * pago: quién paga, qué y desde cuándo. Sólo falta adjuntar el comprobante.
 */
export function buildReceiptWhatsAppUrl(userName: string, lines: ReceiptLine[]): string {
  const total = lines.reduce((sum, line) => sum + line.amount, 0)
  const text = [
    "Hola, te envío mi comprobante de pago.",
    userName.trim() !== "" ? `Nombre: ${userName.trim()}` : null,
    ...lines.map((line) => {
      const start = line.planStartDate != null ? ` · Inicio: ${formatDay(line.planStartDate)}` : ""
      return `- ${line.concept}${start} · ${formatMxn(line.amount)}`
    }),
    lines.length > 1 ? `Total: ${formatMxn(total)}` : null,
  ].filter((line): line is string => line != null)
  return `${siteWhatsAppUrl}?text=${encodeURIComponent(text.join("\n"))}`
}

/** Un cobro pendiente que cruza de una server action al cliente. */
export type ReceiptLineDto = {
  concept: string
  amount: number
  /** `YYYY-MM-DD`: una fecha no sobrevive la serialización tal cual. */
  planStartDate: string | null
}

export function receiptLinesFromDto(lines: ReceiptLineDto[] | undefined): ReceiptLine[] {
  return (lines ?? []).map((line) => ({
    concept: line.concept,
    amount: line.amount,
    planStartDate: line.planStartDate == null ? null : new Date(`${line.planStartDate}T12:00:00`),
  }))
}
