// verxl.com/governance — the DAO as it is today: a test deployment on Sepolia, with nothing of real value in it.
// Says so first, then shows the real contract, the real proposals and the plan.
import React, { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Copy, Check, Vote, Clock, CheckCircle2, XCircle, FileText, Scale } from "lucide-react";
import "./home/home.css";

type Stats = { dao_address: string; network: string; treasury_eth: number; approval_threshold_pct: number; quorum_pct: number; total_proposals_count: number; block_height: number; aragon_app_url: string; etherscan_url: string; last_synced_at?: string };
type Voter = { voter: string; name: string; vote: "YES" | "NO" | "PENDING"; power: string };
type Proposal = { id: string; title: string; description: string; creatorName: string; status: "ACTIVE" | "PASSED" | "EXECUTED" | "REJECTED"; yesVotes: number; noVotes: number; totalVotingPower: number; approvalPct: number; quorumReached: boolean; startDate: string; endDate: string; aragonUrl: string; voters: Voter[] };

const DAO = "0xf0e51fB0FFBD8ef36281b6f643E0f7953BD5111a";
const day = (s: string) => new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function statusOf(p: Proposal) {
  const ended = new Date(p.endDate).getTime() < Date.now();
  if (p.status === "EXECUTED") return { label: "Executed", c: "#7ee2b8", I: CheckCircle2 };
  if (p.status === "PASSED") return { label: "Passed", c: "#7ee2b8", I: CheckCircle2 };
  if (p.status === "REJECTED") return { label: "Rejected", c: "#ff8a8a", I: XCircle };
  return ended ? { label: "Voting closed, not executed", c: "#e8d38a", I: Clock } : { label: "Voting open", c: "#b8f6dd", I: Vote };
}

const PLAN = [
  { k: "Live on Sepolia", d: "An Aragon OSx DAO where the three founders vote with a test VRXL token. Proposals and votes are real transactions on a test network, so they cost nothing and are worth nothing.", now: true },
  { k: "In the app today", d: "Fees, payouts and provider onboarding are run by the Verxl team, not by votes. The DAO records decisions; it does not execute them yet." },
  { k: "Planned", d: "A real token for staking by providers, slashing for dishonest ones, and fee changes decided by vote. None of it is issued or deployed. Dates depend on the test run." },
];
const SUPPLY = [["Compute providers", 40, "#b8f6dd"], ["DAO treasury", 30, "#9ab8d9"], ["Core contributors, 24 months vesting", 20, "#c9b8f6"], ["Community and test run", 10, "#e8d38a"]] as const;

