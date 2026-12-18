import { useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  BellRing,
  CheckCircle2,
  Database,
  Loader2,
  MessageSquareText,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/context/AuthContext";
import {
  claimLegacyGpayTransactions,
  discardLegacyGpayTransactions,
  openGpayNotificationAccessSettings,
} from "@/features/gpay/api";
import type { GpayAccessStatus } from "@/features/gpay/types";
import {
  enqueueObservations,
  flushIncomeQueue,
  mapSmsToObservation,
  setSourceOptIn,
  type SyncQueueSnapshot,
} from "@/features/income-graph/sync";
import type { ScanSmsResponse } from "@/screens/SmsReaderScreen";
import { formatShortDate } from "@/lib/money";

interface ConnectedDataSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: SyncQueueSnapshot;
  gpayStatus: GpayAccessStatus;
  legacyGpayCount: number;
  onRefreshSync: () => Promise<void>;
  onOpenSmsReader: () => void;
}

export function ConnectedDataSheet({
  open,
  onOpenChange,
  snapshot,
  gpayStatus,
  legacyGpayCount,
  onRefreshSync,
  onOpenSmsReader,
}: ConnectedDataSheetProps) {
  const { user } = useAuth();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const username = user?.username ?? "";

  async function handleSyncNow() {
    if (!username) return;
    setBusyAction("sync");
    setStatusMessage(null);
    try {
      const result = await flushIncomeQueue(username, {
        includeSimulator: true,
        forceSimulatorSync: true,
      });
      await onRefreshSync();
      setStatusMessage(
        result.lastError || result.pendingCount || result.failedCount
          ? `Sync incomplete. ${result.pendingCount} pending, ${result.failedCount} failed. Tap Sync again to retry.`
          : "Sync completed.",
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Sync failed.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleScanAndSyncSms() {
    if (!username) return;
    if (!isTauri()) {
      onOpenSmsReader();
      return;
    }
    setBusyAction("sms");
    setStatusMessage(null);
    try {
      const perm = await invoke<{ status: string }>("check_sms_permission");
      if (perm.status !== "granted") {
        const req = await invoke<{ status: string }>("request_sms_permission");
        if (req.status !== "granted") {
          setStatusMessage("SMS permission not granted. Opening full SMS controls...");
          onOpenSmsReader();
          return;
        }
      }
      const endDate = Date.now();
      const startDate = endDate - 90 * 24 * 60 * 60 * 1000;
      const scanned = await invoke<ScanSmsResponse>("scan_financial_sms", {
        startDate,
        endDate,
      });
      const obs = scanned.transactions.map(mapSmsToObservation);
      enqueueObservations(username, obs);
      const result = await flushIncomeQueue(username, { includeSimulator: true });
      await onRefreshSync();
      setStatusMessage(
        result.sms.pendingCount || result.sms.failedCount
          ? `Scanned ${obs.length} payment records. ${result.sms.pendingCount} pending, ${result.sms.failedCount} failed.`
          : `Scanned ${obs.length} payment records. SMS sync is up to date.`
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "SMS scan unavailable.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleGpayOptIn(checked: boolean) {
    if (!username) return;
    setSourceOptIn(username, "gpay", checked);
    if (checked && gpayStatus === "disabled") {
      await openGpayNotificationAccessSettings().catch(() => {});
    }
    await onRefreshSync();
  }

  async function handleClaimLegacy() {
    if (!username) return;
    setBusyAction("legacy");
    try {
      const res = await claimLegacyGpayTransactions(username);
      await onRefreshSync();
      setStatusMessage(`Assigned ${res.claimedCount} legacy record(s) to ${username}.`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDiscardLegacy() {
    setBusyAction("legacy");
    try {
      const count = await discardLegacyGpayTransactions();
      await onRefreshSync();
      setStatusMessage(`Discarded ${count} unassigned device capture(s).`);
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[88dvh] max-w-[430px] overflow-y-auto rounded-t-3xl bg-background px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="px-0 text-left">
          <SheetTitle>Connected data</SheetTitle>
        </SheetHeader>

        <p className="text-xs leading-relaxed text-muted-foreground">
          Choose which normalized records Kama imports for{" "}
          <span className="font-semibold text-foreground">{username || "your account"}</span>.
          Raw SMS text, notification bodies, and audio never leave your device.
        </p>

        {statusMessage && (
          <div className="mt-3 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground">
            {statusMessage}
          </div>
        )}

        <div className="mt-4 space-y-3">
          {/* Kama Simulator Ledger */}
          <div className="space-y-2 rounded-2xl border border-border bg-card p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="size-4 text-primary" />
                <span className="text-sm font-semibold">Kama Ledger (Simulator)</span>
              </div>
              <Badge variant="default" className="text-[10px]">
                Connected
              </Badge>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {snapshot.simulator.lastSyncedAt
                ? `Last synced ${formatShortDate(snapshot.simulator.lastSyncedAt)}`
                : "Ledger ready to sync with Income Graph"}
            </p>
          </div>

          {/* Bank SMS */}
          <div className="space-y-2.5 rounded-2xl border border-border bg-card p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquareText className="size-4 text-primary" />
                <span className="text-sm font-semibold">Bank SMS</span>
              </div>
              <Badge variant={snapshot.sms.enabled ? "default" : "secondary"} className="text-[10px]">
                {snapshot.sms.enabled ? "Synced" : "Not synced"}
              </Badge>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {snapshot.sms.lastSyncedAt
                ? `Last synced ${formatShortDate(snapshot.sms.lastSyncedAt)}${
                    snapshot.sms.availableFrom && snapshot.sms.availableTo
                      ? ` · ${formatShortDate(snapshot.sms.availableFrom)} – ${formatShortDate(snapshot.sms.availableTo)}`
                      : ""
                  }`
                : "Opt in to scan settled bank SMS alerts locally and import normalized amounts & refs."}
            </p>
            {(snapshot.sms.pendingCount > 0 || snapshot.sms.failedCount > 0) && (
              <p className="text-[11px] text-destructive">
                Pending: {snapshot.sms.pendingCount} · Failed: {snapshot.sms.failedCount}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => void handleScanAndSyncSms()}
                className="h-11 flex-1 rounded-xl bg-primary text-xs font-semibold text-primary-foreground"
              >
                {busyAction === "sms" ? "Scanning SMS..." : "Scan & sync SMS (90d)"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onOpenSmsReader();
                }}
                className="h-11 rounded-xl text-xs"
              >
                Details
              </Button>
            </div>
          </div>

          {/* GPay Notifications */}
          <div className="space-y-2.5 rounded-2xl border border-border bg-card p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BellRing className="size-4 text-primary" />
                <div>
                  <p className="text-sm font-semibold">Google Pay notifications</p>
                  <p className="text-[11px] text-muted-foreground">
                    Listener: {gpayStatus}
                    {snapshot.gpay.lastSyncedAt
                      ? ` · Synced ${formatShortDate(snapshot.gpay.lastSyncedAt)}`
                      : ""}
                  </p>
                </div>
              </div>
              <Switch
                checked={snapshot.gpayOptedIn}
                onCheckedChange={(c) => void handleToggleGpayOptIn(c)}
                aria-label="Sync Google Pay captures automatically"
              />
            </div>

            {legacyGpayCount > 0 && (
              <div className="space-y-2 rounded-xl border border-primary/30 bg-primary/10 p-2.5 text-xs">
                <p className="font-medium">
                  {legacyGpayCount} legacy device capture(s) awaiting account choice
                </p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleClaimLegacy()}
                    className="h-9 flex-1 rounded-lg bg-primary text-xs text-primary-foreground"
                  >
                    Import to account
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleDiscardLegacy()}
                    className="h-9 rounded-lg text-xs"
                  >
                    Discard
                  </Button>
                </div>
              </div>
            )}

            {(snapshot.gpay.pendingCount > 0 || snapshot.gpay.failedCount > 0) && (
              <p className="text-[11px] text-destructive">
                Pending: {snapshot.gpay.pendingCount} · Failed: {snapshot.gpay.failedCount}
              </p>
            )}
          </div>

          <Button
            type="button"
            variant="outline"
            disabled={busyAction !== null}
            onClick={() => void handleSyncNow()}
            className="h-11 w-full gap-2 rounded-xl text-xs font-semibold"
          >
            {busyAction === "sync" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : snapshot.failedCount > 0 ? (
              <RefreshCw className="size-4 text-destructive" />
            ) : (
              <CheckCircle2 className="size-4 text-primary" />
            )}
            {snapshot.pendingCount + snapshot.failedCount > 0
              ? `Retry / Sync ${snapshot.pendingCount + snapshot.failedCount} queued item(s)`
              : "Sync & refresh coverage"}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
