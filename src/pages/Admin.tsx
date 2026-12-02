import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Database,
  Download,
  EyeOff,
  LayoutGrid,
  Lock,
  Megaphone,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
  Wrench,
} from "lucide-react";
import { Alert, Badge, Button, Select, Switch, TextArea, TextInput, inputClass } from "@/components/ui";
import { CATEGORIES, type Tool } from "@/lib/toolRegistry";
import { toolPath } from "@/lib/slugs";
import {
  allToolsSnapshot,
  clearAllPlatformData,
  exportAllData,
  getAnnouncement,
  getOverride,
  isPasscodeSet,
  readUsageStats,
  resetAllOverrides,
  saveAnnouncement,
  setPasscode,
  setToolOverride,
  useAdminState,
  verifyPasscode,
  importAllData,
  type Announcement,
  type UsageStats,
} from "@/lib/adminStore";

type Tab = "overview" | "tools" | "announcement" | "data";

const TABS: { id: Tab; label: string; icon: typeof LayoutGrid }[] = [
  { id: "overview", label: "Overview", icon: LayoutGrid },
  { id: "tools", label: "Tools", icon: Wrench },
  { id: "announcement", label: "Announcement", icon: Megaphone },
  { id: "data", label: "Data", icon: Database },
];

function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-paper p-4">
      <p className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-muted">{label}</p>
      <p className="mt-1.5 text-[26px] font-semibold tracking-[-0.03em] text-forest">{value}</p>
      {hint && <p className="mt-1 text-[11.5px] text-muted">{hint}</p>}
    </div>
  );
}

function PasscodeGate({ onUnlock }: { onUnlock: () => void }) {
  const configured = isPasscodeSet();
  const [code, setCode] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!configured) {
        if (code.length < 6) {
          setError("Choose at least 6 characters.");
          return;
        }
        if (code !== confirm) {
          setError("The two entries do not match.");
          return;
        }
        await setPasscode(code);
        onUnlock();
      } else {
        if (await verifyPasscode(code)) onUnlock();
        else setError("Incorrect passcode.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-sm py-16">
      <div className="rounded-2xl border border-line bg-paper p-6 shadow-sm">
        <div className="mb-4 flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-forest/10 text-forest">
            <Lock className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-[17px] font-semibold tracking-[-0.02em]">Platform admin</h1>
            <p className="text-[12px] text-muted">{configured ? "Enter your passcode to continue." : "First run — set a passcode (min 6 characters)."}</p>
          </div>
        </div>
        <div className="space-y-3">
          <TextInput
            type="password"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder={configured ? "Passcode" : "New passcode"}
            aria-label={configured ? "Passcode" : "New passcode"}
            autoComplete="off"
          />
          {!configured && (
            <TextInput
              type="password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              placeholder="Repeat passcode"
              aria-label="Repeat passcode"
              autoComplete="off"
            />
          )}
          {error && <Alert tone="error">{error}</Alert>}
          <Button className="w-full" onClick={submit} loading={busy} disabled={!code}>
            {configured ? "Unlock" : "Set passcode and continue"}
          </Button>
          <p className="text-[11px] leading-relaxed text-muted">
            This gate protects against accidental changes on a shared device. Paperly has no server, so all settings
            live only in this browser — clear below or export a backup any time.
          </p>
        </div>
      </div>
    </div>
  );
}

