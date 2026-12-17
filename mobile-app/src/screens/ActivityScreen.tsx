import { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Bell, SlidersHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { apiRequest } from "@/lib/api";
import { formatPaise, parseRupeesToPaise } from "@/lib/money";
import type { AccountInfo, Alert, Page, Transaction, TransferInfo } from "@/types/api";
import { ActionForm, LoadState, Screen, dateTime, errorText, notifyBankingChange, textField, useBankData } from "@/features/banking/controls";

type ActivityTab = "transactions" | "notifications";
interface ActivityScreenProps {
  initialTab?: ActivityTab;
  account?: number;
  entry?: number;
  back?: () => void;
  onTransaction: (id: number) => void;
}

export function ActivityScreen({ initialTab = "transactions", account, entry, back, onTransaction }: ActivityScreenProps) {
  const [tab, setTab] = useState(initialTab);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sheet, setSheet] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const accountData = useBankData<AccountInfo[]>(account ? null : "/accounts");
  const params = new URLSearchParams({ limit: "20", ...filters });
  const path = tab === "notifications" ? "/notifications?limit=20"
    : `${account ? `/accounts/${account}/transactions` : "/transactions"}?${params}`;

  useEffect(() => { setTab(initialTab); }, [initialTab]);
  const [page, setPage] = useState<{ path: string; items: (Transaction | Alert)[]; cursor: number | null }>();
  const generation = useRef(0);
  const [loadError, setLoadError] = useState<string>();
  async function load(cursor?: number) {
    const ticket = ++generation.current;
    setBusy(true);
    setLoadError(undefined);
    try {
      const next = await apiRequest<Page<Transaction | Alert>>(path + (cursor ? `&cursor=${cursor}` : ""));
      if (generation.current !== ticket) return;
      setPage(previous => {
        const rows = cursor && previous?.path === path ? previous.items : [];
        const ids = new Set(rows.map(row => row.id));
        return { path, items: [...rows, ...next.items.filter(item => !ids.has(item.id))], cursor: next.next_cursor };
      });
    } catch (cause) {
      if (generation.current === ticket) setLoadError(errorText(cause));
    } finally { if (generation.current === ticket) setBusy(false); }
  }

  useEffect(() => {
    if (!entry) void load();
    const update = () => { if (!entry) void load(); };
    window.addEventListener("kama:banking-changed", update);
    return () => { generation.current++; window.removeEventListener("kama:banking-changed", update); };
  }, [path, entry]);

  async function markRead(id?: number, linkedEntry?: number) {
    setMessage("");
    try {
      if (id) {
        const updated = await apiRequest<Alert>(`/notifications/${id}/read`, { method: "PATCH" });
        setPage(previous => previous && { ...previous, items: previous.items.map(row => row.id === id ? updated : row) });
      } else {
        await apiRequest("/notifications/read-all", { method: "POST" });
        notifyBankingChange();
      }
      if (linkedEntry) onTransaction(linkedEntry);
    } catch (cause) { setMessage(errorText(cause)); }
  }

  const items = page?.path === path ? page.items : undefined;
  const groups = new Map<string, Transaction[]>();
  if (tab === "transactions") for (const row of (items ?? []) as Transaction[]) {
    const day = new Date(row.created_at).toLocaleDateString("en-IN", { dateStyle: "full" });
    const list = groups.get(day) ?? [];
    list.push(row);
    groups.set(day, list);
  }

  return <Screen title={account ? "Account activity" : "Activity"} back={back}>
    <div className="bank-stack">
      {!account && <div className="bank-actions">
        <Button aria-pressed={tab === "transactions"} variant={tab === "transactions" ? "default" : "outline"} onClick={() => setTab("transactions")}>Transactions</Button>
        <Button aria-pressed={tab === "notifications"} variant={tab === "notifications" ? "default" : "outline"} onClick={() => setTab("notifications")}><Bell /> Notifications</Button>
      </div>}
      {message && <p role="alert" className="bank-error">{message}</p>}
      {tab === "transactions" ? <div className="bank-actions">
        {["", "credit", "debit"].map((type, index) => <Button key={type} variant={(filters.type ?? "") === type ? "default" : "outline"}
          aria-pressed={(filters.type ?? "") === type} onClick={() => setFilters(old => {
            const next = { ...old };
            if (type) next.type = type; else delete next.type;
            return next;
          })}>{["All", "Incoming", "Outgoing"][index]}</Button>)}
        <Button variant="ghost" onClick={() => setSheet(true)}><SlidersHorizontal /> Filters</Button>
      </div> : <Button variant="outline" onClick={() => markRead()}>Mark all as read</Button>}
      {!items && <LoadState error={loadError} reload={() => load()} />}
      {items && loadError && <p role="alert" className="bank-error">{loadError}</p>}
      {items?.length === 0 && <p className="bank-muted">{tab === "transactions" ? "No transactions match." : "You’re all caught up."}</p>}
      {tab === "transactions" ? [...groups].map(([day, rows]) => <section key={day}>
        <h2 className="bank-muted">{day}</h2>
        <ul>{rows.map(item => <li key={item.id}>
          <button type="button" className="transaction-row" onClick={() => onTransaction(item.id)}>
            <span className="transaction-icon">{item.type === "credit" ? <ArrowDownLeft aria-hidden /> : <ArrowUpRight aria-hidden />}</span>
            <span><strong>{item.description || item.category}</strong><small>{item.type === "credit" ? "Incoming" : "Outgoing"} · Account #{item.account_id}</small></span>
            <strong>{item.type === "credit" ? "+" : "−"}{formatPaise(Math.abs(item.amount))}</strong>
          </button>
        </li>)}</ul>
      </section>) : <ul className="bank-list">{(items as Alert[] | undefined)?.map(alert => <li key={alert.id}>
        <div><strong className="capitalize">{alert.event.replace(/_/g, " ")}</strong>
          <p>{dateTime(alert.created_at)}</p>{!alert.read_at && <Badge>Unread</Badge>}</div>
        <div className="bank-actions">
          <Button variant="outline" onClick={() => markRead(alert.id, alert.entry_id)}>View activity</Button>
          {!alert.read_at && <Button variant="ghost" onClick={() => markRead(alert.id)}>Mark read</Button>}
        </div>
      </li>)}</ul>}
      {items && page?.cursor != null && <Button disabled={busy} variant="outline" onClick={() => load(page.cursor ?? undefined)}>{busy ? "Loading…" : "Load more"}</Button>}
    </div>
    <Sheet open={sheet} onOpenChange={setSheet}>
      <SheetContent side="bottom" className="rounded-t-2xl pb-6">
        <SheetHeader><SheetTitle>Filter transactions</SheetTitle></SheetHeader>
        <ActionForm label="Apply filters" submit={form => {
          const next: Record<string, string> = filters.type ? { type: filters.type } : {};
          for (const key of ["category", "q", "from_date", "to_date", "account_id"]) {
            const val = textField(form, key);
            if (val) next[key] = val;
          }
          for (const key of ["min_amount", "max_amount"]) {
            const value = textField(form, key);
            if (!value) continue;
            const amount = parseRupeesToPaise(value);
            if (amount == null && !/^0(?:\.0{1,2})?$/.test(value)) throw new Error("Enter valid minimum and maximum amounts.");
            next[key] = String(amount ?? 0);
          }
          if (next.from_date && next.to_date && next.from_date > next.to_date) throw new Error("Choose an end date after the start date.");
          if (next.min_amount && next.max_amount && Number(next.min_amount) > Number(next.max_amount)) throw new Error("Minimum amount exceeds maximum amount.");
          setFilters(next);
          setSheet(false);
        }}>
          <label>Search<input name="q" type="search" defaultValue={filters.q} /></label>
          <label>Category<select aria-label="Category" name="category" defaultValue={filters.category ?? ""}>
            <option value="">All categories</option><option>deposit</option><option>withdrawal</option><option>transfer</option><option>legacy</option>
          </select></label>
          {!account && <label>Account<select aria-label="Account" name="account_id" defaultValue={filters.account_id ?? ""}>
            <option value="">All accounts</option>{accountData.data?.map(a => <option value={a.id} key={a.id}>{a.nickname || "Kama INR"} · {a.account_number.slice(-4)}</option>)}
          </select></label>}
          <label>From date<input type="date" name="from_date" defaultValue={filters.from_date} /></label>
          <label>To date<input type="date" name="to_date" defaultValue={filters.to_date} /></label>
          <label>Minimum amount (₹)<input name="min_amount" inputMode="decimal" defaultValue={filters.min_amount === undefined ? "" : (Number(filters.min_amount) / 100).toFixed(2)} /></label>
          <label>Maximum amount (₹)<input name="max_amount" inputMode="decimal" defaultValue={filters.max_amount === undefined ? "" : (Number(filters.max_amount) / 100).toFixed(2)} /></label>
        </ActionForm>
        <Button variant="ghost" onClick={() => { setFilters({}); setSheet(false); }}>Clear filters</Button>
      </SheetContent>
    </Sheet>
  </Screen>;
}

