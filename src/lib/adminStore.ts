import { useEffect, useState } from "react";
import { TOOLS, TOOL_MAP, type Tool } from "@/lib/toolRegistry";
import { readActivity } from "@/lib/activity";

/* ------------------------------------------------------------------ *
 * Paperly platform admin store
 *
 * Paperly is a fully client-side application: there is no server to
 * configure, so the admin panel manages the *runtime platform state*
 * that lives in this browser's localStorage —
 *   · tool overrides (hide a tool, mark it popular/new)
 *   · a site-wide announcement banner
 *   · an admin passcode gate
 *   · export / import / reset of every paperly.* local record
 *
 * Design notes
 *  · Overrides are applied by mutating the shared TOOLS array and
 *    TOOL_MAP right after module init, so every surface (home grid,
 *    tools page, command palette, footer columns, direct URLs) picks
 *    them up with no per-page edits. The pristine registry is kept in
 *    SNAPSHOT so the admin panel can always list and restore tools.
 *  · Storage failures (private modes, quota) degrade quietly.
 *  · Only settings are stored — never file contents, never personal data.
 * ------------------------------------------------------------------ */

const ROOT = "paperly.admin.v1";
const EVENT = "paperly:admin";

export interface ToolOverride {
  hidden?: boolean;
  popular?: boolean;
  isNew?: boolean;
}

export interface Announcement {
  id: string;
  message: string;
  tone: "info" | "success" | "warning";
  active: boolean;
  createdAt: number;
}

interface AdminState {
  version: number;
  passcodeHash: string | null;
  toolOverrides: Record<string, ToolOverride>;
  announcement: Announcement | null;
}

const DEFAULT_STATE: AdminState = {
  version: 1,
  passcodeHash: null,
  toolOverrides: {},
  announcement: null,
};