function OverviewTab() {
  const { toolOverrides } = useAdminState();
  const [stats, setStats] = useState<UsageStats>(() => readUsageStats());
  useEffect(() => {
    const sync = () => setStats(readUsageStats());
    window.addEventListener("paperly:admin", sync);
    window.addEventListener("paperly:storage", sync);
    return () => {
      window.removeEventListener("paperly:admin", sync);
      window.removeEventListener("paperly:storage", sync);
    };
  }, []);

  const snapshot = allToolsSnapshot();
  const hiddenCount = Object.values(toolOverrides).filter((override) => override.hidden).length;
  const byCategory = Object.entries(CATEGORIES).map(([id, meta]) => ({
    id,
    name: meta.name,
    count: snapshot.filter((tool) => tool.category === id).length,
  }));
  const lastRun = stats.lastRunAt ? new Date(stats.lastRunAt).toLocaleString() : "no runs recorded yet";

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Tools in registry" value={snapshot.length} hint="across 5 categories" />
        <StatCard label="Hidden tools" value={hiddenCount} hint={hiddenCount ? "visitors cannot reach them" : "everything is public"} />
        <StatCard label="Local runs recorded" value={stats.totalRuns} hint="this browser, newest 40 kept" />
        <StatCard label="Runs · last 7 days" value={stats.last7Days} hint={`latest: ${lastRun}`} />
      </div>

      <div className="rounded-2xl border border-line bg-paper p-5">
        <h2 className="mb-3 text-[14px] font-semibold">Registry by category</h2>
        <div className="flex flex-wrap gap-2">
          {byCategory.map((category) => (
            <span key={category.id} className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium ${CATEGORIES[category.id as keyof typeof CATEGORIES].chip}`}>
              {category.name}
              <span className="rounded-full bg-paper/70 px-1.5 text-[11px]">{category.count}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-line bg-paper p-5">
        <h2 className="mb-1 text-[14px] font-semibold">Most used tools (this browser)</h2>
        <p className="mb-3 text-[11.5px] text-muted">Counts come from the local activity log — filenames are never stored.</p>
        {stats.topTools.length ? (
          <ul className="space-y-2">
            {stats.topTools.map((entry, index) => (
              <li key={entry.toolId} className="flex items-center gap-3">
                <span className="w-5 text-[12px] font-semibold text-muted">{index + 1}.</span>
                <a href={toolPath(entry.toolId)} className="flex-1 text-[13px] font-medium hover:underline">
                  {entry.name}
                </a>
                <Badge tone="neutral">{entry.runs} runs</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12.5px] text-muted">No activity yet — run a tool and come back.</p>
        )}
      </div>
    </div>
  );
}

function ToolsTab() {
  const [query, setQuery] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const sync = () => setRefreshKey((key) => key + 1);
    window.addEventListener("paperly:admin", sync);
    return () => window.removeEventListener("paperly:admin", sync);
  }, []);

  const rows = useMemo(() => {
    void refreshKey;
    const snapshot = allToolsSnapshot();
    const needle = query.trim().toLowerCase();
    return snapshot
      .map((tool) => ({ tool, override: getOverride(tool.id) }))
      .filter(({ tool }) => !needle || tool.name.toLowerCase().includes(needle) || tool.id.includes(needle));
  }, [query, refreshKey]);

  const update = (tool: Tool, patch: { hidden?: boolean; popular?: boolean; isNew?: boolean }) => {
    const current = getOverride(tool.id) ?? {};
    const pristine = allToolsSnapshot().find((entry) => entry.id === tool.id)!;
    const next = { ...current, ...patch };
    // unset a flag when it returns to the registry default
    if (next.popular === (pristine.popular ?? false)) delete next.popular;
    if (next.isNew === (pristine.new ?? false)) delete next.isNew;
    if (next.hidden === false) delete next.hidden;
    setToolOverride(tool.id, next as { hidden?: boolean; popular?: boolean; isNew?: boolean });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search tools…" aria-label="Search tools" className="pl-9" />
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            resetAllOverrides();
            setRefreshKey((key) => key + 1);
          }}
        >
          <RotateCcw className="h-4 w-4" /> Reset all overrides
        </Button>
      </div>

      <p className="text-[12px] text-muted">
        Hiding a tool removes it from the home grid, the tools page, search and the footer, and direct URLs answer
        “not found”. Popular / New flags override the registry defaults shown on cards.
      </p>

      <div className="overflow-hidden rounded-2xl border border-line bg-paper">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-line bg-bone/60 text-[10.5px] font-bold uppercase tracking-[0.12em] text-muted">
              <th className="px-4 py-2.5">Tool</th>
              <th className="px-3 py-2.5">Category</th>
              <th className="px-3 py-2.5">Visible</th>
              <th className="px-3 py-2.5">Popular</th>
              <th className="px-3 py-2.5">New badge</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ tool, override }) => {
              const hidden = override?.hidden ?? false;
              return (
                <tr key={tool.id} className={`border-b border-line/60 last:border-0 ${hidden ? "opacity-55" : ""}`}>
                  <td className="px-4 py-2.5">
                    <a href={toolPath(tool.id)} className="text-[13px] font-medium hover:underline" {...(hidden ? { tabIndex: -1 } : {})}>
                      {tool.name}
                    </a>
                    <span className="ml-2 text-[11px] text-muted">/{tool.id}</span>
                    {hidden && <EyeOff className="ml-2 inline h-3.5 w-3.5 text-clay" aria-label="hidden" />}
                  </td>
                  <td className="px-3 py-2.5 text-[12px] text-muted">{CATEGORIES[tool.category].name}</td>
                  <td className="px-3 py-2.5">
                    <Switch checked={!hidden} onChange={(value) => update(tool, { hidden: !value })} label={`Show ${tool.name}`} />
                  </td>
                  <td className="px-3 py-2.5">
                    <Switch checked={override?.popular ?? tool.popular ?? false} onChange={(value) => update(tool, { popular: value })} label={`Mark ${tool.name} popular`} />
                  </td>
                  <td className="px-3 py-2.5">
                    <Switch checked={override?.isNew ?? tool.new ?? false} onChange={(value) => update(tool, { isNew: value })} label={`Mark ${tool.name} new`} />
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-[12.5px] text-muted">
                  No tools match “{query}”.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11.5px] text-muted">
        Note: “New” and “Popular” switches store an override only when the value differs from the shipped registry.
      </p>
    </div>
  );
}

function AnnouncementTab() {
  // hydrate once from the store so typing is not clobbered by external updates
  const [draft, setDraft] = useState<Announcement | null>(() => {
    const current = getAnnouncement();
    return current ? { ...current } : null;
  });
  const [saved, setSaved] = useState(false);

  const patch = (changes: Partial<Announcement>) => {
    setDraft((previous) => ({
      id: previous?.id ?? `${Date.now().toString(36)}`,
      message: previous?.message ?? "",
      tone: previous?.tone ?? "info",
      active: previous?.active ?? false,
      createdAt: previous?.createdAt ?? Date.now(),
      ...changes,
    }));
    setSaved(false);
  };

  const publish = () => {
    if (!draft) return;
    const final: Announcement = { ...draft, message: draft.message.trim() };
    if (!final.message) return;
    saveAnnouncement(final);
    setSaved(true);
  };

  return (
    <div className="max-w-xl space-y-4">
      <p className="text-[12.5px] text-muted">
        One site-wide banner, shown under the header on every page until visitors dismiss it. Empty text means no
        banner.
      </p>
      <TextArea
        value={draft?.message ?? ""}
        onChange={(event) => patch({ message: event.target.value })}
        placeholder="e.g. New: batch OCR now runs fully on-site with the English engine."
        aria-label="Announcement message"
        rows={3}
        maxLength={220}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="announce-tone" className="mb-1.5 block text-[12px] font-medium">
            Tone
          </label>
          <Select
            id="announce-tone"
            value={draft?.tone ?? "info"}
            onChange={(event) => patch({ tone: event.target.value as Announcement["tone"] })}
          >
            <option value="info">Info</option>
            <option value="success">Success</option>
            <option value="warning">Warning</option>
          </Select>
        </div>
        <Switch
          checked={draft?.active ?? false}
          onChange={(value) => patch({ active: value })}
          label="Active"
          description="Show the banner on every page"
        />
      </div>
      <div className="flex items-center gap-3">
        <Button onClick={publish} disabled={!draft?.message.trim()}>
          <Megaphone className="h-4 w-4" /> Save announcement
        </Button>
        {draft?.message.trim() && (
          <Button
            variant="ghost"
            size="md"
            onClick={() => {
              saveAnnouncement(null);
              setDraft(null);
              setSaved(false);
            }}
          >
            Remove banner
          </Button>
        )}
        {saved && <span className="text-[12px] font-medium text-forest">Saved — visible immediately.</span>}
      </div>
    </div>
  );
}

function DataTab() {
  const [importError, setImportError] = useState<string | null>(null);
  const [imported, setImported] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const download = () => {
    const blob = new Blob([exportAllData()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `paperly-backup-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const onFile = async (file: File | undefined) => {
    setImportError(null);
    setImported(null);
    if (!file) return;
    try {
      const text = await file.text();
      setImported(importAllData(text));
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Import failed");
    }
  };

  return (
    <div className="max-w-xl space-y-4">
      <p className="text-[12.5px] text-muted">
        Everything Paperly stores in this browser — preferences, activity, favourites and admin settings — starts with
        <code className="mx-1 rounded bg-bone px-1 py-0.5 text-[11px]">paperly.</code>. Export a backup, restore one,
        or wipe it all.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={download}>
          <Download className="h-4 w-4" /> Export backup
        </Button>
        <label className={`${inputClass} inline-flex h-11 cursor-pointer items-center gap-2 px-4 text-[13px] font-medium`}>
          <Upload className="h-4 w-4" /> Import backup
          <input
            type="file"
            accept="application/json,.json"
            className="sr-only"
            onChange={(event) => onFile(event.target.files?.[0])}
          />
        </label>
      </div>
      {imported !== null && <Alert tone="success">{imported} records restored. Reload to see overrides applied.</Alert>}
      {importError && <Alert tone="error">{importError}</Alert>}

      <div className="rounded-2xl border border-clay/25 bg-clay/[0.05] p-4">
        <h3 className="text-[13px] font-semibold text-[#b14425]">Danger zone</h3>
        <p className="mt-1 text-[12px] text-muted">
          Removes every <code className="rounded bg-paper px-1">paperly.*</code> record in this browser, including the
          admin passcode, overrides and the announcement.
        </p>
        <div className="mt-3">
          {confirmClear ? (
            <div className="flex items-center gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  clearAllPlatformData();
                  setConfirmClear(false);
                  setImported(null);
                }}
              >
                Yes, wipe everything
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button variant="danger" size="sm" onClick={() => setConfirmClear(true)}>
              <RotateCcw className="h-4 w-4" /> Reset platform data
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AdminPage() {
  const { passcodeHash } = useAdminState();
  const [unlocked, setUnlocked] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");

  if (!unlocked) return <PasscodeGate onUnlock={() => setUnlocked(true)} />;

  return (
    <div className="container-page py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-forest">Paperly platform</p>
          <h1 className="mt-1 text-[28px] font-semibold tracking-[-0.03em]">Admin panel</h1>
          <p className="mt-1.5 max-w-[60ch] text-[13px] leading-relaxed text-muted">
            Manage this deployment from the browser: hide or flag tools, publish an announcement, and back up or reset
            the platform's local data. Changes apply instantly and live only in this browser.
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-full border border-forest/15 bg-forest/[0.045] px-3 py-1.5 text-[11.5px] font-medium text-forest">
          <Activity className="h-3.5 w-3.5" /> {passcodeHash ? "passcode protected" : "no passcode set"}
        </div>
      </div>

      <div className="mb-6 flex flex-wrap gap-1.5" role="tablist" aria-label="Admin sections">
        {TABS.map((entry) => {
          const Icon = entry.icon;
          const active = tab === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(entry.id)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] font-medium transition-colors ${
                active ? "bg-ink text-paper" : "border border-line bg-paper text-ink hover:bg-bone"
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {entry.label}
            </button>
          );
        })}
      </div>

      {tab === "overview" && <OverviewTab />}
      {tab === "tools" && <ToolsTab />}
      {tab === "announcement" && <AnnouncementTab />}
      {tab === "data" && <DataTab />}

      <p className="mt-10 flex items-center gap-1.5 text-[11.5px] text-muted">
        <Sparkles className="h-3.5 w-3.5" /> Tip: overrides take effect on the public pages right away — listing pages
        re-render live; cached tabs update on next load.
      </p>
    </div>
  );
}
