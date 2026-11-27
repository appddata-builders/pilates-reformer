import { randomBytes } from "node:crypto"
import { and, eq, isNull } from "drizzle-orm"
import type { AnyDb } from "@/lib/db"
import * as schema from "@/lib/db/schema"
import { EmailTakenError, signUpCognitoUser } from "@/lib/cognito"

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"

// Mismo formato que los ids que generaba better-auth: 32 alfanuméricos.
export function generateUserId(): string {
  return Array.from(randomBytes(32), (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("")
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

export type NewUserAccount = {
  name: string
  email: string
  password: string
  role: "alumno" | "coach" | "admin" | "root"
  phone?: string | null
  birthdate?: string | null
}

/**
 * Alta completa, como el sign-up de refautomex: SignUp en Cognito y fila en
 * `user` con el `sub` (UserSub) en `cognito_id`. La cuenta queda sin confirmar:
 * Cognito manda un código al correo y la persona lo escribe la primera vez que
 * entra (app/login).
 *
 * Si el correo es de una alumn@ que el estudio dio de alta sin cuenta
 * (lib/guest-alumnos.ts), la cuenta se queda con ESA fila: su plan, reservas y
 * pagos ya cuelgan de ella y no hay nada que mover. `claimedGuest` lo avisa.
 * Iniciar sesión sigue pidiendo el código que Cognito manda al correo, así que
 * sólo quien lo recibe se queda con lo apartado.
 *
 * Lanza EmailTakenError si el correo ya es de alguien con cuenta (en la base o
 * en Cognito) y CognitoPasswordError si la contraseña no pasa la política del
 * user pool.
 */
export async function createUserAccount(
  db: AnyDb,
  input: NewUserAccount,
): Promise<{ id: string; claimedGuest: boolean }> {
  const email = normalizeEmail(input.email)

  const [taken] = await db
    .select({ id: schema.user.id, cognitoId: schema.user.cognitoId, role: schema.user.role })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1)

  const guest =
    taken != null && taken.cognitoId == null && taken.role === "alumno" && input.role === "alumno"
      ? taken
      : null
  if (taken != null && guest == null) throw new EmailTakenError()

  const { sub } = await signUpCognitoUser({ email, password: input.password })

  if (guest != null) {
    // Lo que escribe la persona al registrarse manda sobre lo que capturó el
    // estudio; lo que no escribe se queda como estaba.
    const claimed = await db
      .update(schema.user)
      .set({
        cognitoId: sub,
        name: input.name.trim(),
        ...(input.phone != null && input.phone.trim() !== "" ? { phone: input.phone.trim() } : {}),
        ...(input.birthdate != null && input.birthdate !== "" ? { birthdate: input.birthdate } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(schema.user.id, guest.id), isNull(schema.user.cognitoId)))
      .returning({ id: schema.user.id })
    if (claimed.length === 0) {
      console.error(`[alta] La cuenta de Cognito de ${email} quedó sin fila: otra alta ligó primero a esa alumn@.`)
      throw new EmailTakenError()
    }
    return { id: guest.id, claimedGuest: true }
  }

  const id = generateUserId()
  try {
    await db.insert(schema.user).values({
      id,
      name: input.name.trim(),
      email,
      role: input.role,
      phone: input.phone ?? null,
      birthdate: input.birthdate ?? null,
      enabled: true,
      cognitoId: sub,
    })
  } catch (e) {
    // Sin APIs de admin no se puede deshacer el SignUp: la cuenta queda en
    // Cognito y ese correo no se podrá volver a registrar hasta borrarla allá.
    console.error(`[alta] La cuenta de Cognito de ${email} quedó sin fila en la base:`, e)
    throw e
  }
  return { id, claimedGuest: false }
}
