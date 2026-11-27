"use client"

import { startTransition, useActionState, useEffect, useState } from "react"
import Link from "next/link"
import { CircleCheck } from "lucide-react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/shared/ui/button"
import { Input } from "@/components/shared/ui/input"
import { Label } from "@/components/shared/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/shared/ui/dialog"
import { DbActionSuccessEffect } from "@/components/features/admin/db-action-feedback"
import { authClient } from "@/lib/auth-client"
import { formatTime12h } from "@/lib/time-utils"
import {
  type BookingSlotOption,
  filterSlotsForBookingDate,
  formatBookingDateEs,
  formatSlotLabel,
  getDayOfWeekFromDateStr,
  nextDateWithSlots,
  resolveBookingDefaultDate,
} from "@/lib/booking-slot-options"
import {
  checkPublicBookingEligibility,
  cancelOwnBookingAction,
  createPublicBookingAction,
  markBookingTakenAction,
  loadAgendarDataAction,
  loadDayAvailabilityAction,
  type ActivePlanSummary,
  type AgendarData,
  type PublicBookingState,
  type SuggestedPlan,
} from "@/app/agendar/actions"
import { requestPlanAction } from "@/app/dashboard/planes/actions"
import { PaymentReceiptInstructions } from "@/components/features/site/payment-receipt-instructions"
import { receiptLinesFromDto, type ReceiptLineDto } from "@/lib/payment-instructions"
import { routes } from "@/lib/routes"
import { useTranslation } from "@/lib/text/text-provider"

function formatMxn(amount: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(amount)
}

function formatPlanDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number)
  if (!y || !m || !d) return dateStr
  return new Date(y, m - 1, d).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "long",
  })
}

/**
 * Planes que se pueden contratar desde el modal. Con cuenta se activan aquí
 * mismo (a cuenta, como en «Mis planes»); sin cuenta se manda al registro con
 * el plan elegido.
 */
