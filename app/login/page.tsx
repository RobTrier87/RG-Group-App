"use client";

import { FormEvent, useState } from "react";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const response = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password, remember }) });
    const data = await response.json() as { error?: string; user?: { mustChangePassword?: boolean } };
    setBusy(false);
    if (!response.ok) return setMessage(data.error ?? "Anmeldung nicht möglich.");
    const rawNext = new URLSearchParams(window.location.search).get("next") ?? "/";
    const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
    window.location.href = data.user?.mustChangePassword ? `/change-password?next=${encodeURIComponent(next)}` : next;
  };
  return <main className="auth-page"><form className="auth-card" onSubmit={submit}><small>RG Group</small><h1>Anmelden</h1><label>Benutzername<input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label><label>Passwort<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label><label className="remember-login"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} /> Eingeloggt bleiben</label>{message && <p className="auth-error">{message}</p>}<button disabled={busy}>{busy ? "Anmeldung läuft …" : "Anmelden"}</button></form></main>;
}
