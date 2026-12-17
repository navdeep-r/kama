import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/api";
import { formatPaise } from "@/lib/money";
import type { AccountInfo, Cashflow, Recipient, SavedRecipient, Spending, Transaction } from "@/types/api";
import type { DisputeInfo, PinStatus } from "@/types/banking";
import { ActionForm, LoadState, PinField, Screen, dateTime, errorText, notifyBankingChange, textField, useBankData } from "./controls";

export function PinSettings({ back, complete, initial = false }: { back?: () => void; complete?: () => void; initial?: boolean }) {
  const pin = useBankData<PinStatus>("/auth/transaction-pin");
  const [message, setMessage] = useState("");
  return <Screen title={initial ? "Set your transaction PIN" : "Transaction PIN"} back={back}>
    {!pin.data ? <LoadState error={pin.error} reload={pin.reload} /> : <div className="bank-stack">
      {message && <p role="status">{message}</p>}
      {pin.data.locked_until && Date.parse(pin.data.locked_until) > Date.now() ?
        <p role="alert">Your PIN is locked until {dateTime(pin.data.locked_until)}.</p> :
        <ActionForm label={pin.data.has_pin ? "Change PIN" : "Set PIN"} submit={async form => {
          const value = textField(form, "pin");
          if (value !== textField(form, "confirm")) throw new Error("The two PINs must match.");
          await apiRequest("/auth/transaction-pin", {
            method: "PUT", body: { pin: value, current_pin: textField(form, "current") || null },
          });
          notifyBankingChange();
          setMessage("Transaction PIN saved.");
          complete?.();
        }}>
          {pin.data.has_pin && <PinField name="current" label="Current PIN" />}
          <PinField label="New PIN" />
          <PinField name="confirm" label="Confirm new PIN" />
        </ActionForm>}
    </div>}
  </Screen>;
}

export function BankingSetup({ stage, next }: { stage: "account" | "pin"; next: () => void }) {
  if (stage === "pin") return <PinSettings initial complete={next} />;
  return <Screen title="Open an INR account">
    <p className="bank-muted mb-4">Your Kama account holds simulated Indian rupees.</p>
    <ActionForm label="Confirm and open account" submit={async form => {
      await apiRequest<AccountInfo>("/accounts", { method: "POST", body: { nickname: textField(form, "name") || null } });
      next();
    }}>
      <label>Account nickname (optional)<input name="name" maxLength={64} /></label>
    </ActionForm>
  </Screen>;
}

export function Beneficiaries({ back }: { back: () => void }) {
  const list = useBankData<SavedRecipient[]>("/beneficiaries");
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useState<"create" | number>();
  const [status, setStatus] = useState("");
  const detail = useBankData<SavedRecipient>(typeof mode === "number" ? `/beneficiaries/${mode}` : null);
  const results = list.data?.filter(row => [row.nickname, row.username].some(name => name.toLowerCase().includes(filter.toLowerCase())));
  return <Screen title="Saved recipients" back={mode ? () => setMode(undefined) : back}>
    <div className="bank-stack">
      {status && <p role="status">{status}</p>}
      {mode === "create" ? <ActionForm label="Save recipient" submit={async form => {
        const username = textField(form, "username");
        const recipient = await apiRequest<Recipient>(`/users/${encodeURIComponent(username)}/recipient`);
        if (!window.confirm(`Save @${recipient.username} as a recipient?`)) return;
        await apiRequest("/beneficiaries", { method: "POST", body: {
          nickname: textField(form, "nickname"), username: recipient.username, recipient_account_id: recipient.account_id,
        } });
        setMode(undefined);
        list.reload();
      }}>
        <label>Kama username<input name="username" required autoCapitalize="none" /></label>
        <label>Nickname<input name="nickname" required maxLength={64} /></label>
      </ActionForm> : typeof mode === "number" ? !detail.data ? <LoadState error={detail.error} reload={detail.reload} /> :
        <>
          <p>@{detail.data.username} · {detail.data.masked_account_number} · {detail.data.status}</p>
          <ActionForm label="Save nickname" submit={async form => {
            await apiRequest(`/beneficiaries/${mode}`, { method: "PATCH", body: { nickname: textField(form, "nickname") } });
            setMode(undefined);
            list.reload();
          }}>
            <label>Nickname<input name="nickname" defaultValue={detail.data.nickname} required maxLength={64} /></label>
          </ActionForm>
          <Button variant="destructive" onClick={async () => {
            if (!window.confirm(`Remove @${detail.data?.username} from saved recipients?`)) return;
            try {
              await apiRequest(`/beneficiaries/${mode}`, { method: "DELETE" });
              setMode(undefined);
              list.reload();
              setStatus("Recipient removed.");
            } catch (cause) { setStatus(errorText(cause)); }
          }}>Remove recipient</Button>
        </> : <>
          <Button variant="outline" onClick={() => setMode("create")}>Add recipient</Button>
          <label>Search recipients<input type="search" value={filter} onChange={e => setFilter(e.target.value)} /></label>
          {!results ? <LoadState error={list.error} reload={list.reload} /> : <ul className="bank-list">
            {results.map(row => <li key={row.id}><div><strong>{row.nickname}</strong><p>@{row.username} · {row.masked_account_number}</p></div>
              <Button variant="outline" onClick={() => setMode(row.id)}>View recipient</Button></li>)}
            {results.length === 0 && <li>No saved recipients found.</li>}
          </ul>}
        </>}
    </div>
  </Screen>;
}

