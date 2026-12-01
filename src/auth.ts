import { createHash, createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [alg, saltB64, hashB64] = stored.split("$");
  if (alg !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const got = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(got, expected);
}

/** Token de sessão assinado (HMAC): base64url(payload).assinatura */
export interface Session {
  uid: string;
  wid: string;
  exp: number; // epoch segundos
  iat?: number; // emitida em (epoch segundos); sessões anteriores à troca de senha são recusadas
  iatMs?: number; // o mesmo, em milissegundos (sessões antigas não têm: cai na comparação em segundos)
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signSession(s: Omit<Session, "exp" | "iat">, secret: string, ttlDays = 30) {
  const ms = Date.now();
  const now = Math.floor(ms / 1000);
  const payload = b64u(JSON.stringify({ ...s, iat: now, iatMs: ms, exp: now + ttlDays * 86400 }));
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(token: string | undefined, secret: string): Session | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString()) as Session;
    return s.exp > Date.now() / 1000 ? s : null;
  } catch {
    return null;
  }
}

/** Token aleatório para links de uso único; no banco só fica o hash. */
export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

/**
 * Senha provisória para convites: 3 blocos de 4 caracteres (ex.: "Kp7m-X3qa-9Wze"), fácil de ditar e copiar.
 * Sem caracteres que se confundem (0/O, 1/l/I). ~68 bits de entropia, sorteados com crypto.randomInt.
 * Sempre tem minúscula, maiúscula e número.
 */
export const TEMP_PASSWORD_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generateTempPassword(): string {
  for (;;) {
    const raw = Array.from({ length: 12 }, () => TEMP_PASSWORD_ALPHABET[randomInt(TEMP_PASSWORD_ALPHABET.length)]).join("");
    if (/[a-z]/.test(raw) && /[A-Z]/.test(raw) && /[0-9]/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
  }
}

/** A sessão foi emitida antes da última troca de senha? (então não vale mais) */
export function issuedBefore(s: Session, changed: Date | null) {
  if (!changed) return false;
  if (typeof s.iatMs === "number") return s.iatMs < changed.getTime();
  return (s.iat ?? 0) < Math.floor(changed.getTime() / 1000);
}
