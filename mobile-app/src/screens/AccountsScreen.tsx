import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  CreditCard,
  FileText,
  Pencil,
  Plus,
  Wallet,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  apiDownloadText,
  apiRequest,
  ApiError,
} from "@/lib/api";
import { formatPaise, formatShortDate, parseRupeesToPaise } from "@/lib/money";
import { androidExport, exportOnAndroid, saveFile } from "@/features/banking/export";
import { PaymentReview, type Payment } from "@/features/banking/PaymentReview";
import { LoadState, Screen, useBankData, dateTime } from "@/features/banking/controls";
import type { AccountInfo, Page, StatementInfo, Transaction } from "@/types/api";

/** Phase 1 Account lifecycle + Deposit/Withdrawal + Phase 2 Statements. */
export function AccountsScreen({ initialAction, onBack, onDetails }: {
  initialAction?: "deposit" | "withdraw"; onBack: () => void; onDetails: (id: number) => void;
}) {
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const openedShortcut = useRef(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [openSheet, setOpenSheet] = useState(false);
  const [newNickname, setNewNickname] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [actionAccount, setActionAccount] = useState<AccountInfo | null>(null);
  const [actionType, setActionType] = useState<
    "deposit" | "withdraw" | "rename" | "statements" | null
  >(null);
  const [amountInput, setAmountInput] = useState("");
  const [payment, setPayment] = useState<Payment>();
  const [cashCursor, setCashCursor] = useState<number>();
  const cashHistory = useBankData<Page<Transaction>>(actionType === "deposit" || actionType === "withdraw"
    ? `/${actionType === "deposit" ? "deposits" : "withdrawals"}?limit=10${cashCursor ? `&cursor=${cashCursor}` : ""}` : null);
  const [fromDate, setFromDate] = useState(() => new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10));
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [downloading, setDownloading] = useState<number>();
  const [statementCursor, setStatementCursor] = useState<number | null>(null);
  const [renameInput, setRenameInput] = useState("");
  const [statements, setStatements] = useState<StatementInfo[]>([]);
  const [statementFormat, setStatementFormat] = useState<"csv" | "pdf">("csv");

  const loadAccounts = useCallback(async () => {
    setError(null);
    setIsLoading(true);
    try {
      const list = await apiRequest<AccountInfo[]>("/accounts");
      setAccounts(list);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load accounts."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { loadAccounts(); }, [loadAccounts]);
  useEffect(() => {
    const account = accounts.find(item => item.status === "active");
    if (initialAction && account && !openedShortcut.current) {
      openedShortcut.current = true;
      setActionAccount(account);
      setActionType(initialAction);
    }
  }, [initialAction, accounts]);

  async function handleOpenAccount(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const body = newNickname.trim()
        ? { nickname: newNickname.trim() }
        : {};
      await apiRequest<AccountInfo>("/accounts", {
        method: "POST",
        body,
      });
      setNewNickname("");
      setOpenSheet(false);
      setFeedback("INR account opened.");
      await loadAccounts();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to open account."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleCashSubmit(e: FormEvent) {
    e.preventDefault();
    if (!actionAccount || !actionType) return;
    setError(null);

    if (actionType === "rename") {
      if (!renameInput.trim()) {
        setError("Enter a nickname.");
        return;
      }
      setIsSubmitting(true);
      try {
        await apiRequest<AccountInfo>(`/accounts/${actionAccount.id}`, {
          method: "PATCH",
          body: { nickname: renameInput.trim() },
        });
        setActionType(null);
        setFeedback("Account nickname updated.");
        await loadAccounts();
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "Rename failed.");
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const paise = parseRupeesToPaise(amountInput);
    if (!paise) {
      setError("Enter a valid INR amount (up to 2 decimal places).");
      return;
    }

    if (actionType === "withdraw" && paise > actionAccount.balance) {
      setError("The withdrawal exceeds your available balance.");
      return;
    }
    setPayment({
      title: actionType === "deposit" ? "Simulated deposit" : "Simulated withdrawal",
      path: actionType === "deposit" ? "/deposits" : "/withdrawals",
      recipient: actionAccount.nickname || "Kama INR", source: `•••• ${actionAccount.account_number.slice(-4)}`,
      amount: paise, body: { account_id: actionAccount.id, amount: paise }, receiptEntry: true,
    });
  }

  async function handleCloseAccount(acc: AccountInfo) {
    if (acc.balance !== 0) {
      setError("An account can only be closed when its balance is zero.");
      return;
    }
    if (!window.confirm("Close this account permanently?")) return;
    setError(null);
    try {
      await apiRequest<AccountInfo>(`/accounts/${acc.id}/close`, {
        method: "POST",
      });
      setFeedback("Account closed.");
      await loadAccounts();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not close account."
      );
    }
  }

  async function openStatements(acc: AccountInfo, cursor?: number) {
    setActionAccount(acc);
    setActionType("statements");
    setError(null);
    try {
      const list = await apiRequest<Page<StatementInfo>>(
        `/accounts/${acc.id}/statements?limit=15${cursor ? `&cursor=${cursor}` : ""}`
      );
      setStatements(cursor ? previous => [...previous, ...list.items] : list.items);
      setStatementCursor(list.next_cursor);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load statements."
      );
    }
  }

  async function handleRequestStatement() {
    if (!actionAccount) return;
    setError(null);
    setIsSubmitting(true);
    try {
      await apiRequest<StatementInfo>(
        `/accounts/${actionAccount.id}/statements`,
        {
          method: "POST",
          body: { from_date: fromDate, to_date: toDate, format: statementFormat },
        }
      );
      await openStatements(actionAccount);
      setFeedback(`Statement (${statementFormat.toUpperCase()}) generated.`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Statement generation failed."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDownloadStatement(stmt: StatementInfo, share = false) {
    if (downloading) return;
    setError(null);
    setDownloading(stmt.id);
    try {
      const result = await apiDownloadText(`/statements/${stmt.id}/download`);
      const blob = await result.blob();
      const name = `kama-statement-${stmt.id}.${stmt.format}`;
      if (share && androidExport) await exportOnAndroid(blob, name, true);
      else await saveFile(blob, name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Statement download failed.");
    } finally {
      setDownloading(undefined);
    }
  }

  if (payment) return <PaymentReview payment={payment}
    back={() => setPayment(undefined)} done={() => {
      setPayment(undefined);
      setActionType(null);
      setAmountInput("");
      void loadAccounts();
    }} />;
  return (
    <div className="flex flex-1 flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border bg-background/95 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" size="icon" type="button" aria-label="Back" onClick={onBack}><ArrowLeft /></Button>
          <div>
          <h1 className="text-lg font-bold tracking-tight">INR Accounts</h1>
          <p className="text-xs text-muted-foreground">
            Balances, funding & statements
          </p>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setError(null);
            setOpenSheet(true);
          }}
          className="h-10 gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-semibold text-primary-foreground active:scale-[0.97]"
        >
          <Plus className="size-4" />
          New
        </Button>
      </header>

      <main className="flex-1 space-y-4 px-4 py-4 pb-6">
        {feedback && (
          <div className="rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2.5 text-xs font-medium text-primary">
            {feedback}
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive">
            {error}
          </div>
        )}

        {isLoading ? (
          <Card className="border-border bg-card py-6">
            <CardContent className="text-center text-xs text-muted-foreground">
              Loading accounts...
            </CardContent>
          </Card>
        ) : accounts.length === 0 ? (
          <Card className="border-border bg-card py-8">
            <CardContent className="space-y-3 text-center">
              <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                <Wallet className="size-6" />
              </div>
              <p className="text-base font-semibold">No INR account yet</p>
              <p className="text-xs text-muted-foreground">
                Open a zero-balance INR account to deposit simulated funds,
                transfer money, and generate statements.
              </p>
              <Button
                type="button"
                onClick={() => setOpenSheet(true)}
                className="h-11 rounded-xl bg-primary px-6 text-primary-foreground"
              >
                Open INR Account
              </Button>
            </CardContent>
          </Card>
        ) : (
          accounts.map((acc) => {
            const isActive = acc.status === "active";
            return (
              <Card
                key={acc.id}
                className="overflow-hidden border-border bg-card py-0"
              >
                {/* Virtual Card Header */}
                <div className="bg-gradient-to-r from-secondary to-secondary/90 px-4 py-4 text-secondary-foreground">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <CreditCard className="size-4 text-primary" />
                      <span className="text-xs font-semibold">
                        {acc.nickname || "Primary INR Account"}
                      </span>
                    </div>
                    <Badge
                      variant={isActive ? "default" : "secondary"}
                      className="text-[10px] uppercase"
                    >
                      {acc.status}
                    </Badge>
                  </div>
                  <p className="mt-3 text-2xl font-bold tracking-tight tabular-nums">
                    {formatPaise(acc.balance)}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-secondary-foreground/70">
                    A/C {acc.account_number.slice(0, 8)} ••••{" "}
                    {acc.account_number.slice(-4)} · INR
                  </p>
                </div>

                <CardContent className="space-y-3 py-4">
                  {isActive && (
                    <div className="grid grid-cols-2 gap-2.5">
                      <Button
                        type="button"
                        onClick={() => {
                          setActionAccount(acc);
                          setCashCursor(undefined);
                          setActionType("deposit");
                          setAmountInput("");
                          setError(null);
                        }}
                        className="h-11 gap-1.5 rounded-xl bg-primary text-xs font-semibold text-primary-foreground active:scale-[0.97]"
                      >
                        <ArrowDownToLine className="size-4" />
                        Deposit
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setActionAccount(acc);
                          setCashCursor(undefined);
                          setActionType("withdraw");
                          setAmountInput("");
                          setError(null);
                        }}
                        className="h-11 gap-1.5 rounded-xl text-xs font-semibold active:scale-[0.97]"
                      >
                        <ArrowUpFromLine className="size-4" />
                        Withdraw
                      </Button>
                    </div>
                  )}

                  <div className="flex items-center justify-between border-t border-border pt-2.5 text-xs">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActionAccount(acc);
                          setRenameInput(acc.nickname || "");
                          setActionType("rename");
                          setError(null);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-muted-foreground hover:text-foreground"
                      >
                        <Pencil className="size-3.5" />
                        Rename
                      </button>
                      <button type="button" onClick={() => onDetails(acc.id)} className="min-h-11 text-primary">
                        Account details
                      </button>
                      <button
                        type="button"
                        onClick={() => openStatements(acc)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-muted-foreground hover:text-foreground"
                      >
                        <FileText className="size-3.5" />
                        Statements
                      </button>
                    </div>
                    {isActive && acc.balance === 0 && (
                      <button
                        type="button"
                        onClick={() => handleCloseAccount(acc)}
                        className="h-9 rounded-lg px-2 font-medium text-destructive"
                      >
                        Close
                      </button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })
        )}
      </main>

      {/* Open Account Sheet */}
      <Sheet open={openSheet} onOpenChange={open => { setError(null); setOpenSheet(open); }}>
        <SheetContent
          side="bottom"
          className="mx-auto max-w-[430px] rounded-t-3xl bg-background px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
        >
          <SheetHeader className="text-left">
            <SheetTitle>Open INR Account</SheetTitle>
          </SheetHeader>
          {error && <p role="alert" className="bank-error">{error}</p>}
          <form onSubmit={handleOpenAccount} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="acc-nick" className="text-xs">
                Nickname (optional)
              </Label>
              <Input
                id="acc-nick"
                value={newNickname}
                onChange={(e) => setNewNickname(e.target.value)}
                placeholder="Daily Savings"
                className="h-11 bg-card"
              />
            </div>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="h-11 w-full rounded-xl bg-primary font-semibold text-primary-foreground"
            >
              {isSubmitting ? "Opening..." : "Create Account"}
            </Button>
          </form>
        </SheetContent>
      </Sheet>

      {/* Deposit / Withdraw / Rename / Statements Sheet */}
      <Sheet
        open={actionType !== null}
        onOpenChange={(open) => {
          if (!open) setActionType(null);
        }}
      >
        <SheetContent
          side="bottom"
          className="mx-auto max-w-[430px] rounded-t-3xl bg-background px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
        >
          <SheetHeader className="text-left">
            <SheetTitle className="capitalize">
              {actionType === "statements"
                ? "Account Statements"
                : actionType === "rename"
                  ? "Rename Account"
                  : `${actionType ?? ""} INR`}
            </SheetTitle>
          </SheetHeader>

          {error && <p role="alert" className="bank-error">{error}</p>}
          {actionType === "statements" ? (
            <div className="mt-4 space-y-3">
              <div className="flex items-center gap-2">
                {(["csv", "pdf"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    aria-pressed={statementFormat === fmt}
                    onClick={() => setStatementFormat(fmt)}
                    className={`min-h-11 flex-1 rounded-xl border text-xs font-semibold ${
                      statementFormat === fmt
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-foreground"
                    }`}
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
              </div>
              <div className="bank-stack">
                <label>From date<input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} /></label>
                <label>To date<input type="date" value={toDate} min={fromDate} onChange={e => setToDate(e.target.value)} /></label>
              </div>
              <Button
                type="button"
                disabled={isSubmitting || !fromDate || !toDate || fromDate > toDate}
                onClick={handleRequestStatement}
                className="w-full rounded-xl"
              >
                {isSubmitting ? "Generating…" : "Generate statement"}
              </Button>
              <div className="space-y-2">
                {statements.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    No statements requested yet.
                  </p>
                ) : (
                  statements.map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3 text-xs"
                    >
                      <div>
                        <p className="font-semibold uppercase">
                          {s.format} · {s.status}
                        </p>
                        <p className="text-muted-foreground">
                          {s.from_date} → {s.to_date} (
                          {formatShortDate(s.created_at)})
                        </p>
                      </div>
                      <div className="bank-actions">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={Boolean(downloading)}
                        onClick={() => handleDownloadStatement(s)}
                        className="h-9 rounded-lg text-xs"
                      >
                        {downloading === s.id ? "Preparing…" : "Download"}
                      </Button>
                      {androidExport && <Button type="button" variant="outline" disabled={Boolean(downloading)}
                        onClick={() => handleDownloadStatement(s, true)}>Share</Button>}
                      </div>
                    </div>
                  ))
                )}
              </div>
              {statementCursor != null && actionAccount && <Button onClick={() => openStatements(actionAccount, statementCursor)}>Load older statements</Button>}
            </div>
          ) : (
            <>
            <form onSubmit={handleCashSubmit} className="mt-4 space-y-4">
              {actionType === "rename" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="rename-nick" className="text-xs">
                    Account Nickname
                  </Label>
                  <Input
                    id="rename-nick"
                    value={renameInput}
                    onChange={(e) => setRenameInput(e.target.value)}
                    className="h-11 bg-card"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="cash-amount" className="text-xs">
                    Amount in INR (₹)
                  </Label>
                  <Input
                    id="cash-amount"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder="500.00"
                    className="h-11 bg-card text-base font-semibold"
                  />
                </div>
              )}

              <Button
                type="submit"
                disabled={isSubmitting}
                className="h-11 w-full rounded-xl bg-primary font-semibold text-primary-foreground"
              >
                {isSubmitting ? "Processing..." : "Confirm"}
              </Button>
            </form>
            {(actionType === "deposit" || actionType === "withdraw") && <section className="bank-stack">
              <h3>Simulated cash history</h3>
              {!cashHistory.data ? <LoadState error={cashHistory.error} reload={cashHistory.reload} /> :
                <ul className="bank-list">{cashHistory.data.items.map(row =>
                  <li key={row.id}>{dateTime(row.created_at)} <strong>{formatPaise(row.amount)}</strong></li>
                )}{cashHistory.data.items.length === 0 && <li>No cash movements yet.</li>}</ul>}
              {cashHistory.data?.next_cursor != null && <Button onClick={() => setCashCursor(cashHistory.data?.next_cursor ?? undefined)}>Older movements</Button>}
              {cashCursor && <Button onClick={() => setCashCursor(undefined)}>Latest movements</Button>}
            </section>}
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}


export function AccountDetails({ id, back, history }: { id: number; back: () => void; history: () => void }) {
  const account = useBankData<AccountInfo>(`/accounts/${id}`);
  const balance = useBankData<{ balance: number; currency: string }>(`/accounts/${id}/balance`);
  return <Screen title="Account details" back={back}>
    {!account.data || !balance.data ? <LoadState error={account.error ?? balance.error} reload={() => { account.reload(); balance.reload(); }} /> :
      <div className="bank-stack">
        <div className="bank-result"><span>{account.data.nickname ?? "Kama INR"}</span><strong>{formatPaise(balance.data.balance)}</strong></div>
        <dl className="bank-details">
          <div><dt>Account number</dt><dd>{account.data.account_number}</dd></div>
          <div><dt>Currency</dt><dd>{balance.data.currency}</dd></div>
          <div><dt>Status</dt><dd>{account.data.status}</dd></div>
          <div><dt>Opened</dt><dd>{dateTime(account.data.created_at)}</dd></div>
        </dl>
        <Button variant="outline" onClick={history}>Account activity</Button>
      </div>}
  </Screen>;
}