export const Governance: React.FC = () => {
  const [stats, setStats] = useState<Stats | null>(null);
  const [props, setProps] = useState<Proposal[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    fetch("/api/governance/stats").then((r) => (r.ok ? r.json() : null)).then((j: any) => j && setStats(j)).catch(() => {});
    fetch("/api/governance/proposals").then((r) => (r.ok ? r.json() : null)).then((j: any) => setProps(j?.proposals || [])).catch(() => setProps([]));
  }, []);
  const etherscan = stats?.etherscan_url || `https://sepolia.etherscan.io/address/${DAO}`;
  const aragon = stats?.aragon_app_url || `https://app.aragon.org/dao/ethereum-sepolia/${DAO}`;

  return (
    <div className="vh min-h-screen">
      <section className="mx-auto max-w-[1200px] px-5 pb-10 pt-16 sm:px-8 lg:pt-20">
        <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#b8f6dd]/80">Governance</div>
        <h1 className="mt-5 text-[clamp(2.8rem,7vw,6rem)] font-semibold leading-[0.9] tracking-[-0.055em] text-white">Owned by its users.<br /><span className="text-[#6f7d83]">Eventually.</span></h1>
        <p className="mt-6 max-w-[620px] text-[17px] leading-7 text-[#a9b6b2]">Verxl is meant to be run by the people who use it and the people who serve it. The first step is a DAO on a test network, so we can learn how voting works before anything real depends on it.</p>

        <div className="mt-10 flex gap-4 rounded-[16px] border border-[#e8d38a]/35 bg-[#e8d38a]/[0.05] p-6">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#e8d38a]" strokeWidth={1.6} />
          <div>
            <div className="text-[16px] font-medium text-white">This is a test. Nothing here has value.</div>
            <p className="mt-2 max-w-[820px] text-[14px] leading-6 text-[#c9c3a8]">The DAO runs on Ethereum Sepolia, a test network. Its ETH is test ETH. The VRXL voting token exists only on Sepolia and only the three founders hold it: there is no sale, no airdrop, no listing, and nothing to buy. Anyone offering you one is not us. Proposals here are rehearsals and do not bind how Verxl is run. Verxl began as a university project at the Prague University of Economics and Business.</p>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-[1200px] px-5 pb-16 sm:px-8">
        <div className="grid gap-px overflow-hidden rounded-[16px] border border-white/10 bg-white/10 sm:grid-cols-2 lg:grid-cols-4">
          <div className="bg-[#05070b] p-6 sm:col-span-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#65737b]">DAO contract · Sepolia</div>
            <div className="mt-2 flex items-center gap-2 font-mono text-[14px] text-white">
              <span className="truncate">{DAO}</span>
              <button type="button" onClick={() => { navigator.clipboard?.writeText(DAO); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="shrink-0 text-[#65737b] hover:text-white" aria-label="Copy address">{copied ? <Check className="h-4 w-4 text-[#7ee2b8]" /> : <Copy className="h-4 w-4" />}</button>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <a href={aragon} target="_blank" rel="noopener" className="vh-ghost !py-2 text-[13px]">Open in Aragon <ExternalLink className="h-3.5 w-3.5" /></a>
              <a href={etherscan} target="_blank" rel="noopener" className="vh-ghost !py-2 text-[13px]">Etherscan <ExternalLink className="h-3.5 w-3.5" /></a>
            </div>
          </div>
          <div className="bg-[#05070b] p-6"><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#65737b]">Treasury</div><div className="mt-2 text-[28px] font-semibold tracking-[-0.03em] text-white">{stats ? stats.treasury_eth.toFixed(3) : "—"} <span className="text-[14px] font-normal text-[#8b989e]">test ETH</span></div><div className="mt-1 text-[12px] text-[#65737b]">Worth nothing by design</div></div>
          <div className="bg-[#05070b] p-6"><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#65737b]">To pass</div><div className="mt-2 text-[28px] font-semibold tracking-[-0.03em] text-white">2 of 3</div><div className="mt-1 text-[12px] text-[#65737b]">founders, while we test</div></div>
        </div>
      </section>

      <section className="mx-auto max-w-[1200px] px-5 pb-20 sm:px-8">
        <h2 className="text-[clamp(1.8rem,3.4vw,2.8rem)] font-semibold tracking-[-0.045em] text-white">Proposals</h2>
        <p className="mt-2 text-[14px] text-[#8b989e]">Read from the contract and mirrored to our database. Click one for the votes.</p>
        <div className="mt-6 divide-y divide-white/[0.07] overflow-hidden rounded-[16px] border border-white/10">
          {props === null && <div className="p-6 text-[14px] text-[#65737b]">Reading the contract…</div>}
          {props && props.length === 0 && <div className="p-6 text-[14px] text-[#65737b]">No proposals could be read right now. They are always on Aragon.</div>}
          {props?.map((p) => { const s = statusOf(p); const yes = p.totalVotingPower ? (p.yesVotes / p.totalVotingPower) * 100 : 0; const isOpen = open === p.id; return (
            <div key={p.id} className="bg-[#070a0e]">
              <button type="button" onClick={() => setOpen(isOpen ? null : p.id)} className="grid w-full grid-cols-[72px_1fr_auto] items-center gap-4 px-5 py-4 text-left transition hover:bg-white/[0.02] max-sm:grid-cols-[1fr]">
                <span className="font-mono text-[12px] text-[#8b989e]">{p.id}</span>
                <div className="min-w-0">
                  <div className="text-[15px] text-white">{p.title}</div>
                  <div className="mt-2 flex items-center gap-3"><div className="h-1 w-40 bg-white/10"><div className="h-full bg-[#7ee2b8]" style={{ width: `${yes}%` }} /></div><span className="font-mono text-[10.5px] text-[#65737b]">{yes.toFixed(0)}% yes · ended {day(p.endDate)}</span></div>
                </div>
                <span className="flex items-center gap-1.5 whitespace-nowrap font-mono text-[11px]" style={{ color: s.c }}><s.I className="h-3.5 w-3.5" />{s.label}</span>
              </button>
              {isOpen && (
                <div className="vh-pop border-t border-white/[0.06] px-5 py-5 sm:pl-[108px]">
                  <p className="max-w-[760px] text-[13.5px] leading-6 text-[#a9b6b2]">{p.description}</p>
                  <div className="mt-4 space-y-1.5">{p.voters.map((v) => <div key={v.voter} className="flex items-center gap-3 font-mono text-[11.5px]"><span className={v.vote === "YES" ? "text-[#7ee2b8]" : v.vote === "NO" ? "text-[#ff8a8a]" : "text-[#65737b]"}>{v.vote === "PENDING" ? "not voted" : v.vote.toLowerCase()}</span><span className="text-[#c9d3d1]">{v.name}</span><span className="text-[#4c585e]">{short(v.voter)}</span></div>)}</div>
                  <a href={p.aragonUrl || aragon} target="_blank" rel="noopener" className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] text-[#b8f6dd] hover:underline">See it on Aragon <ExternalLink className="h-3 w-3" /></a>
                </div>
              )}
            </div>
          ); })}
        </div>
      </section>

      <section className="mx-auto max-w-[1200px] px-5 pb-20 sm:px-8">
        <h2 className="text-[clamp(1.8rem,3.4vw,2.8rem)] font-semibold tracking-[-0.045em] text-white">Where it stands</h2>
        <div className="mt-6 grid gap-3 lg:grid-cols-3">
          {PLAN.map((x) => (
            <div key={x.k} className={`rounded-[16px] border p-6 ${x.now ? "border-[#b8f6dd]/35 bg-[#b8f6dd]/[0.03]" : "border-white/10 bg-[#070a0e]"}`}>
              <div className="flex items-center gap-2 text-[15px] text-white">{x.now && <span className="h-1.5 w-1.5 rounded-full bg-[#b8f6dd]" />}{x.k}</div>
              <p className="mt-2 text-[13.5px] leading-6 text-[#8b989e]">{x.d}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-[1200px] px-5 pb-24 sm:px-8">
        <div className="grid gap-8 rounded-[16px] border border-white/10 bg-[#070a0e] p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <div>
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-[#65737b]"><Scale className="h-3.5 w-3.5" />Draft token design</div>
            <h3 className="mt-3 text-[24px] font-semibold tracking-[-0.03em] text-white">A plan, not a token.</h3>
            <p className="mt-2 text-[13.5px] leading-6 text-[#8b989e]">How a future supply of 1,000,000 would be split, as written in the whitepaper. It has not been created and may change completely.</p>
          </div>
          <div>
            <div className="flex h-3 overflow-hidden rounded-full">{SUPPLY.map(([n, v, c]) => <div key={n} style={{ width: `${v}%`, background: c, opacity: 0.8 }} />)}</div>
            <div className="mt-4 space-y-2">{SUPPLY.map(([n, v, c]) => <div key={n} className="flex items-center gap-3 text-[13px]"><span className="h-2 w-2 rounded-full" style={{ background: c }} /><span className="text-[#c9d3d1]">{n}</span><span className="ml-auto font-mono text-[12px] text-[#8b989e]">{v}%</span></div>)}</div>
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[13px]">
          <a href="/whitepaper" className="inline-flex items-center gap-1.5 text-[#b8f6dd] hover:underline"><FileText className="h-3.5 w-3.5" />Whitepaper</a>
          <a href="/legal/charter" className="text-[#8b989e] hover:text-white">Founders' charter</a>
          <a href="/notice" className="text-[#8b989e] hover:text-white">Test run notice</a>
        </div>
      </section>
    </div>
  );
};
