import { useState } from "react";
import { Droplet, Flame, Globe, Lightbulb, Phone, Tv } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/api";
import { formatPaise } from "@/lib/money";
import type { AccountInfo, Page, Recipient, TransferInfo } from "@/types/api";
import type { BillPaymentInfo, BillerInfo, ExternalTransferInfo, IfscDetails, MandateInfo, PaymentRequestInfo } from "@/types/banking";
import { AccountSelect, ActionForm, AmountField, LoadState, Screen, accountLabel, amountFrom, dateTime, errorText, notifyBankingChange, textField, useBankData } from "./controls";
import { PaymentReview, type Payment } from "./PaymentReview";

// These sandbox limits come from backend/app/services/external_transfers.py.
const IMPS_MAX = 50_000_000;
const RTGS_MIN = 20_000_000;

export type PaymentPage = "bills" | "bank" | "requests" | "mandates" | "transfers";
interface WorkspaceProps {
  accounts: AccountInfo[];
  review: (payment: Payment) => void;
}

export function PaymentsScreen({ page, back, activity }: {
  page: PaymentPage; back: () => void; activity: (entry?: number) => void;
}) {
  const accountData = useBankData<AccountInfo[]>("/accounts");
  const [payment, setPayment] = useState<Payment>();
  const accounts = (accountData.data ?? []).filter(a => a.status === "active");
  const titles = { bills: "Pay bills", bank: "Bank transfer", requests: "Payment requests", mandates: "Autopay", transfers: "Transfer history" };
  const pages = { bills: Bills, bank: External, requests: Requests, mandates: Mandates, transfers: Transfers };
  const Content = pages[page];

  return <>
    {payment && <PaymentReview payment={payment} back={() => setPayment(undefined)} done={() => setPayment(undefined)} activity={activity} />}
    <div hidden={Boolean(payment)}>
      <Screen title={titles[page]} back={back}>
        {accountData.data
          ? <Content accounts={accounts} review={setPayment} />
          : <LoadState error={accountData.error} reload={accountData.reload} />}
      </Screen>
    </div>
  </>;
}

const categories = [
  { value: "electricity", label: "Electricity", icon: Lightbulb },
  { value: "mobile", label: "Mobile", icon: Phone },
  { value: "broadband", label: "Broadband", icon: Globe },
  { value: "dth", label: "DTH", icon: Tv },
  { value: "gas", label: "Gas", icon: Flame },
  { value: "water", label: "Water", icon: Droplet },
] as const;

function Bills({ accounts, review }: WorkspaceProps) {
  const [category, setCategory] = useState<string>();
  const [id, setId] = useState("");
  const billers = useBankData<BillerInfo[]>(category ? `/bills/billers?category=${category}` : null);
  const payments = useBankData<BillPaymentInfo[]>("/bills/payments");
  const biller = billers.data?.find(item => item.biller_id === id);
  return <div className="bank-stack">
    <p className="bank-muted">Utility payments are simulated in Kama.</p>
    <div className="bank-actions">{categories.map(({ value, label, icon: Icon }) =>
      <Button variant={category === value ? "default" : "outline"} aria-pressed={category === value}
        key={value} onClick={() => { setCategory(value); setId(""); }}><Icon /> {label}</Button>
    )}</div>
    {category && (!billers.data ? <LoadState error={billers.error} reload={billers.reload} /> : billers.data.length === 0 ? <p>No billers in this category.</p> :
      <label>Biller<select aria-label="Biller" value={id} onChange={event => setId(event.target.value)}>
        <option value="">Choose a biller</option>
        {billers.data.map(item => <option key={item.biller_id} value={item.biller_id}>{item.name}</option>)}
      </select></label>)}
    {biller && <ActionForm key={id} label="Review bill payment" submit={form => {
      const amount = amountFrom(form);
      if (amount < biller.min_amount || amount > biller.max_amount) throw new Error("Enter an amount within the biller’s limits.");
      const account_id = Number(form.get("account"));
      const consumer_number = textField(form, "consumer");
      review({
        title: "Simulated bill payment", path: "/bills/pay", recipient: biller.name,
        source: accountLabel(accounts, account_id), amount, details: consumer_number,
        body: { account_id, biller_id: id, amount, consumer_number },
        challenge: { operation: "bill_pay", from_account_id: account_id, biller_id: id, amount },
      });
    }}>
      <AccountSelect accounts={accounts} label="Pay from" />
      <label>Customer identifier<input required name="consumer" minLength={4} maxLength={64} placeholder={biller.sample_consumer_id} /></label>
      <AmountField />
      <p className="bank-muted">Accepted amounts {formatPaise(biller.min_amount)} to {formatPaise(biller.max_amount)}.</p>
    </ActionForm>}
    <h2>Bill payments</h2>
    {!payments.data ? <LoadState error={payments.error} reload={payments.reload} /> :
      <ul className="bank-list">{payments.data.map(row => <li key={row.id}>
        <div><strong>{row.biller_name}</strong><p>{dateTime(row.created_at)}</p><p>BBPS {row.reference_number}</p></div>
        <div><strong>{formatPaise(row.amount)}</strong><p>{row.status}</p></div>
      </li>)}{!payments.data.length && <li>No bill payments yet.</li>}</ul>}
  </div>;
}

