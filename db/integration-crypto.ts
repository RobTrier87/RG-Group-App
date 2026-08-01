function bytesFromBase64(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function base64FromBytes(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function encryptIntegrationSecret(secret: string, keyValue: string | undefined) {
  if (!keyValue) throw new Error("Der geschützte Integrationsspeicher ist noch nicht eingerichtet.");
  const rawKey = bytesFromBase64(keyValue);
  if (rawKey.length !== 32) throw new Error("Der geschützte Integrationsspeicher ist ungültig eingerichtet.");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(secret));
  return `${base64FromBytes(iv)}.${base64FromBytes(new Uint8Array(encrypted))}`;
}

export async function decryptIntegrationSecret(payload: string, keyValue: string | undefined) {
  if (!keyValue) throw new Error("Der geschützte Integrationsspeicher ist noch nicht eingerichtet.");
  const rawKey = bytesFromBase64(keyValue);
  if (rawKey.length !== 32) throw new Error("Der geschützte Integrationsspeicher ist ungültig eingerichtet.");
  const [ivValue, encryptedValue] = payload.split(".");
  if (!ivValue || !encryptedValue) throw new Error("Die gespeicherte Verbindung ist ungültig.");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  try {
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytesFromBase64(ivValue) }, key, bytesFromBase64(encryptedValue));
    return new TextDecoder().decode(decrypted);
  } catch {
    throw new Error("Die gespeicherte Verbindung konnte nicht entschlüsselt werden.");
  }
}