export function Disputes({ back, entry, detail }: { back: () => void; entry?: Transaction; detail: (id: number) => void }) {
  const disputes = useBankData<DisputeInfo[]>("/disputes");
  const [controls, setControls] = useState(false);
  const [message, setMessage] = useState("");
  return <Screen title={entry ? "Dispute a transaction" : "Disputes"} back={back}>
    <div className="bank-stack">
      {message && <p role="status">{message}</p>}
      {entry && !disputes.data?.some(row => row.entry_id === entry.id) && <ActionForm label="Review and submit dispute" submit={async form => {
        const reason = textField(form, "reason");
        if (!window.confirm(`Submit a dispute for ${formatPaise(Math.abs(entry.amount))}?`)) return;
        await apiRequest("/disputes", { method: "POST", body: { entry_id: entry.id, reason } });
        setMessage("Dispute opened.");
        notifyBankingChange();
      }}>
        <p><strong>{formatPaise(Math.abs(entry.amount))}</strong> · {entry.description || entry.category}</p>
        <p>{dateTime(entry.created_at)}</p>
        <label>Why are you disputing this transaction?<textarea name="reason" minLength={3} maxLength={255} required rows={4} /></label>
      </ActionForm>}
      <h2>Dispute history</h2>
      {!disputes.data ? <LoadState error={disputes.error} reload={disputes.reload} /> :
        <ul className="bank-list">{disputes.data.map(row => <li key={row.id}>
          <div><strong>{row.reason}</strong><p>{formatPaise(row.amount)} · {row.status}</p><p>{dateTime(row.created_at)}</p>
            {row.resolution_note && <p>{row.resolution_note}</p>}
            {row.resolved_at && <p>Resolved {dateTime(row.resolved_at)}</p>}
          </div>
          <div className="bank-actions">
            <Button variant="outline" onClick={() => detail(row.entry_id)}>View original debit</Button>
            {row.refund_entry_id && <Button variant="outline" onClick={() => detail(row.refund_entry_id!)}>View refund</Button>}
          </div>
          {controls && row.status === "open" && <ActionForm label="Confirm sandbox resolution" submit={async form => {
            const resolution = textField(form, "resolution");
            if (!window.confirm(`Apply the simulated ${resolution} to this dispute?`)) return;
            await apiRequest(`/disputes/${row.id}/resolve`, { method: "POST", body: { resolution, note: textField(form, "note") || null } });
            notifyBankingChange();
            setMessage("Sandbox resolution recorded.");
          }}>
            <label>Sandbox resolution<select aria-label="Sandbox resolution" name="resolution"><option value="refund">Simulate refund</option><option value="reject">Simulate rejection</option></select></label>
            <label>Resolution note<input name="note" maxLength={255} /></label>
          </ActionForm>}
        </li>)}{!disputes.data.length && <li>No disputes yet.</li>}</ul>}
      {!entry && <Button aria-pressed={controls} variant="outline" onClick={() => setControls(!controls)}>{controls ? "Hide sandbox controls" : "Show sandbox controls"}</Button>}
    </div>
  </Screen>;
}

