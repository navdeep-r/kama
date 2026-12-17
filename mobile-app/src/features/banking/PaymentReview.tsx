import { useEffect, useRef, useState, type FormEvent } from "react";
import { CircleAlert, CircleCheck } from "lucide-react";
import { apiRequest, ApiError, getApiBaseUrl, newIdempotencyKey } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { formatPaise } from "@/lib/money";
import { androidExport, exportOnAndroid } from "./export";
import { PinField, Screen, dateTime, errorText, notifyBankingChange } from "./controls";
import type { ChallengeCreate, ChallengeInfo, PinStatus } from "@/types/banking";

export interface Payment {
  title: string;
  path: string;
  recipient: string;
  source: string;
  amount: number;
  body: Record<string, unknown>;
  details?: string;
  challenge?: ChallengeCreate;
  receiptEntry?: boolean;
}

type Receipt = {
  id?: number;
  entry_id?: number;
  transfer_id?: number | null;
  reference_number?: string | null;
  utr?: string;
  created_at?: string;
  responded_at?: string | null;
  last_run_at?: string | null;
  status?: string;
};

interface Attempt { key: string; body: Record<string, unknown>; fingerprint: string }
const pending = new Map<string, Attempt>();

export function PaymentReview({ payment, back, done, activity }: {
  payment: Payment; back: () => void; done: () => void; activity?: (entry?: number) => void;
}) {
  const { user } = useAuth();
  const scope = `kama-pending:${getApiBaseUrl()}:${user?.username}`;
  const fingerprint = JSON.stringify([payment.path, payment.body]);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [pin, setPin] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState("");
  const [lockout, setLockout] = useState("");
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [receipt, pin]);
  const [uncertain, setUncertain] = useState(() => localStorage.getItem(scope) !== null);
  const attempt = pending.get(scope);
  const canReplay = attempt?.fingerprint === fingerprint;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || (uncertain && !canReplay)) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    setLockout("");
    let sent = false;
    const form = event.currentTarget;
    const enteredPin = new FormData(form).get("pin");
    form.reset();
    try {
      const existing = pending.get(scope);
      if (existing && existing.fingerprint !== fingerprint) {
        setUncertain(true);
        throw new Error("Another transaction is still awaiting confirmation. Check your activity first.");
      }
      if (!existing && localStorage.getItem(scope) !== null) {
        setUncertain(true);
        return;
      }
      let next = canReplay ? attempt : undefined;
      if (!next) {
        let body = payment.body;
        if (payment.challenge) {
          if (!enteredPin) {
            const status = await apiRequest<PinStatus>("/auth/transaction-pin");
            if (status.has_pin) {
              if (status.locked_until && new Date(status.locked_until).getTime() > Date.now()) {
                setLockout(`Try again after ${dateTime(status.locked_until)}.`);
                return;
              }
              setPin(true);
              return;
            }
          } else {
            const challenge = await apiRequest<ChallengeInfo>("/auth/challenges", { method: "POST", body: payment.challenge });
            await apiRequest<ChallengeInfo>(`/auth/challenges/${challenge.id}/verify`, {
              method: "POST", body: { pin: enteredPin },
            });
            body = { ...body, challenge_id: challenge.id };
          }
        }
        next = { key: newIdempotencyKey(), body, fingerprint };
      }
      const concurrent = pending.get(scope);
      if (concurrent && concurrent.fingerprint !== fingerprint) {
        setUncertain(true);
        return;
      }
      if (concurrent) next = concurrent;
      const confirmed = next;
      const send = async () => {
        const outstanding = localStorage.getItem(scope);
        if (outstanding && outstanding !== confirmed.key) {
          setUncertain(true);
          return;
        }
        // Persist only the retry key. The reviewed details and verified challenge
        // stay in memory, so a restart requires checking Activity.
        localStorage.setItem(scope, confirmed.key);
        pending.set(scope, confirmed);
        sent = true;
        const result = await apiRequest<Receipt>(payment.path, {
          method: "POST", body: confirmed.body, idempotencyKey: confirmed.key,
        });
        pending.delete(scope);
        localStorage.removeItem(scope);
        setUncertain(false);
        setReceipt(result);
        notifyBankingChange();
      };
      if (navigator.locks) await navigator.locks.request(scope, send);
      else await send();
    } catch (cause) {
      if (sent && (!(cause instanceof ApiError) || cause.status === 0 || cause.status === 401 || cause.status >= 500)) {
        setUncertain(true);
        notifyBankingChange();
      } else {
        if (sent) {
          pending.delete(scope);
          localStorage.removeItem(scope);
          setUncertain(false);
        }
        if (cause instanceof ApiError && (cause.status === 403 || cause.status === 423) && payment.challenge) {
          const status = await apiRequest<PinStatus>("/auth/transaction-pin").catch(() => null);
          if (status?.locked_until && new Date(status.locked_until).getTime() > Date.now()) {
            setLockout(`Try again after ${dateTime(status.locked_until)}.`);
          }
        }
      }
      setError(errorText(cause));
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  const reference = receipt?.utr || receipt?.reference_number || receipt?.transfer_id || receipt?.entry_id || receipt?.id;
  const timestamp = receipt?.last_run_at || receipt?.responded_at || receipt?.created_at;
  const receiptEntry = receipt?.entry_id ?? (payment.receiptEntry ? receipt?.id : undefined);
  const result = receipt && { amount: formatPaise(payment.amount), recipient: payment.recipient, reference, timestamp };
  const [shareError, setShareError] = useState("");

  async function shareReceipt() {
    if (!result) return;
    const text = [payment.title, result.amount, result.recipient, result.reference, result.timestamp].filter(Boolean).join("\n");
    try {
      if (androidExport) await exportOnAndroid(new Blob([text], { type: "text/plain" }), "kama-receipt.txt", true);
      else if (navigator.share) await navigator.share({ title: "Kama sandbox receipt", text });
      else {
        await navigator.clipboard.writeText(text);
        setShareError("Receipt copied.");
      }
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) setShareError(errorText(cause));
    }
  }

  const finish = () => {
    done();
    requestAnimationFrame(() => window.scrollTo(0, 0));
  };
  return <div data-payment-review><Screen title={result ? "Receipt" : pin && !uncertain ? "Authorise payment" : "Review transaction"} back={busy ? undefined : result ? finish : back}>
    {result ? <div className="bank-stack">
      <div className="bank-result"><CircleCheck aria-hidden /><h2>{payment.title} confirmed</h2><strong>{result.amount}</strong></div>
      <dl className="bank-details">
        <div><dt>Recipient</dt><dd>{result.recipient}</dd></div>
        {result.reference && <div><dt>Reference</dt><dd>{result.reference}</dd></div>}
        {result.timestamp && <div><dt>Time</dt><dd>{dateTime(result.timestamp)}</dd></div>}
      </dl>
      <Button onClick={shareReceipt}>{(androidExport || typeof navigator.share === "function") ? "Share receipt" : "Copy receipt"}</Button>
      {shareError && <p role="status">{shareError}</p>}
      {activity && <Button variant="outline" onClick={() => activity(receiptEntry)}>View {receiptEntry ? "transaction" : "activity"}</Button>}
      <Button variant="ghost" onClick={finish}>Done</Button>
    </div> : <form className="bank-stack" onSubmit={submit}>
      <div className="bank-result"><span>{payment.title}</span><strong>{formatPaise(payment.amount)}</strong></div>
      <dl className="bank-details">
        <div><dt>Recipient</dt><dd>{payment.recipient}</dd></div>
        <div><dt>Account</dt><dd>{payment.source}</dd></div>
        {payment.details && <div><dt>Details</dt><dd>{payment.details}</dd></div>}
      </dl>
      {uncertain && <div role="alert" className="bank-error">
        <CircleAlert aria-hidden /> The outcome is unconfirmed. Check your activity before starting another payment.
        {canReplay && <p>Retrying this submission uses its original payment key.</p>}
      </div>}
      {error && <p role="alert" className="bank-error">{error}</p>}
      {lockout && <p role="alert" className="bank-error">{lockout}</p>}
      {pin && !uncertain && <PinField />}
      {(!uncertain || canReplay) && <Button type="submit" disabled={busy}>
        {busy ? "Processing…" : uncertain ? "Retry same payment" : pin ? "Verify and confirm" : payment.challenge ? "Continue" : "Confirm transaction"}
      </Button>}
      {uncertain && activity && <Button type="button" variant="outline" onClick={() => activity()}>Check activity</Button>}
      {uncertain && !attempt && <Button type="button" variant="ghost" onClick={() => {
        if (window.confirm("Clear this warning only after checking the original transaction in your activity.")) {
          localStorage.removeItem(scope);
          setUncertain(false);
        }
      }}>I’ve checked the original transaction</Button>}
    </form>}
  </Screen></div>;
}
