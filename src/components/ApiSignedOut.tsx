// What a signed-out visitor sees at verxl.com/api: what the API is, a working request, and one clear way in.
import React, { useEffect, useState } from "react";
import { ArrowRight, Check, Mail, Lock, Wallet, RefreshCw, Smartphone, Eye, EyeOff, GitBranch, Cpu, Zap } from "lucide-react";

type Form = React.FormEvent;
export type ApiSignedOutProps = {
  statusMsg: { type: string; text: string } | null;
  emailInput: string; setEmailInput: (v: string) => void;
  passwordInput: string; setPasswordInput: (v: string) => void;
  otpInput: string; setOtpInput: (v: string) => void;
  otpSent: boolean; setOtpSent: (v: boolean) => void; otpSending: boolean; loading: boolean;
  authMode: "otp" | "password"; setAuthMode: (m: "otp" | "password") => void;
  loginRequires2fa: boolean; cancel2fa: () => void;
  loginTotpInput: string; setLoginTotpInput: (v: string) => void;
  loginRecoveryInput: string; setLoginRecoveryInput: (v: string) => void;
  useRecoveryLogin: boolean; setUseRecoveryLogin: (v: boolean) => void;
  loginSubmitting: boolean;
  onSendOtp: (e: Form) => void; onVerifyOtp: (e: Form) => void; onPasswordLogin: (e: Form) => void; onVerify2fa: (e: Form) => void;
  onWallet: () => void;
};

const SNIPS = {
  python: `from openai import OpenAI

client = OpenAI(
    base_url="https://verxl.com/v1",
    api_key="vrxl_…",
)
reply = client.chat.completions.create(
    model="bonsai-2.5-27b",
    messages=[{"role": "user", "content": "Hi"}],
)`,
  node: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://verxl.com/v1",
  apiKey: "vrxl_…",
});
const reply = await client.chat.completions.create({
  model: "bonsai-2.5-27b",
  messages: [{ role: "user", content: "Hi" }],
});`,
  curl: `curl https://verxl.com/v1/chat/completions \\
  -H "Authorization: Bearer vrxl_…" \\
  -d '{
    "model": "bonsai-2.5-27b",
    "messages": [{"role": "user", "content": "Hi"}]
  }'`,
};

const input = "w-full rounded-lg border border-white/12 bg-[#05070b] px-3.5 py-3 text-[14px] text-white placeholder-[#4c585e] outline-none transition focus:border-[#b8f6dd]/60";
const primary = "flex w-full items-center justify-center gap-2 rounded-lg bg-[#b8f6dd] py-3 text-[14px] font-medium text-[#07110d] transition hover:bg-[#d4fbe9] disabled:opacity-50";