function External({ accounts, review }: WorkspaceProps) {
  const [code, setCode] = useState("");
  const [bank, setBank] = useState<IfscDetails>();
  const history = useBankData<ExternalTransferInfo[]>("/external-transfers");
  return <div className="bank-stack">
    <p className="bank-muted">Bank transfers move sandbox funds.</p>
    <ActionForm label="Look up branch" submit={async form => {
      const ifsc = textField(form, "code").toUpperCase();
      setBank(await apiRequest<IfscDetails>(`/external-banks/ifsc/${encodeURIComponent(ifsc)}`));
    }}>
      <label>IFSC<input name="code" value={code} onChange={event => { setCode(event.target.value.toUpperCase()); setBank(undefined); }}
        pattern="[A-Z]{4}0[A-Z0-9]{6}" autoCapitalize="characters" required maxLength={11} /></label>
    </ActionForm>
    {bank && <p><strong>{bank.bank_name}</strong><br />{bank.branch}, {bank.city}</p>}
    <ActionForm label="Review bank transfer" submit={form => {
      if (!bank) throw new Error("Look up the beneficiary’s IFSC to continue.");
      const from_account_id = Number(form.get("account"));
      const beneficiary_name = textField(form, "beneficiary");
      const account_number = textField(form, "number");
      const rail = textField(form, "rail");
      const amount = amountFrom(form);
      if (rail === "RTGS" && amount < RTGS_MIN) throw new Error(`RTGS requires at least ${formatPaise(RTGS_MIN)}.`);
      if (rail === "IMPS" && amount > IMPS_MAX) throw new Error(`IMPS supports up to ${formatPaise(IMPS_MAX)}.`);
      const description = textField(form, "description") || null;
      review({
        title: `Simulated ${rail} transfer`, path: "/external-transfers", amount,
        recipient: `${beneficiary_name} · •••• ${account_number.slice(-4)}`,
        source: accountLabel(accounts, from_account_id),
        details: [bank.bank_name, bank.branch, bank.ifsc, description].filter(Boolean).join(" · "),
        body: { from_account_id, beneficiary_name, account_number, ifsc: bank.ifsc, rail, amount, description },
        challenge: { operation: "external_transfer", from_account_id, ifsc: bank.ifsc, amount },
      });
    }}>
      <AccountSelect accounts={accounts} label="Pay from" />
      <label>Beneficiary name<input name="beneficiary" required maxLength={64} /></label>
      <label>Beneficiary account number<input name="number" required inputMode="numeric" pattern="[0-9]{9,18}" /></label>
      <label>Transfer method<select aria-label="Transfer method" name="rail">
        <option disabled={bank && !bank.imps_supported}>IMPS</option>
        <option disabled={bank && !bank.neft_supported}>NEFT</option>
        <option disabled={bank && !bank.rtgs_supported}>RTGS</option>
      </select></label>
      <p className="bank-muted">IMPS maximum {formatPaise(IMPS_MAX)} · RTGS minimum {formatPaise(RTGS_MIN)}</p>
      <AmountField />
      <label>Description<input name="description" maxLength={255} /></label>
    </ActionForm>
    <h2>Bank transfer history</h2>
    {!history.data ? <LoadState error={history.error} reload={history.reload} /> :
      <ul className="bank-list">{history.data.map(row => <li key={row.id}>
        <div><strong>{row.beneficiary_name}</strong><p>{row.bank_name} · {row.rail} · {row.status}</p><p>UTR {row.utr}</p></div>
        <div><strong>{formatPaise(row.amount)}</strong><p>{dateTime(row.created_at)}</p></div>
      </li>)}{!history.data.length && <li>No external transfers yet.</li>}</ul>}
  </div>;
}

