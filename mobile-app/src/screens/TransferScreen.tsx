import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, BookmarkPlus, Search, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest, ApiError } from "@/lib/api";
import { formatPaise, parseRupeesToPaise } from "@/lib/money";
import { PaymentReview } from "@/features/banking/PaymentReview";
import type {
  AccountInfo,
  Preview,
  Recipient,
  SavedRecipient,
} from "@/types/api";

interface TransferScreenProps {
  onBack: () => void;
  onSuccess?: () => void;
}

/** Phase 1 Transfers (lookup -> preview -> idempotent post) + Phase 2 Saved Beneficiaries. */
export function TransferScreen({ onBack, onSuccess }: TransferScreenProps) {
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [beneficiaries, setBeneficiaries] = useState<SavedRecipient[]>([]);
  const [fromAccountId, setFromAccountId] = useState<number | null>(null);

  const [lookupUsername, setLookupUsername] = useState("");
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [amountInput, setAmountInput] = useState("");
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);

  const [saveNickname, setSaveNickname] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadInitial = useCallback(async () => {
    setIsLoading(true);
    try {
      const [accs, bens] = await Promise.all([
        apiRequest<AccountInfo[]>("/accounts"),
        apiRequest<SavedRecipient[]>("/beneficiaries"),
      ]);
      const active = accs.filter((a) => a.status === "active");
      setAccounts(active);
      if (active.length > 0) setFromAccountId(active[0].id);
      setBeneficiaries(bens);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load transfer data."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  async function handleLookup(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPreview(null);
    const uname = lookupUsername.trim();
    if (!uname) {
      setError("Enter a recipient username.");
      return;
    }
    setIsBusy(true);
    try {
      const res = await apiRequest<Recipient>(
        `/users/${encodeURIComponent(uname)}/recipient`
      );
      setRecipient(res);
    } catch (err) {
      setRecipient(null);
      setError(
        err instanceof ApiError ? err.message : "Recipient lookup failed."
      );
    } finally {
      setIsBusy(false);
    }
  }

  async function handlePreview(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!fromAccountId || !recipient) {
      setError("Select your account and a recipient.");
      return;
    }
    const paise = parseRupeesToPaise(amountInput);
    if (!paise) {
      setError("Enter a valid INR amount.");
      return;
    }
    setIsBusy(true);
    try {
      const res = await apiRequest<Preview>("/transfers/preview", {
        method: "POST",
        body: {
          from_account_id: fromAccountId,
          to_account_id: recipient.account_id,
          amount: paise,
          description: description.trim() || null,
        },
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Preview failed.");
    } finally {
      setIsBusy(false);
    }
  }

  async function handleSaveBeneficiary() {
    if (!recipient || !saveNickname.trim()) return;
    setError(null);
    try {
      await apiRequest<SavedRecipient>("/beneficiaries", {
        method: "POST",
        body: {
          recipient_account_id: recipient.account_id,
          username: recipient.username,
          nickname: saveNickname.trim(),
        },
      });
      setSaveNickname("");
      const bens = await apiRequest<SavedRecipient[]>("/beneficiaries");
      setBeneficiaries(bens);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not save beneficiary."
      );
    }
  }

  async function handleDeleteBeneficiary(id: number) {
    if (!window.confirm("Remove this saved recipient?")) return;
    setError(null);
    try {
      await apiRequest<void>(`/beneficiaries/${id}`, { method: "DELETE" });
      setBeneficiaries((prev) => prev.filter((b) => b.id !== id));
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not remove beneficiary."
      );
    }
  }

  if (preview && fromAccountId) {
    const source = accounts.find(account => account.id === fromAccountId);
    const body = { from_account_id: fromAccountId, to_account_id: preview.account_id,
      amount: preview.amount, description: description.trim() || null };
    return <PaymentReview payment={{
      title: "Kama transfer", path: "/transfers", recipient: `@${preview.username}`,
      source: source?.nickname || "Kama INR", amount: preview.amount,
      details: body.description ?? undefined, body,
      challenge: { operation: "transfer", from_account_id: fromAccountId, to_account_id: preview.account_id, amount: preview.amount },
    }} back={() => setPreview(null)} done={onBack} activity={onSuccess ? () => onSuccess() : undefined} />;
  }
  return (
    <div className="flex min-h-full flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-background/95 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 backdrop-blur-sm">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onBack}
          aria-label="Back"
          className="size-11 rounded-full active:scale-[0.96]"
        >
          <ArrowLeft className="size-5" />
        </Button>
        <div>
          <h1 className="text-base font-semibold tracking-tight">Send Money</h1>
          <p className="text-xs text-muted-foreground">
            Idempotent INR transfer
          </p>
        </div>
      </header>

      <main className="flex-1 space-y-4 px-4 py-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {error && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive">
            {error}
          </div>
        )}

        {isLoading ? (
          <Card className="border-border bg-card">
            <CardContent className="p-5 text-center text-xs text-muted-foreground">
              Loading accounts...
            </CardContent>
          </Card>
        ) : accounts.length === 0 ? (
          <Card className="border-border bg-card">
            <CardContent className="p-5 text-center text-xs text-muted-foreground">
              Open an active INR account first before sending a transfer.
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Saved Beneficiaries */}
            {beneficiaries.length > 0 && (
              <section className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  Saved Recipients
                </p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {beneficiaries.map((b) => (
                    <div
                      key={b.id}
                      className="flex shrink-0 items-center gap-1 rounded-xl border border-border bg-card pr-1"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setRecipient({
                            account_id: b.recipient_account_id,
                            username: b.username,
                            currency: "INR",
                          });
                          setPreview(null);
                          setError(null);
                        }}
                        className="px-3 py-2 text-left"
                      >
                        <p className="text-xs font-semibold">{b.nickname}</p>
                        <p className="text-[11px] text-muted-foreground">
                          @{b.username} · {b.masked_account_number}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBeneficiary(b.id)}
                        aria-label={`Remove ${b.nickname}`}
                        className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Find Recipient */}
            <Card className="border-border bg-card">
              <CardContent className="space-y-3">
                <form onSubmit={handleLookup} className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                    <Input
                      value={lookupUsername}
                      onChange={(e) => setLookupUsername(e.target.value)}
                      placeholder="Recipient username"
                      autoCapitalize="none"
                      className="h-11 bg-background pl-9"
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={isBusy}
                    className="h-11 rounded-xl px-4 text-xs font-semibold"
                  >
                    Find
                  </Button>
                </form>

                {recipient && (
                  <div className="space-y-2.5 rounded-xl border border-primary/30 bg-primary/5 p-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-semibold">
                          @{recipient.username}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Account #{recipient.account_id} · {recipient.currency}
                        </p>
                      </div>
                      <Badge>Verified</Badge>
                    </div>
                    <div className="flex gap-2">
                      <Input
                        value={saveNickname}
                        onChange={(e) => setSaveNickname(e.target.value)}
                        placeholder="Save nickname (e.g. Sister)"
                        className="h-9 bg-background text-xs"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleSaveBeneficiary}
                        className="h-9 gap-1 text-xs"
                      >
                        <BookmarkPlus className="size-3.5" />
                        Save
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Amount & Preview */}
            {recipient && (
              <Card className="border-border bg-card">
                <CardContent>
                  <form onSubmit={handlePreview} className="space-y-3.5">
                    <div className="space-y-1.5">
                      <Label className="text-xs">From Account</Label>
                      <div className="space-y-1.5">
                        {accounts.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => setFromAccountId(a.id)}
                            className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-xs ${
                              fromAccountId === a.id
                                ? "border-primary bg-accent font-semibold"
                                : "border-border bg-background"
                            }`}
                          >
                            <span>{a.nickname || "Primary INR"}</span>
                            <span>{formatPaise(a.balance)}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="tx-amount" className="text-xs">
                        Amount (₹)
                      </Label>
                      <Input
                        id="tx-amount"
                        inputMode="decimal"
                        value={amountInput}
                        onChange={(e) => {
                          setAmountInput(e.target.value);
                          setPreview(null);
                        }}
                        placeholder="200.00"
                        className="h-11 bg-background text-base font-semibold"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="tx-desc" className="text-xs">
                        Note (optional)
                      </Label>
                      <Input
                        id="tx-desc"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="Milk supply settlement"
                        className="h-11 bg-background"
                      />
                    </div>

                      <Button
                        type="submit"
                        disabled={isBusy}
                        className="h-11 w-full rounded-xl bg-primary font-semibold text-primary-foreground"
                      >
                        {isBusy ? "Validating..." : "Preview Transfer"}
                      </Button>

                  </form>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </main>
    </div>
  );
}
