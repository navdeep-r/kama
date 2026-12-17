import { useState } from "react";
import { CreditCard, Snowflake, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/api";
import { formatPaise } from "@/lib/money";
import type { AccountInfo } from "@/types/api";
import type { CardInfo } from "@/types/banking";
import { AccountSelect, ActionForm, AmountField, LoadState, Screen, accountLabel, amountFrom, errorText, notifyBankingChange, textField, useBankData } from "./controls";
import { PaymentReview, type Payment } from "./PaymentReview";

export function CardsScreen({ activity }: { activity: (entry?: number) => void }) {
  const cards = useBankData<CardInfo[]>("/cards");
  const accounts = useBankData<AccountInfo[]>("/accounts");
  const [mode, setMode] = useState<"issue" | "limits" | "purchase">();
  const [selected, setSelected] = useState<number>();
  const [payment, setPayment] = useState<Payment>();
  const [status, setStatus] = useState("");
  const [working, setWorking] = useState(false);
  const card = cards.data?.find(item => item.id === selected);
  const active = (accounts.data ?? []).filter(a => a.status === "active");

  async function manage(item: CardInfo, action: string) {
    if (working || !window.confirm(`${action[0].toUpperCase() + action.slice(1)} ${item.label}?${action === "close" ? " This is permanent." : ""}`)) return;
    setWorking(true);
    setStatus("");
    try {
      const updated = await apiRequest<CardInfo>(`/cards/${item.id}/${action}`, { method: "POST" });
      notifyBankingChange();
      setStatus(`${updated.label} is ${updated.status}.`);
    } catch (error) { setStatus(errorText(error)); }
    finally { setWorking(false); }
  }

  if (payment) return <PaymentReview payment={payment} back={() => setPayment(undefined)}
    done={() => { setPayment(undefined); setMode(undefined); }} activity={activity} />;
  return <Screen title="Virtual cards" back={mode ? () => setMode(undefined) : undefined}>
    <div className="bank-stack">
      <p className="bank-muted">Kama cards work for simulated purchases inside the sandbox.</p>
      {status && <p role="status">{status}</p>}
      {!cards.data || !accounts.data ? <LoadState error={cards.error ?? accounts.error} reload={() => { cards.reload(); accounts.reload(); }} /> :
        mode === "issue" ? <ActionForm label="Issue virtual card" submit={async form => {
          await apiRequest<CardInfo>("/cards", { method: "POST", body: {
            account_id: Number(form.get("account")), label: textField(form, "label"), network: textField(form, "network"),
          } });
          setMode(undefined);
          notifyBankingChange();
        }}>
          <AccountSelect accounts={active} />
          <label>Card name<input name="label" required maxLength={64} /></label>
          <label>Network<select aria-label="Network" name="network"><option>VISA</option><option value="MASTERCARD">Mastercard</option><option value="RUPAY">RuPay</option></select></label>
        </ActionForm> : mode === "limits" && card ? <ActionForm label="Review and save limits" submit={async form => {
          const per_tx_limit = amountFrom(form, "per");
          const daily_limit = amountFrom(form, "daily");
          if (daily_limit < per_tx_limit) throw new Error("Daily limit must be at least the per-purchase limit.");
          if (!window.confirm(`Set the purchase limit to ${formatPaise(per_tx_limit)} and the daily limit to ${formatPaise(daily_limit)}?`)) return;
          await apiRequest(`/cards/${card.id}/limits`, { method: "PATCH", body: { per_tx_limit, daily_limit } });
          setMode(undefined);
          notifyBankingChange();
        }}>
          <AmountField name="per" label="Per-purchase limit (₹)" value={card.per_tx_limit} />
          <AmountField name="daily" label="Daily limit (₹)" value={card.daily_limit} />
        </ActionForm> : mode === "purchase" && card ? <ActionForm label="Review purchase" submit={form => {
          const amount = amountFrom(form);
          const merchant = textField(form, "merchant");
          if (amount > card.per_tx_limit) throw new Error("Amount exceeds the per-purchase card limit.");
          setPayment({
            path: `/cards/${card.id}/purchases`, title: "Simulated card purchase",
            recipient: merchant, source: accountLabel(active, card.account_id), details: `${card.network} •••• ${card.last4}`,
            amount, body: { merchant, amount }, receiptEntry: true,
            challenge: { operation: "card_purchase", card_id: card.id, amount },
          });
        }}>
          <label>Merchant<input required name="merchant" maxLength={120} /></label>
          <AmountField />
        </ActionForm> : <>
          {cards.data.length === 0 && <p className="bank-muted">You haven’t issued a virtual card.</p>}
          {cards.data.map(item => <article className="bank-stack" key={item.id}>
            <div className="kama-card-art" data-card-status={item.status}>
              <div><span>Kama</span><span>{item.network}</span></div>
              <CreditCard aria-hidden />
              <strong>•••• {item.last4}</strong>
              <div><span>{item.label}</span><span>{String(item.expiry_month).padStart(2, "0")}/{String(item.expiry_year).slice(-2)}</span></div>
              <span className="capitalize">{item.status === "frozen" && <Snowflake aria-hidden size={16} />} {item.status}</span>
            </div>
            <dl className="bank-details">
              <div><dt>Per purchase</dt><dd>{formatPaise(item.per_tx_limit)}</dd></div>
              <div><dt>Daily limit</dt><dd>{formatPaise(item.daily_limit)}</dd></div>
            </dl>
            {item.status !== "closed" && <div className="bank-actions">
              {item.status === "active" && <Button onClick={() => { setSelected(item.id); setMode("purchase"); }}>Simulate purchase</Button>}
              <Button variant="outline" disabled={working} onClick={() => manage(item, item.status === "frozen" ? "unfreeze" : "freeze")}>{item.status === "frozen" ? "Unfreeze" : "Freeze"}</Button>
              <Button variant="outline" onClick={() => { setSelected(item.id); setMode("limits"); }}>Edit limits</Button>
              <Button variant="destructive" disabled={working} onClick={() => manage(item, "close")}>Close card</Button>
            </div>}
          </article>)}
          <Button variant={cards.data.length ? "outline" : "default"} onClick={() => setMode("issue")} disabled={!active.length}><Wallet /> Issue virtual card</Button>
        </>}
    </div>
  </Screen>;
}
