import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { formatPaise, parseRupeesToPaise } from "@/lib/money";
import type { AccountInfo } from "@/types/api";

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export function useBankData<T>(path: string | null) {
  const [state, setState] = useState<{ path: string; value?: T; error?: string }>();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(n => n + 1), []);
  useEffect(() => {
    if (!path) return;
    let active = true;
    apiRequest<T>(path).then(
      value => { if (active) setState({ path, value }); },
      error => { if (active) setState({ path, error: errorText(error) }); },
    );
    return () => { active = false; };
  }, [path, version]);
  useEffect(() => {
    function onVisible() { if (document.visibilityState === "visible") reload(); }
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("kama:banking-changed", reload);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("kama:banking-changed", reload);
    };
  }, [reload]);
  const current = state?.path === path ? state : undefined;
  return { data: current?.value, error: current?.error, reload };
}

export function notifyBankingChange() {
  window.dispatchEvent(new Event("kama:banking-changed"));
}

export function Screen({ title, children, back }: { title: string; children: ReactNode; back?: () => void }) {
  return <section className="bank-screen">
    <header>
      {back && <Button variant="ghost" size="icon" onClick={back} aria-label="Back"><ArrowLeft /></Button>}
      <h1>{title}</h1>
    </header>
    <div className="bank-content">{children}</div>
  </section>;
}

export function LoadState({ error, reload }: { error?: string; reload: () => void }) {
  return error
    ? <div role="alert" className="bank-error">{error} <Button variant="outline" onClick={reload}>Retry</Button></div>
    : <div className="bank-loading" role="status" aria-label="Loading"><i /><i /><i /></div>;
}

export function AccountSelect({ accounts, name = "account", label = "Account" }: {
  accounts: AccountInfo[]; name?: string; label?: string;
}) {
  return <label>{label}<select required aria-label={label} name={name} defaultValue={accounts[0]?.id ?? ""}>
    {!accounts.length && <option value="">No active accounts</option>}
    {accounts.map(a => <option key={a.id} value={a.id}>
      {a.nickname || "Kama INR"} · {a.account_number.slice(-4)}
    </option>)}
  </select></label>;
}

export function AmountField({ label = "Amount (₹)", name = "amount", value }: {
  label?: string; name?: string; value?: number | null;
}) {
  return <label>{label}<input name={name} inputMode="decimal" placeholder="0.00" required
    defaultValue={value == null ? undefined : formatPaise(value).replace(/[₹,]/g, "")} /></label>;
}

export function PinField({ label = "Transaction PIN", name = "pin" }: { label?: string; name?: string }) {
  return <label>{label}<input type="password" name={name} inputMode="numeric" autoComplete="off"
    placeholder="4–6 digits" pattern="[0-9]{4,6}" maxLength={6} required /></label>;
}

export function amountFrom(form: FormData, name = "amount") {
  const amount = parseRupeesToPaise(String(form.get(name) ?? ""));
  if (amount === null) throw new Error("Enter a positive amount with up to two decimal places.");
  return amount;
}

export function dateTime(value: string) {
  return new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export function ActionForm({ children, submit, label }: {
  children: ReactNode; submit: (form: FormData) => Promise<void> | void; label: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  return <form className="bank-stack" onSubmit={async event => {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    const form = event.currentTarget;
    const data = new FormData(form);
    form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = ""; });
    try { await submit(data); }
    catch (cause) { setError(errorText(cause)); }
    finally { submitting.current = false; setBusy(false); }
  }}>
    {children}
    {error && <p role="alert" className="bank-error">{error}</p>}
    <Button type="submit" disabled={busy}>{busy ? "Please wait…" : label}</Button>
  </form>;
}

export function textField(form: FormData, key: string) {
  return String(form.get(key) ?? "").trim();
}

export function accountLabel(accounts: AccountInfo[], id: number) {
  const account = accounts.find(item => item.id === id);
  return account ? `${account.nickname || "Kama INR"} · •••• ${account.account_number.slice(-4)}` : `Account #${id}`;
}
