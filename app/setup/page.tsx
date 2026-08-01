"use client";

import { FormEvent, useState } from "react";

export default function SetupPage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password !== confirm) return setMessage("Die beiden Passwörter stimmen nicht überein.");
    const token = new URLSearchParams(window.location.search).get("token") ?? "";
    setBusy(true);
    const response = await fetch("/api/auth/setup-admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }) });
    const data = await response.json().catch(() => ({})) as { error?: string };
    setBusy(false);
    if (!response.ok) return setMessage(data.error ?? "Die Einrichtung konnte nicht abgeschlossen werden.");
    window.location.href = "/login";
  };
  return <main className="auth-page"><form className="auth-card" onSubmit={submit}><small>RG Group · Einmalige Einrichtung</small><h1>Admin‑Passwort setzen</h1><p>Benutzername: <b>Chef</b></p><label>Neues Passwort<input type="password" autoComplete="new-password" minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} required /></label><label>Passwort wiederholen<input type="password" autoComplete="new-password" minLength={12} value={confirm} onChange={(event) => setConfirm(event.target.value)} required /></label>{message && <p className="auth-error">{message}</p>}<button disabled={busy}>{busy ? "Wird eingerichtet …" : "Admin‑Zugang aktivieren"}</button><p className="hint">Mindestens 12 Zeichen. Dieses Passwort wird nicht angezeigt oder lesbar gespeichert.</p></form></main>;
}
