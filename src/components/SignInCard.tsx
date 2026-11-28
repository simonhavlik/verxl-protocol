// One clear way in: email code (no password needed) or a MetaMask wallet.
import React, { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { connectMetaMask } from "../lib/wallet";

export const SignInCard: React.FC<{ title?: string; subtitle?: string }> = ({
  title = "Sign in to Verxl",
  subtitle = "One account for all your models. We email you a 6-digit code; no password needed.",
}) => {
  const { loginWithToken, loginWithWallet } = useAuth();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ err?: boolean; text: string } | null>(null);

  const sendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes("@")) { setMsg({ err: true, text: "Enter your email address." }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/auth/send-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: email.trim() }) });
      const d: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Couldn't send the code.");
      setStep("code"); setMsg({ text: `Code sent to ${email.trim()}. Check spam if it doesn't arrive in a minute.` });
    } catch (e: any) { setMsg({ err: true, text: e.message }); } finally { setBusy(false); }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.trim().length !== 6) { setMsg({ err: true, text: "Enter the 6-digit code from the email." }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/auth/verify-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: email.trim(), code: code.trim() }) });
      const d: any = await r.json().catch(() => ({}));
      if (!r.ok || !d.token) throw new Error(d.error || "That code didn't work.");
      await loginWithToken(d.token);
    } catch (e: any) { setMsg({ err: true, text: e.message }); } finally { setBusy(false); }
  };

  const wallet = async () => {
    setBusy(true); setMsg(null);
    try {
      const accounts = await connectMetaMask();
      if (!accounts?.[0]) throw new Error("No wallet account selected.");
      const r = await loginWithWallet(accounts[0]);
      if (!r.success) throw new Error(r.error || "Wallet sign-in failed.");
    } catch (e: any) { setMsg({ err: true, text: e.message || "MetaMask isn't available in this browser." }); } finally { setBusy(false); }
  };

  const input = "w-full bg-[#070A0F] border border-white/15 px-3 py-2.5 text-[14px] text-white focus:outline-none focus:border-[#B8F6DD]/70";
  const primary = "w-full bg-[#B8F6DD] text-[#070A0F] py-2.5 text-[13px] font-medium hover:bg-white disabled:opacity-50";

  return (
    <div className="w-full max-w-[400px] border border-white/10 bg-[#0A0F14] p-6 space-y-4" id="sign-in">
      <div className="space-y-1">
        <h2 className="text-[20px] font-medium tracking-[-0.02em] text-white">{title}</h2>
        <p className="text-[13px] text-[#8B989E]">{subtitle}</p>
      </div>
      {step === "email" ? (
        <form onSubmit={sendCode} className="space-y-2.5">
          <label htmlFor="signin-email" className="block text-[12px] text-[#8FA39B]">Email</label>
          <input id="signin-email" type="email" autoComplete="email" className={input} placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" className={primary} disabled={busy}>{busy ? "Sending…" : "Email me a code"}</button>
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-2.5">
          <label htmlFor="signin-code" className="block text-[12px] text-[#8FA39B]">6-digit code</label>
          <input id="signin-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className={`${input} font-mono tracking-[0.3em] text-[18px]`} placeholder="000000" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          <button type="submit" className={primary} disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
          <button type="button" className="w-full text-[12px] text-[#8B989E] hover:text-white" onClick={() => { setStep("email"); setCode(""); setMsg(null); }}>Use a different email</button>
        </form>
      )}
      {msg && <p className={`text-[12px] ${msg.err ? "text-[#D99A9A]" : "text-[#B8F6DD]"}`}>{msg.text}</p>}
      <div className="flex items-center gap-3 text-[11px] text-[#65737B]"><span className="h-px flex-1 bg-white/10" />or<span className="h-px flex-1 bg-white/10" /></div>
      <button type="button" onClick={wallet} disabled={busy} className="w-full border border-white/15 py-2.5 text-[13px] text-[#C9D3D1] hover:border-white/40 hover:text-white disabled:opacity-50">
        Continue with MetaMask
      </button>
    </div>
  );
};
