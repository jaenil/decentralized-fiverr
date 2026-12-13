const KEY = "df_pending_task";
const CHANGED = "df:pending-task-changed";
const unsaved = new Map<string, PendingTask>();

export interface PendingTask {
  address: string;
  signature: string;
  title?: string;
  imageUrls: string[];
  maxSubmissions: number;
  totalBudgetSol: number;
}

function isImageUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function isPendingTask(value: unknown): value is PendingTask {
  if (!value || typeof value !== "object") return false;
  const task = value as Partial<PendingTask>;
  return (
    typeof task.address === "string" &&
    task.address.trim().length > 0 &&
    typeof task.signature === "string" &&
    task.signature.trim().length > 0 &&
    (task.title === undefined || typeof task.title === "string") &&
    Array.isArray(task.imageUrls) &&
    task.imageUrls.length >= 2 &&
    task.imageUrls.length <= 10 &&
    task.imageUrls.every(isImageUrl) &&
    typeof task.maxSubmissions === "number" &&
    Number.isInteger(task.maxSubmissions) &&
    task.maxSubmissions >= 1 &&
    task.maxSubmissions <= 1000 &&
    typeof task.totalBudgetSol === "number" &&
    task.totalBudgetSol >= 0.001 &&
    task.totalBudgetSol <= 100
  );
}

function readDrafts(): PendingTask[] {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return [];
  try {
    const value = JSON.parse(raw);
    return (Array.isArray(value) ? value : [value]).filter(isPendingTask);
  } catch {
    return [];
  }
}

function writeDrafts(drafts: PendingTask[]): void {
  if (drafts.length === 0) {
    localStorage.removeItem(KEY);
  } else {
    localStorage.setItem(
      KEY,
      JSON.stringify(drafts.length === 1 ? drafts[0] : drafts),
    );
  }
}

export function checkPendingTaskStorage(
  draft: Omit<PendingTask, "signature">,
): void {
  const sample = { ...draft, signature: "1".repeat(88) };
  if (!isPendingTask(sample)) throw new Error("The payment draft is invalid.");
  const probeKey = `${KEY}_probe`;
  try {
    // Test the size of the receipt before asking the wallet to send it.
    localStorage.setItem(probeKey, JSON.stringify(sample));
    localStorage.removeItem(probeKey);
  } catch {
    throw new Error(
      "This browser cannot save a payment draft. Free up storage and try again.",
    );
  }
}

export function savePendingTask(task: PendingTask): void {
  try {
    writeDrafts([
      task,
      ...readDrafts().filter((draft) => draft.address !== task.address),
    ]);
    unsaved.delete(task.address);
  } catch {
    // Keep the receipt available for recovery in this tab if storage fails after payment.
    unsaved.set(task.address, task);
    throw new Error(
      `The browser could not save your payment draft. Finish creating the task in this tab. Payment signature: ${task.signature}`,
    );
  } finally {
    window.dispatchEvent(new Event(CHANGED));
  }
}

export function loadPendingTask(address: string): PendingTask | null {
  if (typeof window === "undefined") return null;
  if (unsaved.has(address)) return unsaved.get(address) ?? null;
  try {
    return readDrafts().find((draft) => draft.address === address) ?? null;
  } catch {
    return null;
  }
}

export function clearPendingTask(task?: PendingTask): void {
  if (task) {
    const drafts = readDrafts();
    const remaining = drafts.filter(
      (draft) =>
        draft.address !== task.address || draft.signature !== task.signature,
    );
    if (remaining.length !== drafts.length) writeDrafts(remaining);
    if (unsaved.get(task.address)?.signature === task.signature) {
      unsaved.delete(task.address);
    }
  } else {
    localStorage.removeItem(KEY);
    unsaved.clear();
  }
  window.dispatchEvent(new Event(CHANGED));
}

export function subscribePendingTask(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === "df_address" || event.key === null)
      onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("df:session-changed", onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("df:session-changed", onChange);
  };
}
