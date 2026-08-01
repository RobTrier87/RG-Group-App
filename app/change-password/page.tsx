"use client";

import { FormEvent, useState } from "react";

export default function ChangePasswordPage() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmation) return setMessage("Die neuen Passwörter stimmen nicht überein.");
    setBusy(true);
    const response = await fetch("/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const data = await response.json() as { error?: string };
    setBusy(false);
    if (!response.ok) return setMessage(data.error ?? "Passwort konnte nicht geändert werden.");
    const rawNext = new URLSearchParams(window.location.search).get("next") ?? "/";
    const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
    window.location.href = next;
  };

  return <main className="auth-page"><form className="auth-card" onSubmit={submit}>
    <small>RG Group · Sicherheit</small>
    <h1>Neues Passwort festlegen</h1>
    <p>Bitte ändere dein persönliches Anfangspasswort, bevor du die App nutzt.</p>
    <label>Aktuelles Anfangspasswort<input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>
    <label>Neues Passwort<input type="password" autoComplete="new-password" minLength={10} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></label>
    <label>Neues Passwort wiederholen<input type="password" autoComplete="new-password" minLength={10} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required /></label>
    {message && <p className="auth-error">{message}</p>}
    <button disabled={busy}>{busy ? "Wird gespeichert …" : "Passwort speichern"}</button>
  </form></main>;
}
