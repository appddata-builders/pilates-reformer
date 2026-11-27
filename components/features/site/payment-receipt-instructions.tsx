import { FaWhatsapp } from "react-icons/fa6"
import { sitePhoneDisplay } from "@/lib/site/routes"
import {
  STUDIO_BANK_TRANSFER,
  buildReceiptWhatsAppUrl,
  type ReceiptLine,
} from "@/lib/payment-instructions"

/**
 * Cómo pagar y a dónde mandar el comprobante. Va en todo lugar donde nace un
 * adeudo -reservar una clase suelta, contratar un plan- y en Reservas, para
 * que la alumna no tenga que preguntar por WhatsApp a qué cuenta deposita.
 */
export function PaymentReceiptInstructions(props: {
  userName: string
  lines: ReceiptLine[]
  className?: string
}) {
  if (props.lines.length === 0) return null

  return (
    <div className={`space-y-1 ${props.className ?? ""}`}>
      <p>Puedes pagar en efectivo en el estudio o por transferencia:</p>
      <p>Banco: {STUDIO_BANK_TRANSFER.bank}</p>
      <p>Cuenta: {STUDIO_BANK_TRANSFER.account}</p>
      <p>Titular: {STUDIO_BANK_TRANSFER.holder}</p>
      <p>Concepto: tu nombre completo</p>
      <p>
        Envía tu comprobante de pago por WhatsApp al {sitePhoneDisplay}: el mensaje ya lleva tu
        nombre y lo que pagas, sólo adjunta la foto o captura.
      </p>
      <a
        href={buildReceiptWhatsAppUrl(props.userName, props.lines)}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-flex items-center gap-2 rounded-md bg-[#25D366] px-3 py-2 text-sm font-medium text-white transition hover:bg-[#1ebe5b]"
      >
        <FaWhatsapp className="h-4 w-4" aria-hidden />
        Enviar comprobante por WhatsApp
      </a>
    </div>
  )
}