export const ApiSignedOut: React.FC<ApiSignedOutProps> = (P) => {
  const [lang, setLang] = useState<keyof typeof SNIPS>("python");
  const [models, setModels] = useState<number | null>(null);
  const [needPw, setNeedPw] = useState(false);
  const [showPw, setShowPw] = useState(false);
  useEffect(() => { fetch("/v1/models").then((r) => r.json()).then((j: any) => setModels((j.data || []).length)).catch(() => {}); }, []);

  return (
    <div className="min-h-[calc(100svh-52px)] bg-[#05070b] font-sans text-[#eef3f1]" style={{ backgroundImage: "radial-gradient(900px 500px at 15% -10%, rgba(184,246,221,.08), transparent 60%)" }}>
      <div className="mx-auto grid max-w-[1240px] gap-12 px-5 py-14 sm:px-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-16 lg:py-20">
        {/* what it is */}
        <div className="min-w-0">
          <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#b8f6dd]/80">Verxl API</div>
          <h1 className="mt-5 text-[clamp(2.8rem,6vw,5.2rem)] font-semibold leading-[0.9] tracking-[-0.055em] text-white">One key.<br /><span className="text-[#6f7d83]">Every model.</span></h1>
          <p className="mt-6 max-w-[540px] text-[17px] leading-7 text-[#a9b6b2]">Point any OpenAI SDK at Verxl. Official models, Verxl's own GPU, models people share from home and your own subscriptions all answer to the same key. You pay what the model costs, plus 0.5%.</p>

          <div className="mt-9 overflow-hidden rounded-[14px] border border-white/10 bg-[#090d12] shadow-[0_40px_100px_-40px_rgba(0,0,0,.9)]">
            <div className="flex items-center gap-2 border-b border-white/[0.07] bg-[#0b1016] px-3 py-2">
              <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" /><span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" /><span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
              <div className="ml-3 flex gap-1">{(Object.keys(SNIPS) as (keyof typeof SNIPS)[]).map((k) => <button key={k} type="button" onClick={() => setLang(k)} className={`px-2 py-0.5 font-mono text-[11px] ${lang === k ? "bg-white/10 text-white" : "text-[#65737b] hover:text-white"}`}>{k}</button>)}</div>
              <span className="ml-auto font-mono text-[10px] text-[#4c585e]">the code you already have</span>
            </div>
            <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-[21px] text-[#c9d3d1]">{SNIPS[lang]}</pre>
          </div>

          <div className="mt-6 grid gap-px overflow-hidden rounded-[14px] border border-white/10 bg-white/10 sm:grid-cols-3">
            {[[Zap, models && models >= 10 ? `${models} models` : "Every model", "Official, Verxl GPU, shared from home. One list."], [GitBranch, "Never a dead end", "Routes fall through to the next model on a 429 or an outage."], [Cpu, "0.5% on top", "Of what the model costs. No subscription, no markup on top of that."]].map(([I, h, d]: any) => (
              <div key={h} className="bg-[#05070b] p-5"><I className="h-4 w-4 text-[#b8f6dd]" strokeWidth={1.6} /><div className="mt-3 text-[15px] text-white">{h}</div><div className="mt-1 text-[12.5px] leading-5 text-[#8b989e]">{d}</div></div>
            ))}
          </div>
          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[13px]">
            <a href="/playground" className="text-[#b8f6dd] hover:underline">Try a model first, no account →</a>
            <a href="/docs" className="text-[#8b989e] hover:text-white">Docs</a>
            <a href="/registry" className="text-[#8b989e] hover:text-white">All models and prices</a>
          </div>
        </div>

        {/* the way in */}
        <div className="min-w-0 lg:pt-6">
          <div className="lg:sticky lg:top-24">
            <div className="rounded-[18px] border border-white/10 bg-[#080b10] p-7 shadow-[0_40px_120px_-40px_rgba(184,246,221,.12)]">
              {P.loginRequires2fa ? (
                <form onSubmit={P.onVerify2fa} className="space-y-4">
                  <Smartphone className="h-6 w-6 text-[#b8f6dd]" strokeWidth={1.5} />
                  <div><div className="text-[20px] font-semibold tracking-[-0.02em] text-white">Two-step code</div><p className="mt-1 text-[13.5px] text-[#8b989e]">{P.useRecoveryLogin ? "Enter one of your recovery codes." : "Enter the six digits from your authenticator app."}</p></div>
                  {P.useRecoveryLogin
                    ? <input autoFocus required placeholder="xxxx-xxxx" value={P.loginRecoveryInput} onChange={(e) => P.setLoginRecoveryInput(e.target.value)} className={`${input} text-center font-mono`} />
                    : <input autoFocus required inputMode="numeric" maxLength={6} placeholder="000000" value={P.loginTotpInput} onChange={(e) => P.setLoginTotpInput(e.target.value.replace(/\D/g, ""))} className={`${input} text-center font-mono text-[22px] tracking-[0.5em]`} />}
                  <button type="submit" disabled={P.loginSubmitting} className={primary}>{P.loginSubmitting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}Sign in</button>
                  <div className="flex justify-between text-[12.5px]"><button type="button" onClick={() => P.setUseRecoveryLogin(!P.useRecoveryLogin)} className="text-[#8b989e] hover:text-white">{P.useRecoveryLogin ? "Use the app code" : "Use a recovery code"}</button><button type="button" onClick={P.cancel2fa} className="text-[#8b989e] hover:text-white">Cancel</button></div>
                </form>
              ) : P.authMode === "password" ? (
                <form onSubmit={P.onPasswordLogin} className="space-y-4">
                  <div><div className="text-[20px] font-semibold tracking-[-0.02em] text-white">Sign in with a password</div><p className="mt-1 text-[13.5px] text-[#8b989e]">For accounts that set one up.</p></div>
                  <input type="email" required autoComplete="email" placeholder="you@example.com" value={P.emailInput} onChange={(e) => P.setEmailInput(e.target.value)} className={input} />
                  <div className="relative"><input type={showPw ? "text" : "password"} required autoComplete="current-password" placeholder="Password" value={P.passwordInput} onChange={(e) => P.setPasswordInput(e.target.value)} className={`${input} pr-11`} /><button type="button" onClick={() => setShowPw(!showPw)} className="absolute right-3 top-3 text-[#65737b] hover:text-white">{showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button></div>
                  <button type="submit" disabled={P.loginSubmitting} className={primary}>{P.loginSubmitting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}Sign in</button>
                  <button type="button" onClick={() => P.setAuthMode("otp")} className="w-full text-center text-[12.5px] text-[#8b989e] hover:text-white">Email me a code instead</button>
                </form>
              ) : !P.otpSent ? (
                <form onSubmit={P.onSendOtp} className="space-y-4">
                  <div><div className="text-[22px] font-semibold tracking-[-0.02em] text-white">Get your API key</div><p className="mt-1 text-[13.5px] leading-6 text-[#8b989e]">Sign in or create an account with your email. We send a six-digit code, no password needed.</p></div>
                  <div className="relative"><Mail className="absolute left-3.5 top-3.5 h-4 w-4 text-[#4c585e]" /><input type="email" required autoFocus autoComplete="email" placeholder="you@example.com" value={P.emailInput} onChange={(e) => P.setEmailInput(e.target.value)} className={`${input} pl-10`} /></div>
                  {needPw && <input type="password" autoComplete="current-password" placeholder="Your password" value={P.passwordInput} onChange={(e) => P.setPasswordInput(e.target.value)} className={input} />}
                  <button type="submit" disabled={P.otpSending} className={primary}>{P.otpSending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}{P.otpSending ? "Sending…" : "Continue with email"}</button>
                  {!needPw && <button type="button" onClick={() => setNeedPw(true)} className="w-full text-center text-[12px] text-[#65737b] hover:text-white">I protect email sign-in with a password</button>}
                </form>
              ) : (
                <form onSubmit={P.onVerifyOtp} className="space-y-4">
                  <div><div className="text-[22px] font-semibold tracking-[-0.02em] text-white">Check your email</div><p className="mt-1 text-[13.5px] text-[#8b989e]">We sent a code to <span className="text-white">{P.emailInput}</span>.</p></div>
                  <input autoFocus required inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" value={P.otpInput} onChange={(e) => P.setOtpInput(e.target.value.replace(/\D/g, ""))} className={`${input} text-center font-mono text-[24px] tracking-[0.5em]`} />
                  <button type="submit" disabled={P.loading || P.otpInput.length < 6} className={primary}>{P.loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}Sign in</button>
                  <button type="button" onClick={() => P.setOtpSent(false)} className="w-full text-center text-[12.5px] text-[#8b989e] hover:text-white">Use a different email</button>
                </form>
              )}

              {P.statusMsg && P.statusMsg.type !== "success" && (
                <div className={`mt-4 rounded-lg border px-3 py-2 text-[12.5px] ${P.statusMsg.type === "error" ? "border-[#ff8a8a]/30 text-[#ffb4b4]" : "border-white/10 text-[#a9b6b2]"}`}>{P.statusMsg.text}</div>
              )}

              {!P.loginRequires2fa && (
                <>
                  <div className="my-6 flex items-center gap-3 text-[11px] text-[#4c585e]"><span className="h-px flex-1 bg-white/10" />or<span className="h-px flex-1 bg-white/10" /></div>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={P.onWallet} className="flex items-center justify-center gap-2 rounded-lg border border-white/12 py-2.5 text-[13px] text-[#dfe7e4] transition hover:border-white/30"><Wallet className="h-4 w-4" />Wallet</button>
                    <button type="button" onClick={() => P.setAuthMode(P.authMode === "password" ? "otp" : "password")} className="flex items-center justify-center gap-2 rounded-lg border border-white/12 py-2.5 text-[13px] text-[#dfe7e4] transition hover:border-white/30"><Lock className="h-4 w-4" />{P.authMode === "password" ? "Email code" : "Password"}</button>
                  </div>
                </>
              )}
            </div>
            <div className="mt-5 space-y-2 px-1 text-[12.5px] leading-5 text-[#65737b]">
              <div className="flex gap-2"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7ee2b8]" />Deposit from $1 in USDC to unlock your key. You pay per token after that.</div>
              <div className="flex gap-2"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7ee2b8]" />The same account signs you in to Chat, Code and the apps.</div>
              <div className="flex gap-2"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#7ee2b8]" />Sepolia test run: expect rough edges while we test.</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
