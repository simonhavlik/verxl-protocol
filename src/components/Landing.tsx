// Home page side section: Routes, bring your own keys. One compact block under the protocol home, like BYOK on OpenRouter.
import React from "react";

export const Landing: React.FC<{ onNavigate: (tab: string) => void }> = ({ onNavigate }) => (
  <section className="border-t border-white/10">
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-12 grid gap-6 lg:grid-cols-[1fr_auto] items-center">
      <div className="space-y-2">
        <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#65737B]">Bring your own keys</div>
        <h2 className="text-[24px] sm:text-[28px] tracking-[-0.03em] font-medium text-white">Routes: your own keys and plans behind one Verxl key</h2>
        <p className="text-[14px] text-[#8B989E] max-w-[70ch]">
          Connect your ChatGPT plan, API keys (OpenRouter, DeepSeek, Kilo, Groq, xAI…) or any OpenAI-compatible server,
          put them in order, and call the route by name. If one is down or busy, the next one answers. Free with your own keys.
        </p>
      </div>
      <button type="button" onClick={() => onNavigate("byok")} className="justify-self-start border border-white/15 px-5 py-2.5 text-[14px] text-white hover:border-white/40">
        Bring your own keys
      </button>
    </div>
  </section>
);
