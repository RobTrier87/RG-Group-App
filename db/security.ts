const encoder = new TextEncoder();

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string) {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

async function derive(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: salt as unknown as BufferSource, iterations, hash: "SHA-256" }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  // Cloudflare Workers supports PBKDF2 up to 100,000 iterations.
  return `pbkdf2$100000$${toHex(salt)}$${toHex(await derive(password, salt, 100000))}`;
}

export async function verifyPassword(password: string, stored: string | null) {
  if (!stored) return false;
  const [kind, iterationValue, saltHex, hashHex] = stored.split("$");
  const iterations = Number.parseInt(iterationValue, 10);
  if (kind !== "pbkdf2" || !Number.isInteger(iterations) || iterations < 10000 || iterations > 100000 || !saltHex || !hashHex) return false;
  const actual = await derive(password, fromHex(saltHex), iterations);
  const expected = fromHex(hashHex);
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) difference |= actual[index] ^ expected[index];
  return difference === 0;
}

export async function hashToken(token: string) {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))));
}

export function newToken() {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}