export function TransactionDetail({ id, back, dispute }: { id: number; back: () => void; dispute: (entry: Transaction) => void }) {
  const item = useBankData<Transaction>(`/transactions/${id}`);
  const related = useBankData<TransferInfo>(item.data?.transfer_id ? `/transfers/${item.data.transfer_id}` : null);
  const row = item.data;
  return <Screen title="Transaction details" back={back}>
    {!row ? <LoadState error={item.error} reload={item.reload} /> : <div className="bank-stack">
      <div className="bank-result"><span>{row.type === "credit" ? "Money in" : "Money out"}</span><strong>{formatPaise(Math.abs(row.amount))}</strong></div>
      <dl className="bank-details">
        <div><dt>Category</dt><dd className="capitalize">{row.category}</dd></div>
        <div><dt>Time</dt><dd>{dateTime(row.created_at)}</dd></div>
        <div><dt>Account</dt><dd>#{row.account_id}</dd></div>
        {row.description && <div><dt>Description</dt><dd>{row.description}</dd></div>}
        {row.balance_after != null && <div><dt>Balance after transaction</dt><dd>{formatPaise(row.balance_after)}</dd></div>}
        {row.reference_number && <div><dt>Reference</dt><dd>{row.reference_number}</dd></div>}
        {row.transfer_id && <div><dt>Related transfer</dt><dd>#{row.transfer_id}</dd></div>}
        {related.data && <div><dt>Transfer status</dt><dd>{related.data.status}</dd></div>}
      </dl>
      {related.error && <p role="status">{related.error}</p>}
      {row.type === "debit" && <Button variant="outline" onClick={() => dispute(row)}>Dispute this debit</Button>}
    </div>}
  </Screen>;
}