export function Analytics({ back }: { back: () => void }) {
  const [period, setPeriod] = useState("");
  const cash = useBankData<Cashflow>(`/dashboard/cashflow${period}`);
  const spend = useBankData<Spending>(`/dashboard/spending${period}`);
  if (!cash.data || !spend.data) return <Screen title="Insights" back={back}>
    <LoadState error={cash.error ?? spend.error} reload={() => { cash.reload(); spend.reload(); }} />
  </Screen>;
  return <Screen title="Insights" back={back}>
    <div className="bank-stack">
      <ActionForm label="Apply date range" submit={form => {
        const from_date = textField(form, "from");
        const to_date = textField(form, "to");
        if (from_date > to_date) throw new Error("The start date must be before the end date.");
        setPeriod(`?${new URLSearchParams({ from_date, to_date })}`);
      }}>
        <label>From date<input type="date" name="from" defaultValue={cash.data.from_date} required /></label>
        <label>To date<input type="date" name="to" defaultValue={cash.data.to_date} required /></label>
      </ActionForm>
      <h2>Cash flow</h2>
      <BankBars values={{ "Money in": cash.data.incoming, "Money out": cash.data.outgoing, "Simulated deposits": cash.data.simulated_deposits }} />
      <p>Net change <strong>{formatPaise(cash.data.net_change)}</strong></p>
      <MonthlyCashflow />
      <h2>Spending by category</h2>
      {spend.data.total > 0 ? <BankBars values={spend.data.categories} /> : <p>No spending for this period.</p>}
    </div>
  </Screen>;
}

function MonthlyCashflow() {
  const [trend, setTrend] = useState<Array<{ month: string; cash: Cashflow }>>();
  const [error, setError] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    const today = new Date();
    const y = today.getFullYear();
    const m = today.getMonth();
    const date = (value: Date) => value.toLocaleDateString("sv-SE");
    const months = [2, 1, 0].map(offset => {
      const start = new Date(y, m - offset, 1);
      const end = offset ? new Date(y, m - offset + 1, 0) : today;
      const month = start.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
      const query = new URLSearchParams({ from_date: date(start), to_date: date(end) });
      return apiRequest<Cashflow>(`/dashboard/cashflow?${query}`).then(cash => ({ month, cash }));
    });
    Promise.all(months).then(
      values => { if (active) { setError(undefined); setTrend(values); } },
      cause => { if (active) setError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [refresh]);
  return <section className="bank-stack">
    <h2>Monthly cash flow</h2>
    {!trend ? <LoadState error={error} reload={() => setRefresh(value => value + 1)} /> :
      <ul className="bank-list">{trend.map(({ month, cash }) => <li key={month}>
        <div><strong>{month}</strong><p>Net change {formatPaise(cash.net_change)}</p></div>
        <BankBars values={{ Incoming: cash.incoming, Outgoing: cash.outgoing }} />
      </li>)}</ul>}
  </section>;
}

function BankBars({ values }: { values: Record<string, number> }) {
  const max = Math.max(1, ...Object.values(values));
  return <ul className="bank-stack">{Object.entries(values).map(([label, amount]) => <li className="bank-stack" key={label}>
    <span className="capitalize">{label} <strong>{formatPaise(amount)}</strong></span>
    <span aria-hidden="true" className="block h-2 rounded bg-muted"><span className="block h-full rounded bg-primary" style={{ width: `${Math.abs(amount) / max * 100}%` }} /></span>
  </li>)}</ul>;
}