function Requests({ accounts, review }: WorkspaceProps) {
  const [tab, setTab] = useState("payer");
  const [create, setCreate] = useState(false);
  const [pay, setPay] = useState<PaymentRequestInfo>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const requests = useBankData<PaymentRequestInfo[]>(`/payment-requests?role=${tab}`);
  async function respond(id: number, action: "decline" | "cancel") {
    if (busy || !window.confirm(action === "decline" ? "Decline this request?" : "Cancel this request?")) return;
    setBusy(true);
    try {
      await apiRequest(`/payment-requests/${id}/${action}`, { method: "POST" });
      setReason(action === "decline" ? "Request declined." : "Request cancelled.");
      notifyBankingChange();
    } catch (cause) { setReason(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <div className="bank-stack">
    <div className="bank-actions">
      <Button aria-pressed={tab === "payer"} variant={tab === "payer" ? "default" : "outline"} onClick={() => { setTab("payer"); setPay(undefined); }}>Incoming</Button>
      <Button aria-pressed={tab === "requester"} variant={tab === "requester" ? "default" : "outline"} onClick={() => { setTab("requester"); setPay(undefined); }}>Outgoing</Button>
      <Button variant="outline" onClick={() => setCreate(!create)}>{create ? "Dismiss form" : "Request money"}</Button>
    </div>
    {reason && <p role="status">{reason}</p>}
    {create && <ActionForm label="Send payment request" submit={async form => {
      await apiRequest("/payment-requests", { method: "POST", body: {
        requester_account_id: Number(form.get("account")), payer_username: textField(form, "payer"),
        amount: amountFrom(form), description: textField(form, "description") || null,
        expires_in_hours: Number(form.get("expires")),
      } });
      setCreate(false);
      setTab("requester");
      notifyBankingChange();
    }}>
      <AccountSelect accounts={accounts} label="Receive into" />
      <label>Payer username<input name="payer" required minLength={3} maxLength={255} autoCapitalize="none" /></label>
      <AmountField />
      <label>Description<input name="description" maxLength={255} /></label>
      <label>Expires after (hours)<input type="number" name="expires" required defaultValue="24" min={1} max={168} /></label>
    </ActionForm>}
    {pay && <ActionForm key={pay.id} label="Review request payment" submit={form => {
      const from_account_id = Number(form.get("account"));
      review({
        title: "Payment request", path: `/payment-requests/${pay.id}/pay`, recipient: pay.requester_username,
        source: accountLabel(accounts, from_account_id), amount: pay.amount, details: pay.description ?? undefined,
        body: { from_account_id }, challenge: { operation: "payment_request_pay", from_account_id, request_id: pay.id, amount: pay.amount },
      });
      setPay(undefined);
    }}>
      <p>{formatPaise(pay.amount)} requested by @{pay.requester_username}</p>
      <AccountSelect accounts={accounts} label="Pay from" />
    </ActionForm>}
    {!requests.data ? <LoadState error={requests.error} reload={requests.reload} /> :
      <ul className="bank-list">{requests.data.map(row => <li key={row.id}>
        <div><strong>@{tab === "payer" ? row.requester_username : row.payer_username}</strong>
          <p>{row.description}</p><p>{dateTime(row.created_at)}</p>
          {row.status === "pending" && <p>Expires {dateTime(row.expires_at)}</p>}
        </div>
        <div><strong>{formatPaise(row.amount)}</strong><p className="capitalize bank-status">{row.status}</p></div>
        {row.status === "pending" && Date.parse(row.expires_at) > Date.now() && <div className="bank-actions">
          {tab === "payer" && <Button onClick={() => setPay(row)}>Pay request</Button>}
          <Button variant="destructive" disabled={busy} onClick={() => respond(row.id, tab === "payer" ? "decline" : "cancel")}>{tab === "payer" ? "Decline" : "Cancel request"}</Button>
        </div>}
      </li>)}{!requests.data.length && <li>No {tab === "payer" ? "incoming" : "outgoing"} requests.</li>}</ul>}
  </div>;
}

function Mandates({ accounts, review }: WorkspaceProps) {
  const [create, setCreate] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const mandates = useBankData<MandateInfo[]>(`/mandates${filter ? `?status=${filter}` : ""}`);
  async function manage(id: number, action: "pause" | "resume" | "revoke") {
    if (busy || (action === "revoke" && !window.confirm("Revoke this mandate permanently?"))) return;
    setBusy(true);
    try {
      const updated = await apiRequest<MandateInfo>(`/mandates/${id}/${action}`, { method: "POST" });
      setMessage(`Mandate status: ${updated.status}.`);
      notifyBankingChange();
    } catch (cause) { setMessage(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <div className="bank-stack">
    <p className="bank-muted">Run a payment cycle manually when it becomes due in the sandbox.</p>
    <div className="bank-actions"><Button variant="outline" onClick={() => setCreate(!create)}>{create ? "Dismiss form" : "Create mandate"}</Button></div>
    {message && <p role="status">{message}</p>}
    {create && <ActionForm label="Create mandate" submit={async form => {
      const name = textField(form, "recipient");
      const recipient = await apiRequest<Recipient>(`/users/${encodeURIComponent(name)}/recipient`);
      const amount = amountFrom(form);
      const start = textField(form, "start");
      if (!window.confirm(`Schedule ${formatPaise(amount)} to @${recipient.username}?`)) return;
      await apiRequest("/mandates", { method: "POST", body: {
        from_account_id: Number(form.get("account")), to_account_id: recipient.account_id,
        payee_label: recipient.username, amount, frequency: textField(form, "frequency"),
        start_at: start ? new Date(start).toISOString() : undefined,
      } });
      setCreate(false);
      notifyBankingChange();
    }}>
      <AccountSelect accounts={accounts} label="Pay from" />
      <label>Recipient username<input name="recipient" required minLength={3} /></label>
      <AmountField />
      <label>Frequency<select aria-label="Frequency" name="frequency"><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="one_time">One time</option></select></label>
      <label>First cycle (optional)<input name="start" type="datetime-local" /></label>
    </ActionForm>}
    <label>Status<select aria-label="Mandate status" value={filter} onChange={e => setFilter(e.target.value)}>
      <option value="">All mandates</option><option>active</option><option>paused</option><option>revoked</option><option>completed</option>
    </select></label>
    {!mandates.data ? <LoadState error={mandates.error} reload={mandates.reload} /> :
      <ul className="bank-list">{mandates.data.map(row => <li key={row.id}>
        <div><strong>@{row.payee_label}</strong><p>{row.frequency.replace("_", " ")} · {row.status}</p>
          {row.status === "active" && <p>Next cycle {dateTime(row.next_run_at)}</p>}
          <p>{row.execution_count} completed{row.last_run_at && ` · Last ${dateTime(row.last_run_at)}`}</p>
        </div>
        <strong>{formatPaise(row.amount)}</strong>
        {["active", "paused"].includes(row.status) && <div className="bank-actions">
          {row.status === "active" && <Button disabled={Date.parse(row.next_run_at) > Date.now()} onClick={() => review({
            title: "Autopay cycle", path: `/mandates/${row.id}/execute`, recipient: row.payee_label,
            source: accountLabel(accounts, row.from_account_id), amount: row.amount, body: {},
            challenge: { operation: "mandate_execute", mandate_id: row.id, amount: row.amount },
          })}>Run cycle</Button>}
          <Button variant="outline" disabled={busy} onClick={() => manage(row.id, row.status === "active" ? "pause" : "resume")}>{row.status === "active" ? "Pause" : "Resume"}</Button>
          <Button variant="destructive" disabled={busy} onClick={() => manage(row.id, "revoke")}>Revoke</Button>
        </div>}
      </li>)}{!mandates.data.length && <li>No mandates found.</li>}</ul>}
  </div>;
}

function Transfers() {
  const [cursor, setCursor] = useState<number>();
  const [id, setId] = useState<number>();
  const history = useBankData<Page<TransferInfo>>(`/transfers?limit=15${cursor ? `&cursor=${cursor}` : ""}`);
  const detail = useBankData<TransferInfo>(id ? `/transfers/${id}` : null);
  if (id) return <div className="bank-stack">
    <Button variant="ghost" onClick={() => setId(undefined)}>Back to transfers</Button>
    {!detail.data ? <LoadState error={detail.error} reload={detail.reload} /> : <dl className="bank-details">
      <div><dt>Amount</dt><dd>{formatPaise(detail.data.amount)}</dd></div>
      <div><dt>Status</dt><dd>{detail.data.status}</dd></div>
      <div><dt>From account</dt><dd>#{detail.data.from_account_id}</dd></div>
      <div><dt>To account</dt><dd>#{detail.data.to_account_id}</dd></div>
      <div><dt>Reference</dt><dd>{detail.data.reference_number}</dd></div>
      <div><dt>Date</dt><dd>{dateTime(detail.data.created_at)}</dd></div>
      {detail.data.description && <div><dt>Description</dt><dd>{detail.data.description}</dd></div>}
    </dl>}
  </div>;
  return <div className="bank-stack">{!history.data ? <LoadState error={history.error} reload={history.reload} /> : <>
    <ul className="bank-list">{history.data.items.map(row => <li key={row.id}>
      <Button variant="ghost" onClick={() => setId(row.id)}>{row.description ?? "Kama transfer"}</Button>
      <div><strong>{formatPaise(row.amount)}</strong><p>{dateTime(row.created_at)}</p></div>
    </li>)}{!history.data.items.length && <li>No transfers to show.</li>}</ul>
    {history.data.next_cursor && <Button variant="outline" onClick={() => setCursor(history.data?.next_cursor ?? undefined)}>Older transfers</Button>}
    {cursor && <Button variant="ghost" onClick={() => setCursor(undefined)}>Latest transfers</Button>}
  </>}</div>;
}
