import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Eye,
  EyeOff,
  HandCoins,
  LayoutGrid,
  Receipt,
  Landmark,
  ArrowDownToLine,
  ArrowUpFromLine,
  ScanLine,
  Wallet,
  RefreshCw,
  Send,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { MobileTopBar } from "@/components/mobile/MobileTopBar";
import { useAvatar } from "@/features/banking/avatar";
import { useBankData } from "@/features/banking/controls";
import type { MandateInfo, PaymentRequestInfo } from "@/types/banking";
import { useAuth } from "@/context/AuthContext";
import { GpayActivity } from "@/features/gpay/GpayActivity";
import { apiRequest, ApiError } from "@/lib/api";
import { formatPaise, formatShortDate } from "@/lib/money";
import type {
  Cashflow,
  Dashboard,
  Spending,
  UnreadCount,
} from "@/types/api";

interface HomeScreenProps {
  onOpenAccounts: () => void;
  onOpenTransfer: () => void;
  onOpenActivity: (initialTab?: "transactions" | "notifications") => void;
  onOpenProfile: () => void;
  onService: (page: "scan" | "requests" | "deposit" | "withdraw" | "bills" | "bank" | "services" | "insights" | "mandates") => void;
  onTransaction: (entry: number) => void;
}

/** Real neobank-grade Home Dashboard wired to Phase 2 /dashboard, /cashflow, /spending, and /notifications. */
export function HomeScreen({
  onOpenAccounts,
  onOpenTransfer,
  onOpenActivity,
  onOpenProfile,
  onService,
  onTransaction,
}: HomeScreenProps) {
  const { user } = useAuth();
  const avatar = useAvatar(user?.avatar_url, user?.updated_at);
  const pending = useBankData<PaymentRequestInfo[]>("/payment-requests?role=payer&status=pending");
  const mandates = useBankData<MandateInfo[]>("/mandates?status=active");
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [cashflow, setCashflow] = useState<Cashflow | null>(null);
  const [spending, setSpending] = useState<Spending | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [hideBalance, setHideBalance] = useState(() => localStorage.getItem("kama-hide-balance") === "yes");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [insightsOpen, setInsightsOpen] = useState(false);

  const loadDashboard = useCallback(async () => {
    setError(null);
    setIsLoading(true);
    try {
      const [dash, flow, spend, unread] = await Promise.all([
        apiRequest<Dashboard>("/dashboard"),
        apiRequest<Cashflow>("/dashboard/cashflow"),
        apiRequest<Spending>("/dashboard/spending"),
        apiRequest<UnreadCount>("/notifications/unread-count"),
      ]);
      setDashboard(dash);
      setCashflow(flow);
      setSpending(spend);
      setUnreadCount(unread.count);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to load dashboard data."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
    const refreshVisible = () => { if (document.visibilityState === "visible") void loadDashboard(); };
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("kama:banking-changed", loadDashboard);
    return () => {
      document.removeEventListener("visibilitychange", refreshVisible);
      window.removeEventListener("kama:banking-changed", loadDashboard);
    };
  }, [loadDashboard]);

  const displayName = user?.full_name || user?.username || "User";
  const primaryAccount =
    dashboard?.accounts.find((a) => a.status === "active") ??
    dashboard?.accounts[0];

  const quickActions = [
    { label: "Send", icon: Send, onClick: onOpenTransfer },
    { label: "Scan & Pay", icon: ScanLine, onClick: () => onService("scan") },
    { label: "Request", icon: HandCoins, onClick: () => onService("requests") },
    { label: "Deposit", icon: ArrowDownToLine, onClick: () => onService("deposit") },
    { label: "Withdraw", icon: ArrowUpFromLine, onClick: () => onService("withdraw") },
    { label: "Pay bills", icon: Receipt, onClick: () => onService("bills") },
    { label: "Bank transfer", icon: Landmark, onClick: () => onService("bank") },
    { label: "More services", icon: LayoutGrid, onClick: () => onService("services") },
  ];

  return (
    <div className="flex flex-1 flex-col bg-background text-foreground">
      <MobileTopBar
        displayName={displayName}
        avatarUrl={avatar}
        unreadCount={unreadCount}
        onAvatarClick={onOpenProfile}
        onNotificationClick={() => onOpenActivity("notifications")}
      />

      <main className="flex-1 space-y-5 px-4 pb-6">
        {error && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
            <span>{error}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={loadDashboard}
              className="h-8 px-2 text-xs text-destructive"
            >
              Retry
            </Button>
          </div>
        )}

        {/* Neobank Balance Card */}
        <Card className="kama-balance relative overflow-hidden border-0 bg-primary py-5 text-primary-foreground shadow-sm">
          <CardContent className="space-y-4 px-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-primary-foreground/15 px-2 py-0.5 text-[11px] font-semibold tracking-wide uppercase">
                  {primaryAccount?.nickname ?? "Kama INR"}
                </span>
                {primaryAccount && (
                  <span className="font-mono text-[11px] text-primary-foreground/80">
                    •••• {primaryAccount.account_number.slice(-4)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setHideBalance(v => { localStorage.setItem("kama-hide-balance", v ? "no" : "yes"); return !v; })}
                  aria-label={hideBalance ? "Show balance" : "Hide balance"}
                  className="size-8 rounded-full text-primary-foreground/90 hover:bg-primary-foreground/15"
                >
                  {hideBalance ? (
                    <Eye className="size-4" />
                  ) : (
                    <EyeOff className="size-4" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={loadDashboard}
                  aria-label="Refresh balance"
                  className="size-8 rounded-full text-primary-foreground/90 hover:bg-primary-foreground/15"
                >
                  <RefreshCw
                    className={`size-4 ${isLoading ? "animate-spin" : ""}`}
                  />
                </Button>
              </div>
            </div>

            <div>
              <p className="text-xs text-primary-foreground/75">
                Available Balance
              </p>
              <p className="mt-1 text-3xl font-bold tracking-tight tabular-nums">
                {!dashboard
                  ? "—"
                  : hideBalance
                    ? "₹ ••••••"
                    : formatPaise(dashboard?.total_balance ?? 0)}
              </p>
            </div>

            <div className="flex flex-wrap items-stretch gap-2.5 pt-1">
              <button
                type="button"
                onClick={onOpenAccounts}
                className="flex min-h-11 min-w-24 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary-foreground/18 px-2 text-center text-xs font-semibold text-primary-foreground"
              >
                <Wallet className="size-4" />
                Accounts
              </button>
              <button
                type="button"
                onClick={onOpenTransfer}
                className="flex min-h-11 min-w-24 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary-foreground px-2 text-center text-xs font-semibold text-secondary"
              >
                <Send className="size-3.5" />
                Send
              </button>
            </div>
          </CardContent>
        </Card>

        {/* Horizontal Quick Action Strip */}
        <section
          aria-label="Quick actions"
          className="grid grid-cols-4 gap-2 text-center md:grid-cols-8"
        >
          {quickActions.map(({ label, icon: Icon, onClick }) => (
            <button
              key={label}
              type="button"
              onClick={onClick}
              className="flex flex-col items-center gap-1.5 rounded-2xl py-1 transition-transform active:scale-[0.95]"
            >
              <div className="flex size-11 max-w-full items-center justify-center rounded-2xl border border-border bg-card text-primary shadow-2xs">
                <Icon className="size-5" strokeWidth={1.9} />
              </div>
              <span className="text-[11px] font-medium text-foreground">
                {label}
              </span>
            </button>
          ))}
        </section>

        {Boolean(pending.data?.length || mandates.data?.length) && <div className="bank-actions">
          {Boolean(pending.data?.length) && <Button variant="outline" onClick={() => onService("requests")}>{pending.data?.length} pending requests</Button>}
          {Boolean(mandates.data?.length) && <Button variant="outline" onClick={() => onService("mandates")}>{mandates.data?.length} active mandates</Button>}
        </div>}

        <div className="bank-actions">
          <Button variant="ghost" onClick={() => onService("insights")}>View cash-flow insights</Button>
          {spending && <Button variant="ghost" onClick={() => setInsightsOpen(true)}>Spending summary</Button>}
        </div>
        {/* Monthly Cashflow Strip */}
        {cashflow && (
          <Card className="border-border bg-card py-3.5">
            <CardContent className="grid grid-cols-3 divide-x divide-border px-2 text-center">
              <div className="px-2">
                <p className="text-[11px] text-muted-foreground">Money In</p>
                <p className="mt-0.5 text-sm font-bold text-primary tabular-nums">
                  {formatPaise(cashflow.incoming)}
                </p>
              </div>
              <div className="px-2">
                <p className="text-[11px] text-muted-foreground">Money Out</p>
                <p className="mt-0.5 text-sm font-bold text-foreground tabular-nums">
                  {formatPaise(cashflow.outgoing)}
                </p>
              </div>
              <div className="px-2">
                <p className="text-[11px] text-muted-foreground">Deposits</p>
                <p className="mt-0.5 text-sm font-bold text-foreground tabular-nums">
                  {formatPaise(cashflow.simulated_deposits)}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Recent Activity (Grouped native list) */}
        <section aria-label="Recent transactions" className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Recent Activity</h2>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenActivity("transactions")}
              className="h-8 px-2 text-xs font-semibold text-primary"
            >
              See all
            </Button>
          </div>

          {!isLoading &&
          (!dashboard || dashboard.recent_transactions.length === 0) ? (
            <Card className="border-border bg-card py-5">
              <CardContent className="text-center text-xs text-muted-foreground">
                No transactions yet. Tap <strong className="text-foreground">Add Money</strong> above to fund your INR account.
              </CardContent>
            </Card>
          ) : (
            <Card className="border-border bg-card py-1">
              <CardContent className="px-0">
                {dashboard?.recent_transactions.slice(0, 5).map((tx, idx, arr) => {
                  const isCredit = tx.type === "credit";
                  return (
                    <div key={tx.id}>
                      <div className="flex items-center justify-between gap-3 px-4 py-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${
                              isCredit
                                ? "bg-primary/15 text-primary"
                                : "bg-destructive/12 text-destructive"
                            }`}
                          >
                            {isCredit ? (
                              <ArrowDownLeft className="size-4" />
                            ) : (
                              <ArrowUpRight className="size-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <button className="min-h-11 text-left text-sm font-medium capitalize" onClick={() => onTransaction(tx.id)}>
                              {tx.description || tx.category}
                            </button>
                            <p className="text-[11px] text-muted-foreground">
                              {formatShortDate(tx.created_at)} · {tx.category}
                            </p>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <p
                            className={`text-sm font-semibold tabular-nums ${
                              isCredit ? "text-primary" : "text-foreground"
                            }`}
                          >
                            {isCredit ? "+" : "−"}{formatPaise(Math.abs(tx.amount))}
                          </p>
                          <Badge
                            variant="outline"
                            className="mt-0.5 text-[10px]"
                          >
                            {tx.type}
                          </Badge>
                        </div>
                      </div>
                      {idx < arr.length - 1 && <Separator />}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}
        </section>

        <GpayActivity />
      </main>

      {/* Monthly Spending Breakdown Bottom Sheet */}
      <Sheet open={insightsOpen} onOpenChange={setInsightsOpen}>
        <SheetContent
          side="bottom"
          className="mx-auto max-w-[430px] rounded-t-3xl bg-background px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
        >
          <SheetHeader className="text-left">
            <SheetTitle>Spending Breakdown</SheetTitle>
          </SheetHeader>
          <div className="mt-4 space-y-3">
            {spending ? (
              <>
                <div className="flex items-baseline justify-between rounded-xl border border-border bg-card p-4">
                  <span className="text-xs text-muted-foreground">
                    {spending.from_date} to {spending.to_date}
                  </span>
                  <span className="text-lg font-bold tabular-nums">
                    {formatPaise(spending.total)}
                  </span>
                </div>
                {Object.keys(spending.categories).length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    No outgoing spending recorded in this period.
                  </p>
                ) : (
                  Object.entries(spending.categories).map(([cat, amount]) => (
                    <div
                      key={cat}
                      className="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm"
                    >
                      <span className="font-medium capitalize">{cat}</span>
                      <span className="font-semibold tabular-nums">
                        {formatPaise(amount)}
                      </span>
                    </div>
                  ))
                )}
              </>
            ) : (
              <p className="py-4 text-center text-xs text-muted-foreground">
                Spending data unavailable.
              </p>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