function PlanSuggestions(props: {
  plans: SuggestedPlan[]
  loggedIn: boolean
  className?: string
  onSubscribed: (message: string, pendingPayments: ReceiptLineDto[]) => void
}) {
  const { t } = useTranslation()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selected = props.plans.find((plan) => plan.id === selectedId) ?? null

  async function subscribe() {
    if (selected == null || pending) return
    setPending(true)
    setError(null)
    try {
      const fd = new FormData()
      fd.set("planId", selected.id)
      const res = await requestPlanAction({ success: false }, fd)
      if (!res.success) {
        setError(res.error ?? "No se pudo activar el plan. Intenta de nuevo.")
        return
      }
      props.onSubscribed(res.message ?? "", res.pendingPayments ?? [])
    } catch {
      setError("No se pudo activar el plan. Intenta de nuevo.")
    } finally {
      setPending(false)
    }
  }

  return (
    <div className={`space-y-2 ${props.className ?? ""}`}>
      <p className="font-medium">{t("booking.planSuggestTitle")}</p>
      <p className="text-xs">{t("booking.planSuggestBody")}</p>
      <div className="space-y-1" role="radiogroup" aria-label="Planes disponibles">
        {props.plans.map((plan) => {
          const isSelected = plan.id === selectedId
          return (
            <button
              key={plan.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={pending}
              onClick={() => {
                setSelectedId(plan.id)
                setError(null)
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-inner border px-3 py-2 text-left text-xs transition-colors ${
                isSelected
                  ? "border-green-base bg-white ring-1 ring-green-base/30"
                  : "border-transparent bg-white/70 hover:bg-white"
              }`}
            >
              <span className="font-medium text-[#1b1a18]">{plan.name}</span>
              <span className="shrink-0 font-semibold text-green-base">
                {formatMxn(plan.priceMxn)}
              </span>
            </button>
          )
        })}
      </div>
      {selected != null ? (
        <p className="text-xs">
          {props.loggedIn
            ? `Queda activo hoy y puedes reservar de inmediato. Se genera un pago pendiente de ${formatMxn(selected.priceMxn)}: lo pagas en el estudio o por transferencia y mandas tu comprobante por WhatsApp.`
            : "Crea tu cuenta y, al entrar, suscríbete a este plan desde aquí."}
        </p>
      ) : null}
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      {props.loggedIn ? (
        <button
          type="button"
          onClick={() => void subscribe()}
          disabled={selected == null || pending}
          className="inline-flex rounded-full bg-green-base px-4 py-2 text-xs font-semibold text-white transition hover:bg-green-hover disabled:opacity-50"
        >
          {pending ? "Activando..." : "Suscribirme"}
        </button>
      ) : selected != null ? (
        <Link
          href={`${routes.registry}?plan=${selected.id}`}
          className="inline-flex rounded-full bg-green-base px-4 py-2 text-xs font-semibold text-white transition hover:bg-green-hover"
        >
          Crear cuenta
        </Link>
      ) : (
        <span className="inline-flex rounded-full bg-green-base px-4 py-2 text-xs font-semibold text-white opacity-50">
          Crear cuenta
        </span>
      )}
    </div>
  )
}

function AgendarBookingForm(props: {
  slots: BookingSlotOption[]
  defaultDate: string
  todayStr: string
  disabledSlotDateKeys: string[]
  bookedBySlotDate: Record<string, number>
  initialDate?: string
  initialSlotId?: string
  /** Planes para quien aún no inicia sesión; con sesión llegan con la elegibilidad. */
  publicPlans: SuggestedPlan[]
  onClose: () => void
  onBooked?: () => void
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const [state, formAction, pending] = useActionState<PublicBookingState, FormData>(
    createPublicBookingAction,
    { success: false },
  )
  const { data: sessionData, isPending: sessionPending } = authClient.useSession()
  const sessionUser = sessionData?.user ?? null

  const [scheduleSlotId, setScheduleSlotId] = useState(() => props.initialSlotId ?? "")
  const [bookingDate, setBookingDate] = useState(() =>
    props.initialDate && props.initialDate !== ""
      ? props.initialDate
      : resolveBookingDefaultDate(props.defaultDate, props.slots, props.disabledSlotDateKeys),
  )
  const [checkMessage, setCheckMessage] = useState<string | null>(null)
  const [checkOk, setCheckOk] = useState<boolean | null>(null)
  const [confirmedBooking, setConfirmedBooking] = useState<{
    date: string
    slotId: string
    userName: string
  } | null>(null)
  const [willBeCharged, setWillBeCharged] = useState<{
    priceMxn: number
    planName: string
  } | null>(null)
  const [trialAvailable, setTrialAvailable] = useState(false)
  const [useTrialClass, setUseTrialClass] = useState(false)
  const [activePlan, setActivePlan] = useState<ActivePlanSummary | null>(null)
  const [planWarning, setPlanWarning] = useState<string | null>(null)
  // Ya va en las clases sugeridas por semana: se avisa, pero se reserva igual.
  const [overWeeklySuggestion, setOverWeeklySuggestion] = useState<{
    limit: number
    usedThisWeek: number
  } | null>(null)
  // Otra clase el mismo día: se confirma una vez y sólo para esa fecha/horario.
  // Ambos estados guardan A CUÁL reserva aplican en vez de un booleano, así la
  // confirmación caduca sola al cambiar de fecha u horario y no hace falta un
  // efecto que los reinicie.
  const [sameDayBooking, setSameDayBooking] = useState<{
    startTime: string
    className: string
  } | null>(null)
  // La celda elegida es su propia reserva: se ofrece liberarla.
  const [ownBooking, setOwnBooking] = useState<{
    bookingId: string
    startTime: string
    className: string
    taken: boolean
    canMarkTaken: boolean
  } | null>(null)
  const [releasing, setReleasing] = useState(false)
  const [taking, setTaking] = useState(false)
  const [eligibilityRefresh, setEligibilityRefresh] = useState(0)
  const [sameDayPromptFor, setSameDayPromptFor] = useState<string | null>(null)
  const [sameDayAcceptedFor, setSameDayAcceptedFor] = useState<string | null>(null)
  const [suggestedPlans, setSuggestedPlans] = useState<SuggestedPlan[]>([])
  const [subscribedMessage, setSubscribedMessage] = useState<string | null>(null)
  const [subscribedReceipt, setSubscribedReceipt] = useState<ReceiptLineDto[]>([])
  const [planBlockedMessage, setPlanBlockedMessage] = useState<string | null>(null)
  // Cupo real de la fecha elegida; se recarga al cambiarla y tras reservar.
  const [dayBooked, setDayBooked] = useState<Record<string, number> | null>(null)
  const [loadingDay, setLoadingDay] = useState(false)
  const { onBooked } = props

  const dayOfWeek = getDayOfWeekFromDateStr(bookingDate)
  const slotsForDay = filterSlotsForBookingDate(
    props.slots,
    bookingDate,
    props.disabledSlotDateKeys,
  ).map((slot) => {
    const booked =
      dayBooked != null
        ? (dayBooked[slot.id] ?? 0)
        : (props.bookedBySlotDate[`${slot.id}|${bookingDate}`] ?? 0)
    return { ...slot, booked, free: Math.max(0, slot.capacity - booked) }
  })
  const nextDate = nextDateWithSlots(bookingDate, props.slots, props.disabledSlotDateKeys)
  const canUseNextDate =
    bookingDate !== "" &&
    slotsForDay.length === 0 &&
    nextDate !== bookingDate &&
    filterSlotsForBookingDate(props.slots, nextDate, props.disabledSlotDateKeys).length > 0
  const canSubmit =
    bookingDate !== "" && scheduleSlotId !== "" && slotsForDay.length > 0

  const isCurrentBookingConfirmed =
    confirmedBooking != null &&
    confirmedBooking.date === bookingDate &&
    confirmedBooking.slotId === scheduleSlotId

  // Lo que debe tras reservar: la clase suelta y, si contrató un plan desde
  // aquí, también ese cobro. Ambos esperan su comprobante.
  const receiptLines = receiptLinesFromDto(state.pendingPayments)
  const receiptTotal = receiptLines.reduce((sum, line) => sum + line.amount, 0)

  useEffect(() => {
    if (bookingDate === "") {
      setDayBooked(null)
      return
    }
    let cancelled = false
    setLoadingDay(true)
    setDayBooked(null)
    loadDayAvailabilityAction(bookingDate)
      .then((porSlot) => {
        if (!cancelled) setDayBooked(porSlot)
      })
      .finally(() => {
        if (!cancelled) setLoadingDay(false)
      })
    return () => {
      cancelled = true
    }
  }, [bookingDate])

  useEffect(() => {
    if (!scheduleSlotId) return
    // El cupo lleno no invalida una selección: puede ser su propia reserva.
    const valid = slotsForDay.some((s) => s.id === scheduleSlotId)
    if (!valid) {
      setScheduleSlotId("")
    }
  }, [bookingDate, slotsForDay, scheduleSlotId])

  useEffect(() => {
    if (state.success && state.message) {
      const confirmedName = state.message.replace(/, tu clase quedó confirmada\.$/, "")
      const confirmedDate = state.bookedDate ?? bookingDate
      setCheckMessage(state.message)
      setCheckOk(true)
      setConfirmedBooking({
        date: confirmedDate,
        slotId: scheduleSlotId,
        userName: confirmedName,
      })
      void loadDayAvailabilityAction(confirmedDate).then(setDayBooked)
      onBooked?.()
    }
    if (state.error) {
      setCheckMessage(state.error)
      setCheckOk(false)
    }
  }, [state, bookingDate, scheduleSlotId, onBooked])

  useEffect(() => {
    if (sessionUser == null || !scheduleSlotId || !bookingDate) {
      setCheckMessage(null)
      setCheckOk(null)
      setWillBeCharged(null)
      setTrialAvailable(false)
      setUseTrialClass(false)
      setActivePlan(null)
      setPlanWarning(null)
      setOverWeeklySuggestion(null)
      setSameDayBooking(null)
      setOwnBooking(null)
      setSuggestedPlans([])
      setPlanBlockedMessage(null)
      return
    }
    if (isCurrentBookingConfirmed) {
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      checkPublicBookingEligibility(scheduleSlotId, bookingDate).then((res) => {
        if (cancelled) return
        setWillBeCharged(res.ok ? (res.willBeCharged ?? null) : null)
        setActivePlan(res.ok ? (res.activePlan ?? null) : null)
        setPlanWarning(res.ok ? (res.planWarning ?? null) : null)
        setOverWeeklySuggestion(res.ok ? (res.overWeeklySuggestion ?? null) : null)
        setSameDayBooking(res.ok ? (res.sameDayBooking ?? null) : null)
        setOwnBooking(res.ownBooking ?? null)
        setSuggestedPlans(res.ok ? (res.suggestedPlans ?? []) : [])
        setPlanBlockedMessage(res.ok ? (res.planBlockedMessage ?? null) : null)
        // La clase muestra viene marcada por defecto: es gratis y de una sola vez.
        const trial = res.ok && res.trialAvailable === true
        setTrialAvailable(trial)
        setUseTrialClass(trial)
        setCheckOk(res.ok)
        setCheckMessage(
          res.ok
            ? res.alumnaName
              ? t("booking.canBookName", { name: res.alumnaName })
              : t("booking.available")
            : res.ownBooking != null
              ? null
              : (res.message ?? t("booking.unavailable")),
        )
      })
    }, 400)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [sessionUser, scheduleSlotId, bookingDate, isCurrentBookingConfirmed, eligibilityRefresh])

  useEffect(() => {
    if (ownBooking == null || ownBooking.taken || ownBooking.canMarkTaken) return
    const timer = window.setInterval(() => setEligibilityRefresh((value) => value + 1), 15_000)
    return () => window.clearInterval(timer)
  }, [ownBooking])



  const sameDayKey = `${bookingDate}|${scheduleSlotId}`
  const sameDayPrompt = sameDayPromptFor === sameDayKey
  const sameDayAccepted = sameDayAcceptedFor === sameDayKey

  function submitBooking(options?: { changeSameDay?: boolean }) {
    if (isCurrentBookingConfirmed) return
    if (bookingDate === "" || scheduleSlotId === "") return
    const fd = new FormData()
    fd.set("bookingDate", bookingDate)
    fd.set("scheduleSlotId", scheduleSlotId)
    if (options?.changeSameDay === true) {
      fd.set("changeSameDay", "true")
    } else if (trialAvailable && useTrialClass) {
      fd.set("useTrialClass", "true")
    } else if (willBeCharged != null) {
      fd.set("acceptIndividualClass", "true")
    }
    // useActionState exige transición cuando no se invoca desde `action`.
    startTransition(() => {
      formAction(fd)
    })
  }

  async function releaseOwnBooking() {
    if (ownBooking == null || releasing) return
    setReleasing(true)
    const res = await cancelOwnBookingAction(ownBooking.bookingId)
    setReleasing(false)
    if (!res.success) {
      setCheckMessage(res.error ?? t("booking.unavailable"))
      setCheckOk(false)
      return
    }
    setOwnBooking(null)
    setCheckMessage(res.message ?? null)
    setCheckOk(true)
    onBooked?.()
    props.onClose()
  }

  async function takeOwnBooking() {
    if (ownBooking == null || taking || releasing) return
    setTaking(true)
    try {
      const res = await markBookingTakenAction(ownBooking.bookingId)
      if (!res.success) {
        setCheckMessage(res.error ?? t("booking.unavailable"))
        setCheckOk(false)
        return
      }
      setOwnBooking({ ...ownBooking, taken: true, canMarkTaken: false })
      setCheckMessage(res.message ?? null)
      setCheckOk(true)
      onBooked?.()
    } catch {
      setCheckMessage("No se pudo guardar la clase. Intenta de nuevo.")
      setCheckOk(false)
    } finally {
      setTaking(false)
    }
  }

  function handleFormSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (isCurrentBookingConfirmed) return
    if (sessionUser == null) {
      router.push(routes.login)
      return
    }
    if (sameDayBooking != null && !sameDayAccepted) {
      setSameDayPromptFor(sameDayKey)
      return
    }
    void submitBooking()
  }

  return (
    <>
      <DbActionSuccessEffect success={state.success} kind="create" />
      <form onSubmit={handleFormSubmit} className="space-y-4">
        {sessionUser != null ? (
          <div className="rounded-md border border-green-base/20 bg-green-base/5 px-4 py-3 text-sm">
            <p className="font-medium">{sessionUser.name}</p>
            <p className="text-black/60 text-xs">{sessionUser.email}</p>
          </div>
        ) : (
          <p className="text-sm text-black/60">
            {t("agendar.booking.modal.text001")}</p>
        )}
        <div className="space-y-2">
          <Label htmlFor="bookingDate">{t("agendar.booking.modal.text002")}</Label>
          <Input
            id="bookingDate"
            name="bookingDate"
            type="date"
            value={bookingDate}
            onChange={(e) => setBookingDate(e.target.value)}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="scheduleSlotId">{t("agendar.booking.modal.text003")}</Label>
          {bookingDate === "" ? (
            <p className="text-sm text-black/60">{t("agendar.booking.modal.text004")}</p>
          ) : slotsForDay.length === 0 ? (
            <div className="space-y-2">
              <p className="text-sm text-black/60">
                {dayOfWeek === 0
                  ? t("booking.noSundayClasses")
                  : t("booking.noClassesThatDay")}
              </p>
              {canUseNextDate ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="border-green-base/40 bg-white text-green-base hover:bg-green-base/10 hover:text-green-hover"
                  onClick={() => setBookingDate(nextDate)}
                >
                  {t("agendar.booking.modal.text005")}{formatBookingDateEs(nextDate)}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="space-y-1">
              <select
                id="scheduleSlotId"
                name="scheduleSlotId"
                value={scheduleSlotId}
                onChange={(e) => setScheduleSlotId(e.target.value)}
                required
                disabled={loadingDay}
                className="flex h-10 w-full rounded-inner border border-black/10 bg-white px-3 py-2 text-sm disabled:opacity-60"
              >
                <option value="">
                  {loadingDay ? t("booking.checkingPlaces") : t("booking.chooseClassTime")}
                </option>
                {loadingDay
                  ? null
                  : slotsForDay.map((slot) => (
                      <option key={slot.id} value={slot.id} disabled={slot.free <= 0}>
                        {formatSlotLabel(slot)}
                        {slot.free <= 0
                          ? t("booking.fullSuffix")
                          : t(slot.free === 1 ? "booking.onePlaceSuffix" : "booking.placesSuffix", { count: slot.free })}
                      </option>
                    ))}
              </select>
              {loadingDay ? (
                <p className="text-xs text-black/50">{t("agendar.booking.modal.text006")}</p>
              ) : null}
            </div>
          )}
        </div>
        {subscribedMessage != null && !isCurrentBookingConfirmed ? (
          <div className="space-y-2 rounded-inner border border-green-base/30 bg-green-base/5 px-4 py-3 text-sm text-green-800">
            <p>{subscribedMessage}</p>
            {subscribedReceipt.length > 0 ? (
              <PaymentReceiptInstructions
                userName={sessionUser?.name ?? ""}
                lines={receiptLinesFromDto(subscribedReceipt)}
                className="border-t border-green-base/20 pt-2 text-xs text-black/70"
              />
            ) : null}
          </div>
        ) : null}
        {isCurrentBookingConfirmed ? (
          <div className="space-y-2">
            <p className="text-sm">
              <span className="font-semibold text-[#1b1a18]">
                {confirmedBooking?.userName ?? sessionUser?.name ?? t("booking.yourName")}
              </span>
              <span className="text-green-700">{t("agendar.booking.modal.text007")}</span>
            </p>
            {state.trialRedeemed ? (
              <div className="rounded-inner border border-green-base/30 bg-green-base/5 px-4 py-3 text-sm">
                <p>
                  {t("agendar.booking.modal.text008")}<span className="font-semibold">{t("agendar.booking.modal.text009")}</span>{t("agendar.booking.modal.text010")}</p>
              </div>
            ) : state.chargeFailed === true ? (
              <div className="rounded-inner border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                <p>
                  Tu lugar quedó apartado. El estudio te confirmará el importe de
                  la clase, porque todavía no hay un precio de clase individual
                  configurado.
                </p>
              </div>
            ) : null}
            {receiptLines.length > 0 ? (
              <div className="space-y-2 rounded-inner border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                {state.pendingAmount != null ? (
                  <p>
                    {t("agendar.booking.modal.text011")}{" "}
                    <span className="font-semibold">{formatMxn(state.pendingAmount)}</span>
                    {receiptTotal > state.pendingAmount ? (
                      <>
                        {" "}de esta clase; en total debes{" "}
                        <span className="font-semibold">{formatMxn(receiptTotal)}</span>
                      </>
                    ) : null}
                    .
                  </p>
                ) : (
                  <p>
                    Tienes{" "}
                    <span className="font-semibold">{formatMxn(receiptTotal)}</span>{" "}
                    pendientes de pago.
                  </p>
                )}
                <p className="font-medium">
                  Para que el estudio registre tu pago, mándale tu comprobante por WhatsApp.
                </p>
                <PaymentReceiptInstructions
                  userName={confirmedBooking?.userName ?? sessionUser?.name ?? ""}
                  lines={receiptLines}
                  className="text-xs text-amber-950/80"
                />
              </div>
            ) : null}
          </div>
        ) : activePlan != null && sessionUser != null && scheduleSlotId !== "" ? (
          <div className="space-y-1 rounded-inner border border-green-base/30 bg-green-base/5 px-4 py-3 text-sm">
            <p className="font-medium text-green-base">{t("booking.planActiveTitle")}</p>
            <p className="font-semibold text-[#1b1a18]">{activePlan.name}</p>
            {activePlan.classesTotal != null ? (
              <p className="text-[#1b1a18]">
                {t("booking.planProgress", {
                  used: activePlan.classesUsed,
                  total: activePlan.classesTotal,
                })}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-black/60">
              {activePlan.expired ? null : (
                <>
                  <span>
                    {activePlan.daysLeft === 0
                      ? t("booking.planExpiresToday", { date: formatPlanDate(activePlan.endDate) })
                      : activePlan.daysLeft === 1
                        ? t("booking.planExpiresTomorrow", { date: formatPlanDate(activePlan.endDate) })
                        : t("booking.planExpiresIn", {
                            days: activePlan.daysLeft,
                            date: formatPlanDate(activePlan.endDate),
                          })}
                  </span>
                  <span aria-hidden>·</span>
                </>
              )}
              <span>
                {activePlan.classesRemaining != null
                  ? activePlan.classesRemaining === 1
                    ? t("booking.planOneClassLeft")
                    : t("booking.planClassesLeft", { count: activePlan.classesRemaining })
                  : activePlan.isUnlimited
                    ? t("booking.planUnlimited")
                    : activePlan.daysPerWeek != null
                      ? t("booking.planDaysPerWeek", { count: activePlan.daysPerWeek })
                      : t("booking.planActive")}
              </span>
              {activePlan.classesRemaining != null && activePlan.daysPerWeek != null ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{t("booking.planDaysPerWeekSuggested", { count: activePlan.daysPerWeek })}</span>
                </>
              ) : null}
            </div>
            {planWarning != null ? (
              <p className="mt-2 rounded-inner border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                {planWarning}
              </p>
            ) : null}
            {overWeeklySuggestion != null ? (
              <p className="mt-2 rounded-inner border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                {t("booking.planWeekSuggestionOver", {
                  limit: overWeeklySuggestion.limit,
                  used: overWeeklySuggestion.usedThisWeek,
                })}
              </p>
            ) : null}
            {/* Barra de vigencia: 30 días es el ciclo típico del estudio. */}
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-green-base/15"
              hidden={activePlan.expired}
            >
              <div
                className="h-full rounded-full bg-green-base transition-all"
                style={{
                  width: `${Math.max(4, Math.min(100, (activePlan.daysLeft / activePlan.totalDays) * 100))}%`,
                }}
              />
            </div>
          </div>
        ) : sameDayBooking == null && willBeCharged != null && sessionUser != null && scheduleSlotId !== "" ? (
          <div className="space-y-3 rounded-inner border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <p className="font-medium">{t("agendar.booking.modal.text013")}</p>
            {trialAvailable ? (
              <>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setUseTrialClass(true)}
                    className={`w-full rounded-inner border px-3 py-2 text-left transition-colors ${
                      useTrialClass
                        ? "border-green-base bg-white"
                        : "border-black/10 bg-white/60 hover:bg-white"
                    }`}
                  >
                    <span className="block font-medium">{t("agendar.booking.modal.text014")}</span>
                    <span className="block text-xs text-black/60">
                      {t("agendar.booking.modal.text015")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseTrialClass(false)}
                    className={`w-full rounded-inner border px-3 py-2 text-left transition-colors ${
                      !useTrialClass
                        ? "border-green-base bg-white"
                        : "border-black/10 bg-white/60 hover:bg-white"
                    }`}
                  >
                    <span className="block font-medium">{t("agendar.booking.modal.text016")}</span>
                    <span className="block text-xs text-black/60">
                      {formatMxn(willBeCharged.priceMxn)} {t("agendar.booking.modal.text017")}</span>
                  </button>
                </div>
                <p className="text-xs">
                  {useTrialClass
                    ? t("booking.trialReservedFree")
                    : t("booking.debtRegistered", { amount: formatMxn(willBeCharged.priceMxn) })}
                </p>
              </>
            ) : (
              <p>
                {t("agendar.booking.modal.text018")}{" "}
                <span className="font-semibold">{formatMxn(willBeCharged.priceMxn)}</span>{t("agendar.booking.modal.text019")}</p>
            )}
            {suggestedPlans.length > 0 ? (
              <PlanSuggestions
                plans={suggestedPlans}
                loggedIn
                className="border-t border-amber-200 pt-3"
                onSubscribed={(message, pendingPayments) => {
                  setSubscribedMessage(message)
                  setSubscribedReceipt(pendingPayments)
                  // Vuelve a revisar: ahora el plan nuevo cubre la clase.
                  setEligibilityRefresh((value) => value + 1)
                }}
              />
            ) : planBlockedMessage != null ? (
              <p className="border-t border-amber-200 pt-3 text-xs">{planBlockedMessage}</p>
            ) : null}
          </div>
        ) : sessionUser == null &&
          !sessionPending &&
          scheduleSlotId !== "" &&
          props.publicPlans.length > 0 ? (
          <div className="rounded-inner border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <PlanSuggestions plans={props.publicPlans} loggedIn={false} onSubscribed={() => {}} />
          </div>
        ) : checkMessage ? (
          <p className={`text-sm ${checkOk ? "text-green-700" : "text-red-600"}`}>
            {checkMessage}
          </p>
        ) : null}
        {!isCurrentBookingConfirmed && !canSubmit && bookingDate !== "" && slotsForDay.length === 0 ? null : !isCurrentBookingConfirmed && !canSubmit ? (
          <p className="text-sm text-black/60">{t("agendar.booking.modal.text020")}</p>
        ) : null}
        {ownBooking != null && !isCurrentBookingConfirmed ? (
          <div className="space-y-3 rounded-inner border border-green-base/30 bg-green-base/5 px-4 py-3 text-sm">
            <p className="font-semibold text-green-base">{t("booking.ownBookingTitle")}</p>
            <p className="text-[#1b1a18]">
              {ownBooking.taken
                ? t("booking.ownBookingTaken")
                : t("booking.ownBookingBody", {
                    date: formatBookingDateEs(bookingDate),
                    time: formatTime12h(ownBooking.startTime),
                  })}
            </p>
            {ownBooking.taken ? (
              <Button
                type="button"
                variant="outline"
                className="w-full bg-white"
                onClick={props.onClose}
              >
                {t("agendar.booking.modal.text022")}
              </Button>
            ) : (
              <>
                {ownBooking.canMarkTaken ? (
                  <Button
                    type="button"
                    className="w-full bg-green-base hover:bg-green-hover"
                    disabled={taking || releasing}
                    onClick={() => void takeOwnBooking()}
                  >
                    {taking ? "Guardando..." : t("booking.ownBookingTake")}
                  </Button>
                ) : (
                  <p className="text-xs text-black/55">
                    {t("booking.ownBookingTakeLater")}
                  </p>
                )}
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full border-red-300 bg-white text-red-700 hover:bg-red-50 hover:text-red-800"
                    disabled={releasing || taking}
                    onClick={() => void releaseOwnBooking()}
                  >
                    {releasing ? "Liberando..." : t("booking.ownBookingRelease")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full bg-white"
                    disabled={releasing || taking}
                    onClick={props.onClose}
                  >
                    {t("booking.ownBookingKeep")}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : null}
        {sameDayPrompt && !isCurrentBookingConfirmed ? (
          <div className="space-y-3 rounded-inner border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <p className="font-semibold">{t("booking.sameDayTitle")}</p>
            <p>
              {t("booking.sameDayBody", {
                date: formatBookingDateEs(bookingDate),
                time: formatTime12h(sameDayBooking?.startTime ?? ""),
              })}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                type="button"
                className="w-full bg-green-base hover:bg-green-hover"
                onClick={() => {
                  setSameDayAcceptedFor(sameDayKey)
                  setSameDayPromptFor(null)
                  void submitBooking({ changeSameDay: true })
                }}
              >
                {t("booking.sameDayConfirm")}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-full bg-white"
                onClick={() => setSameDayPromptFor(null)}
              >
                {t("booking.sameDayCancel")}
              </Button>
            </div>
          </div>
        ) : null}
        <div
          className={`grid gap-2 ${isCurrentBookingConfirmed ? "sm:grid-cols-2" : ""}`}
          hidden={(sameDayPrompt || ownBooking != null) && !isCurrentBookingConfirmed}
        >
          <Button
            type="submit"
            className="w-full gap-2 bg-green-base hover:bg-green-hover"
            disabled={
              isCurrentBookingConfirmed ||
              pending ||
              !canSubmit ||
              (sessionUser != null && checkOk === false)
            }
          >
            {isCurrentBookingConfirmed ? (
              <>
                <CircleCheck className="h-4 w-4" />
                {t("agendar.booking.modal.text021")}</>
            ) : sessionUser == null ? (
              "Iniciar sesión para reservar"
            ) : pending ? (
              "Guardando..."
            ) : (
              t("booking.confirm")
            )}
          </Button>
          {isCurrentBookingConfirmed ? (
            <Button
              type="button"
              variant="outline"
              className="w-full border-green-base/40 bg-white text-green-base hover:bg-green-base/10 hover:text-green-hover"
              onClick={props.onClose}
            >
              {t("agendar.booking.modal.text022")}</Button>
          ) : null}
        </div>
      </form>


    </>
  )
}

export function AgendarBookingModal(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialDate?: string | null
  initialSlotId?: string | null
  onBooked?: () => void
}) {
  const { t } = useTranslation()
  const [data, setData] = useState<AgendarData | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (!props.open) return
    if (data != null) return
    setLoading(true)
    setLoadError(null)
    loadAgendarDataAction()
      .then((result) => {
        setData(result)
        setLoading(false)
      })
      .catch(() => {
        setLoadError(t("booking.scheduleLoadError"))
        setLoading(false)
      })
  }, [props.open, data, t])

  function handleClose() {
    props.onOpenChange(false)
  }

  const formKey = `${props.initialDate ?? ""}-${props.initialSlotId ?? ""}-${props.open ? "1" : "0"}`

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">{t("agendar.booking.modal.text029")}</DialogTitle>
          <DialogDescription>
            {t("agendar.booking.modal.text030")}</DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="py-8 text-center text-sm text-black/60">{t("agendar.booking.modal.text031")}</p>
        ) : loadError ? (
          <div className="space-y-4 py-4">
            <p className="text-sm text-red-600">{loadError}</p>
            <Button
              type="button"
              variant="outline"
              className="w-full border-green-base/40 bg-white text-green-base hover:bg-green-base/10 hover:text-green-hover"
              onClick={() => {
                setData(null)
                setLoadError(null)
              }}
            >
              {t("agendar.booking.modal.text032")}</Button>
          </div>
        ) : data != null ? (
          <AgendarBookingForm
            key={formKey}
            slots={data.slots}
            defaultDate={data.defaultDate}
            todayStr={data.todayStr}
            disabledSlotDateKeys={data.disabledSlotDateKeys}
            bookedBySlotDate={data.bookedBySlotDate}
            initialDate={props.initialDate ?? undefined}
            initialSlotId={props.initialSlotId ?? undefined}
            publicPlans={data.suggestedPlans}
            onClose={handleClose}
            onBooked={props.onBooked}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
