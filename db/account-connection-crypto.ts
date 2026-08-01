const encoder = new TextEncoder();

function bytesFromBase64(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function base64FromBytes(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function additionalData(company: string, provider: string) {
  return encoder.encode(`rg-account-connection:v1:${company}:${provider}`);
}

async function encryptionKey(keyValue: string | undefined, usage: KeyUsage) {
  if (!keyValue) throw new Error("Der geschützte Integrationsspeicher ist noch nicht eingerichtet.");
  const rawKey = bytesFromBase64(keyValue);
  if (rawKey.length !== 32) throw new Error("Der geschützte Integrationsspeicher ist ungültig eingerichtet.");
  return crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, [usage]);
}

export async function encryptAccountSecret(secret: string, keyValue: string | undefined, company: string, provider: string) {
  const key = await encryptionKey(keyValue, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: additionalData(company, provider) }, key, encoder.encode(secret));
  return `v1.${base64FromBytes(iv)}.${base64FromBytes(new Uint8Array(encrypted))}`;
}

export async function decryptAccountSecret(payload: string, keyValue: string | undefined, company: string, provider: string) {
  const key = await encryptionKey(keyValue, "decrypt");
  const [version, ivValue, encryptedValue] = payload.split(".");
  if (version !== "v1" || !ivValue || !encryptedValue) throw new Error("Die gespeicherte Verbindung ist ungültig.");
  try {
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytesFromBase64(ivValue), additionalData: additionalData(company, provider) }, key, bytesFromBase64(encryptedValue));
    return new TextDecoder().decode(decrypted);
  } catch {
    throw new Error("Die gespeicherte Verbindung konnte für dieses Unternehmen nicht entschlüsselt werden.");
  }
}
