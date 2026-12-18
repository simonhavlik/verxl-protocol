import React from "react";
import { ArrowLeft, KeyRound, Route, MessageSquare, Server, Terminal, Wallet, Cpu, Search } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { preloadRoute } from "../lib/routePreload";

interface ProductRailProps {
  activeTab: string;
  onNavigate: (tab: string) => void;
  walletAddress?: string | null;
  onConnectWallet?: () => void;
  appMode?: boolean;
}

const items = [
  { id: "chat", label: "Chat", icon: MessageSquare, hint: "Chat and Code" },
  { id: "playground", label: "Playground", icon: Terminal, hint: "Try a model" },
  { id: "console", label: "API", icon: KeyRound, hint: "Keys, usage, billing" },
  { id: "routes", label: "Routes", icon: Route, hint: "Your providers and fallbacks" },
  { id: "share", label: "Share", icon: Cpu, hint: "Share your computer" },
  { id: "registry", label: "Models", icon: Server, hint: "Every model and its price" },
];
const tip = "pointer-events-none absolute left-full z-50 ml-2 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#0d1116] px-2.5 py-1.5 font-sans text-[12px] text-white/85 opacity-0 shadow-xl transition group-hover:opacity-100";

export const ProductRail: React.FC<ProductRailProps> = ({
  activeTab,
  onNavigate,
  walletAddress,
  onConnectWallet,
  appMode = false,
}) => {
  const { user } = useAuth();
  const account = user?.wallet_address || walletAddress;

  return (
    <aside className="relative z-30 hidden h-dvh w-[72px] shrink-0 flex-col items-center border-r border-white/[0.07] bg-[#080c10] font-sans lg:flex">
      {appMode ? (
        <div className="flex h-[52px] w-full items-center justify-center border-b border-white/[0.07] text-[#b8f6dd]" aria-hidden="true">
          <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="none">
            <path d="M3 4l9 16 9-16" stroke="#b8f6dd" strokeWidth="2" />
            <path d="M7.5 4L12 12l4.5-8" stroke="#ffffff" strokeWidth="1" opacity="0.55" />
          </svg>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onNavigate("overview")}
          className="group relative flex h-[52px] w-full items-center justify-center border-b border-white/[0.07] text-[#b8f6dd] transition hover:bg-white/[0.025]"
          aria-label="Verxl home"
        >
          <svg viewBox="0 0 24 24" className="h-[19px] w-[19px]" fill="none" aria-hidden="true">
            <path d="M3 4l9 16 9-16" stroke="#b8f6dd" strokeWidth="2" />
            <path d="M7.5 4L12 12l4.5-8" stroke="#ffffff" strokeWidth="1" opacity="0.55" />
          </svg>
          <span className={tip}>
            Verxl home
          </span>
        </button>
      )}

      <nav className="flex w-full flex-col items-center gap-0.5 px-1.5 py-2">
        <button type="button" onClick={() => window.dispatchEvent(new Event("verxl:search"))} aria-label="Search pages and settings (⌘K)"
          className="group relative mb-1 flex w-full flex-col items-center gap-1 rounded-lg py-2 text-white/45 transition hover:bg-white/[0.04] hover:text-white">
          <Search className="h-[17px] w-[17px]" />
          <span className="text-[10.5px] leading-none">Search</span>
          <span className={tip}>Search pages and settings · ⌘K</span>
        </button>
        {items.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                preloadRoute(item.id);
                onNavigate(item.id);
              }}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className={`group relative flex w-full flex-col items-center gap-1 rounded-lg py-2 transition ${
                active ? "bg-white/[0.07] text-white" : "text-white/45 hover:bg-white/[0.04] hover:text-white"
              }`}
            >
              <Icon className={`h-[17px] w-[17px] ${active ? "text-[#b8f6dd]" : ""}`} />
              <span className="text-[10.5px] leading-none">{item.label}</span>
              <span className={tip}>{item.hint}</span>
            </button>
          );
        })}
      </nav>

      <div className="mt-auto flex w-full flex-col items-center gap-1 border-t border-white/[0.07] py-2">
        {account ? (
          <button
            type="button"
            onClick={() => { window.history.pushState(null, "", "/console#security"); onNavigate("console"); window.dispatchEvent(new HashChangeEvent("hashchange")); }}
            className="group relative flex w-full flex-col items-center gap-1 py-2 text-white/45 transition hover:text-white"
            aria-label="Account"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#b8f6dd]/15 text-[10px] font-medium text-[#b8f6dd]">{(user?.email && !user.email.endsWith("@web3.verxl.user") ? user.email[0] : "0x").toUpperCase().slice(0, 2)}</span>
            <span className="text-[10.5px] leading-none">Account</span>
            <span className={tip}>
              {account.slice(0, 6)}…{account.slice(-4)} · security and sign-in
            </span>
          </button>
        ) : onConnectWallet ? (
          <button
            type="button"
            onClick={onConnectWallet}
            className="group relative flex w-full flex-col items-center gap-1 py-2 text-white/45 transition hover:text-white"
            aria-label="Sign in"
          >
            <Wallet className="h-4 w-4" />
            <span className="text-[10.5px] leading-none">Sign in</span>
            <span className={tip}>
              Sign in with a wallet
            </span>
          </button>
        ) : null}
        {!appMode && (
          <button
            type="button"
            onClick={() => onNavigate("overview")}
            className="group relative flex w-full flex-col items-center gap-1 py-2 text-white/45 transition hover:text-white"
            aria-label="Back to the website"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="text-[10.5px] leading-none">Website</span>
            <span className={tip}>
              Back to the website
            </span>
          </button>
        )}
      </div>
    </aside>
  );
};
