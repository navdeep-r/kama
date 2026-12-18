import { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  RefreshCw,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Screen } from "@/features/banking/controls";
import { formatPaise, formatShortDate } from "@/lib/money";
import { TransactionDetailSheet } from "./TransactionDetailSheet";
import type { CircularFlowCase, IncomeTransactionItem } from "./types";
import { formatMonthLabel, shiftMonth, useIncomeGraph } from "./useIncomeGraph";

interface IncomeGraphScreenProps {
  onBack?: () => void;
  onDataChanged?: () => void;
}

/** Real mobile Income Graph with Earnings, Other movement, Review & circular-flow inspection. */
export function IncomeGraphScreen({ onBack, onDataChanged }: IncomeGraphScreenProps) {
  const {
    month,
    setMonth,
    graph,
    isLoading,
    error,
    refresh,
    selectedId,
    detail,
    isDetailLoading,
    detailError,
    isSavingCorrection,
    selectTransaction,
    closeDetail,
    submitCorrection,
  } = useIncomeGraph();

  const [selectedFlow, setSelectedFlow] = useState<CircularFlowCase | null>(null);

  const s = graph?.summary;

  return (
    <Screen title="Income Graph" back={onBack}>
      <div className="space-y-4">
        {/* Month Picker */}
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-card px-3 py-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setMonth(shiftMonth(month, -1))}
            aria-label="Previous month"
            className="size-11 rounded-xl"
          >
            <ChevronLeft className="size-5" />
          </Button>
          <div className="text-center">
            <p className="text-sm font-semibold text-foreground">{formatMonthLabel(month)}</p>
            <p className="text-[11px] text-muted-foreground">India Standard Time</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setMonth(shiftMonth(month, 1))}
            aria-label="Next month"
            className="size-11 rounded-xl"
          >
            <ChevronRight className="size-5" />
          </Button>
        </div>

        {error && (
          <Alert variant="destructive" className="rounded-xl border-destructive/30 bg-destructive/10">
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>{error}</span>
              <Button variant="outline" size="sm" onClick={() => void refresh()} className="h-9 rounded-lg">
                <RefreshCw className="mr-1 size-3.5" />
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {isLoading && !graph ? (
          <Card className="border-border bg-card">
            <CardContent className="py-10 text-center text-xs text-muted-foreground">
              Calculating monthly income graph...
            </CardContent>
          </Card>
        ) : graph && s ? (
          <>
            {(s.partial_evidence_coverage || s.missing_cost_coverage) && (
              <div className="flex flex-wrap gap-1.5">
                {s.partial_evidence_coverage && (
                  <Badge variant="outline" className="text-[11px]">
                    Partial evidence ({formatPaise(s.unsupported_earnings)} notification-only)
                  </Badge>
                )}
                {s.missing_cost_coverage && (
                  <Badge variant="secondary" className="text-[11px]">
                    No business costs recorded
                  </Badge>
                )}
              </div>
            )}

            <Tabs defaultValue="earnings" className="space-y-3">
              <TabsList className="grid h-11 w-full grid-cols-3 rounded-xl bg-muted p-1">
                <TabsTrigger value="earnings" className="rounded-lg text-xs">
                  Earnings
                </TabsTrigger>
                <TabsTrigger value="other" className="rounded-lg text-xs">
                  Other
                </TabsTrigger>
                <TabsTrigger value="review" className="rounded-lg text-xs">
                  Review {s.review_ids.length > 0 ? `(${s.review_ids.length})` : ""}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="earnings" className="space-y-3">
                {s.gross_earnings_ids.length === 0 ? (
                  <Card>
                    <CardContent className="p-4 text-sm text-muted-foreground">
                      The available records do not establish earned income for this month. Other movements and items to review are listed in their tabs.
                    </CardContent>
                  </Card>
                ) : (
                <Card className="bg-linear-to-br from-navy to-teal py-1 text-white">
                  <CardContent className="grid grid-cols-2 gap-3 p-4">
                    <div>
                      <p className="text-[11px] text-white/75">Gross Earnings</p>
                      <p className="mt-0.5 text-lg font-medium text-white tabular-nums">
                        {formatPaise(s.gross_earnings)}
                      </p>
                      <p className="text-[11px] text-lime">
                        Supported: {formatPaise(s.supported_earnings)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-white/75">Estimated Net</p>
                      <p className="mt-0.5 text-lg font-medium text-lime tabular-nums">
                        {formatPaise(s.estimated_net_earnings)}
                      </p>
                      <p className="text-[11px] text-white/75">
                        Costs: {formatPaise(s.business_costs)}
                      </p>
                    </div>
                  </CardContent>
                </Card>
                )}

                {graph.earnings_view.sources.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-muted-foreground">Earning sources</p>
                    {graph.earnings_view.sources.map((src) => (
                      <Card key={src.key} className="border-border bg-card">
                        <CardContent className="flex items-center justify-between gap-2 p-3">
                          <div>
                            <p className="text-sm font-medium text-foreground">{src.label}</p>
                            <p className="text-[11px] text-muted-foreground">
                              {src.transaction_count} payment(s) · Supported{" "}
                              {formatPaise(src.supported_amount)}
                            </p>
                          </div>
                          <span className="text-sm font-bold text-primary tabular-nums">
                            {formatPaise(src.amount)}
                          </span>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}

                <TxList
                  title="Earnings & business costs"
                  emptyText="No earned income or documented business costs for this month."
                  items={graph.earnings_view.transactions}
                  onSelect={(id) => void selectTransaction(id)}
                />
              </TabsContent>

              <TabsContent value="other" className="space-y-3">
                <Card className="border-border bg-card">
                  <CardContent className="grid grid-cols-2 gap-3 p-4">
                    <div>
                      <p className="text-[11px] text-muted-foreground">Other Inflows</p>
                      <p className="mt-0.5 text-base font-bold text-foreground tabular-nums">
                        {formatPaise(graph.other_movement_view.total_other_movement)}
                      </p>
                      <p className="text-[11px] text-muted-foreground">Excluded from earnings</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-muted-foreground">Transfer Pair Offset</p>
                      <p className="mt-0.5 text-base font-bold text-foreground tabular-nums">
                        {formatPaise(graph.other_movement_view.transfer_pair_offset)}
                      </p>
                    </div>
                  </CardContent>
                </Card>

                <TxList
                  title="Loans, transfers, repayments & deposits"
                  emptyText="No non-earning money movement recorded this month."
                  items={graph.other_movement_view.transactions}
                  onSelect={(id) => void selectTransaction(id)}
                />
              </TabsContent>

              <TabsContent value="review" className="space-y-3">
                <Card className="border-border bg-card">
                  <CardContent className="flex items-center justify-between p-4">
                    <div>
                      <p className="text-[11px] text-muted-foreground">Excluded for review</p>
                      <p className="mt-0.5 text-base font-bold text-destructive tabular-nums">
                        {formatPaise(graph.review_view.review_total)}
                      </p>
                    </div>
                    <AlertTriangle className="size-5 text-destructive" />
                  </CardContent>
                </Card>

                {graph.review_view.circular_flows.map((cf) => (
                  <Card key={cf.case_id} className="border-border bg-card">
                    <CardContent className="space-y-2 p-3.5">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedFlow(selectedFlow?.case_id === cf.case_id ? null : cf)
                        }
                        className="flex w-full items-center justify-between gap-2 text-left"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <GitBranch className="size-4 text-primary" />
                            <Badge variant={cf.status === "incomplete_trail" ? "outline" : "destructive"} className="text-[10px]">
                              {cf.status === "incomplete_trail" ? "Incomplete trail" : "Possible circular flow"}
                            </Badge>
                          </div>
                          <p className="mt-1 truncate text-xs font-medium text-foreground">
                            {cf.path_nodes.join(" → ")}
                          </p>
                        </div>
                        <span className="shrink-0 text-sm font-bold tabular-nums">
                          {formatPaise(cf.amount)}
                        </span>
                      </button>

                      {selectedFlow?.case_id === cf.case_id && (
                        <div className="space-y-2 border-t border-border pt-2">
                          {cf.legs.map((leg, i) => (
                            <div
                              key={`${cf.case_id}-${i}`}
                              className="rounded-xl border border-border bg-background px-3 py-2 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="flex items-center gap-1 font-medium">
                                  {leg.from_label} <ArrowRight className="size-3" /> {leg.to_label}
                                </span>
                                <span className="font-semibold tabular-nums">{formatPaise(leg.amount)}</span>
                              </div>
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                {leg.is_missing_leg ? "Missing intermediary evidence" : `${leg.source || "record"}${leg.masked_reference ? ` · ${leg.masked_reference}` : ""}`} · {leg.reason}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}

                <TxList
                  title="Items needing confirmation"
                  emptyText="No items awaiting review in this month."
                  items={graph.review_view.transactions}
                  onSelect={(id) => void selectTransaction(id)}
                />
              </TabsContent>
            </Tabs>
          </>
        ) : null}
      </div>

      <TransactionDetailSheet
        open={selectedId !== null}
        onOpenChange={(open) => {
          if (!open) closeDetail();
        }}
        detail={detail}
        isLoading={isDetailLoading}
        error={detailError}
        isSaving={isSavingCorrection}
        onSaveCorrection={async (txId, payload) => {
          await submitCorrection(txId, payload);
          onDataChanged?.();
        }}
      />
    </Screen>
  );
}

function TxList({
  title,
  emptyText,
  items,
  onSelect,
}: {
  title: string;
  emptyText: string;
  items: IncomeTransactionItem[];
  onSelect: (id: number) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-muted-foreground">{title}</p>
      {items.length === 0 ? (
        <Card className="border-border bg-card">
          <CardContent className="py-5 text-center text-xs text-muted-foreground">
            {emptyText}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-1.5">
          {items.map((tx) => (
            <button
              key={tx.id}
              type="button"
              onClick={() => onSelect(tx.id)}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-left text-xs active:scale-[0.98]"
            >
              <div className="min-w-0">
                <p className="truncate font-semibold text-foreground">
                  {tx.earning_source_label || tx.purpose.replace("_", " ")}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {formatShortDate(tx.transaction_at)} · {tx.evidence_status.replace("_", " ")}
                </p>
              </div>
              <span
                className={`shrink-0 font-bold tabular-nums ${
                  tx.direction === "credit" ? "text-primary" : "text-foreground"
                }`}
              >
                {tx.direction === "credit" ? "+" : "-"}
                {formatPaise(tx.amount)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