function canStore(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

function readState(): AdminState {
  if (!canStore()) return { ...DEFAULT_STATE, toolOverrides: {} };
  try {
    const raw = window.localStorage.getItem(ROOT);
    if (!raw) return { ...DEFAULT_STATE, toolOverrides: {} };
    const parsed = JSON.parse(raw) as Partial<AdminState>;
    return {
      version: 1,
      passcodeHash: typeof parsed.passcodeHash === "string" ? parsed.passcodeHash : null,
      toolOverrides: parsed.toolOverrides && typeof parsed.toolOverrides === "object" ? parsed.toolOverrides : {},
      announcement: parsed.announcement && typeof parsed.announcement === "object" ? parsed.announcement : null,
    };
  } catch {
    return { ...DEFAULT_STATE, toolOverrides: {} };
  }
}

function writeState(state: AdminState) {
  try {
    window.localStorage.setItem(ROOT, JSON.stringify(state));
  } catch {
    /* storage unavailable — the panel still works, changes just do not persist */
  }
  window.dispatchEvent(new CustomEvent(EVENT));
}

function subscribe(listener: () => void) {
  window.addEventListener(EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

/* ----------------------------- passcode ----------------------------- */

async function hashPasscode(code: string): Promise<string> {
  const data = new TextEncoder().encode(`paperly-admin-salt:${code}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function isPasscodeSet(): boolean {
  return readState().passcodeHash !== null;
}

export async function setPasscode(code: string) {
  const state = readState();
  state.passcodeHash = await hashPasscode(code);
  writeState(state);
}

export async function verifyPasscode(code: string): Promise<boolean> {
  const hash = readState().passcodeHash;
  if (!hash) return true; // nothing configured yet — gate is open for first-run setup
  return (await hashPasscode(code)) === hash;
}

/* --------------------------- tool overrides --------------------------- */

/** Pristine copy of the registry, captured before overrides are applied. */
const SNAPSHOT: Tool[] = TOOLS.map((tool) => ({ ...tool }));

export function allToolsSnapshot(): Tool[] {
  return SNAPSHOT;
}

/** Apply every stored override to the live registry. Safe to call repeatedly. */
export function applyOverrides() {
  const { toolOverrides } = readState();
  for (const [id, override] of Object.entries(toolOverrides)) {
    const live = TOOL_MAP[id];
    const pristine = SNAPSHOT.find((tool) => tool.id === id);
    if (!pristine) continue;
    const effective: Tool = { ...pristine };
    if (override.popular !== undefined) effective.popular = override.popular;
    if (override.isNew !== undefined) effective.new = override.isNew;
    if (live) {
      Object.assign(live, effective);
      if (override.hidden) {
        delete TOOL_MAP[id];
        const index = TOOLS.findIndex((tool) => tool.id === id);
        if (index >= 0) TOOLS.splice(index, 1);
      }
    }
  }
}

export function getOverride(id: string): ToolOverride | undefined {
  return readState().toolOverrides[id];
}

export function setToolOverride(id: string, override: ToolOverride) {
  const state = readState();
  const empty = Object.values(override).every((value) => value === undefined);
  if (empty) delete state.toolOverrides[id];
  else state.toolOverrides[id] = override;
  writeState(state);
  applyOverrides();
}

export function resetAllOverrides() {
  const state = readState();
  state.toolOverrides = {};
  writeState(state);
  // restore pristine registry contents
  TOOLS.length = 0;
  TOOLS.push(...SNAPSHOT.map((tool) => ({ ...tool })));
  for (const tool of TOOLS) TOOL_MAP[tool.id] = tool;
}

/* ---------------------------- announcement ---------------------------- */

export function getAnnouncement(): Announcement | null {
  return readState().announcement;
}

export function saveAnnouncement(announcement: Announcement | null) {
  const state = readState();
  state.announcement = announcement;
  writeState(state);
}

/* -------------------------------- hooks -------------------------------- */

export function useAdminState(): AdminState {
  const [state, setState] = useState<AdminState>(() => readState());
  useEffect(() => subscribe(() => setState(readState())), []);
  return state;
}

/* ----------------------------- usage stats ----------------------------- */

export interface UsageStats {
  totalRuns: number;
  last7Days: number;
  topTools: { toolId: string; name: string; runs: number }[];
  lastRunAt: number | null;
}

export function readUsageStats(): UsageStats {
  const entries = readActivity();
  const now = Date.now();
  const week = now - 7 * 24 * 60 * 60 * 1000;
  const counts = new Map<string, { name: string; runs: number; latest: number }>();
  for (const entry of entries) {
    const record = counts.get(entry.toolId) ?? { name: entry.toolName, runs: 0, latest: 0 };
    record.runs += 1;
    record.latest = Math.max(record.latest, entry.at);
    counts.set(entry.toolId, record);
  }
  const topTools = [...counts.entries()]
    .sort((a, b) => b[1].runs - a[1].runs)
    .slice(0, 5)
    .map(([toolId, record]) => ({ toolId, name: record.name, runs: record.runs }));
  return {
    totalRuns: entries.length,
    last7Days: entries.filter((entry) => entry.at >= week).length,
    topTools,
    lastRunAt: entries.length ? Math.max(...entries.map((entry) => entry.at)) : null,
  };
}

/* --------------------------- data management --------------------------- */

const PAPERLY_PREFIX = "paperly.";

export function exportAllData(): string {
  const bundle: Record<string, string> = {};
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key && key.startsWith(PAPERLY_PREFIX)) bundle[key] = window.localStorage.getItem(key) ?? "";
    }
  } catch {
    /* ignore */
  }
  return JSON.stringify({ app: "paperly", exportedAt: new Date().toISOString(), data: bundle }, null, 2);
}

export function importAllData(json: string): number {
  const parsed = JSON.parse(json) as { data?: Record<string, string> };
  if (!parsed || typeof parsed.data !== "object") throw new Error("Not a Paperly data export");
  let restored = 0;
  for (const [key, value] of Object.entries(parsed.data)) {
    if (key.startsWith(PAPERLY_PREFIX) && typeof value === "string") {
      window.localStorage.setItem(key, value);
      restored += 1;
    }
  }
  applyOverrides();
  window.dispatchEvent(new CustomEvent(EVENT));
  return restored;
}

export function clearAllPlatformData() {
  try {
    const doomed: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key && key.startsWith(PAPERLY_PREFIX)) doomed.push(key);
    }
    doomed.forEach((key) => window.localStorage.removeItem(key));
  } catch {
    /* ignore */
  }
  TOOLS.length = 0;
  TOOLS.push(...SNAPSHOT.map((tool) => ({ ...tool })));
  for (const tool of TOOLS) TOOL_MAP[tool.id] = tool;
  window.dispatchEvent(new CustomEvent(EVENT));
}

/* ------------------------------- init -------------------------------- */

// Runs once when App imports this module: hidden tools disappear from every
// listing surface, and popular/new badges reflect admin overrides.
applyOverrides();
