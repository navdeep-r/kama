import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  AudioWaveform,
  BookmarkCheck,
  Database,
  Loader2,
  Mic,
  MicOff,
  MoreVertical,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  correctIncomeTransaction,
  fetchIncomeTransactionDetail,
} from "@/features/income-graph/api";
import { TransactionDetailSheet } from "@/features/income-graph/TransactionDetailSheet";
import type {
  CorrectionPayload,
  IncomeTransactionDetail,
} from "@/features/income-graph/types";
import { formatPaise, formatShortDate } from "@/lib/money";
import { AayVoiceSheet } from "./AayVoiceSheet";
import { AssistantBlocks } from "./AssistantBlocks";
import { ConnectedDataSheet } from "./ConnectedDataSheet";
import { FinMemorySheet } from "./FinMemorySheet";
import type { AssistantMessage, SourceLink } from "./types";
import { useAskKama } from "./useAskKama";

interface AskKamaScreenProps {
  onBack: () => void;
  onOpenBankEntry: (entryId: number) => void;
  onOpenIncomeGraph?: () => void;
  onOpenSmsImport?: () => void;
}

const QUICK_QUESTIONS = [
  "Where did my money go this month?",
  "How much did I earn this month?",
  "What was my cash flow this month?",
  "What income would I need for a ₹1 crore loan?",
  "Show my latest five payments",
];

export function AskKamaScreen({
  onBack,
  onOpenBankEntry,
  onOpenIncomeGraph,
  onOpenSmsImport,
}: AskKamaScreenProps) {
  const {
    messages,
    preferences,
    isLoading,
    isSending,
    isSavingPrefs,
    error,
    draft,
    setDraft,
    voiceCaps,
    listeningPhase,
    voiceLevel,
    partialTranscript,
    voiceError,
    voiceNotice,
    speakingMessageId,
    isMuted,
    voiceSheetOpen,
    setVoiceSheetOpen,
    lastAssistantMessage,
    dismissedSuggestions,
    syncSnapshot,
    gpayStatus,
    legacyGpayCount,
    refreshSyncStatus,
    reload,
    sendMessage,
    retryFailedTurn,
    clearHistory,
    savePreferences,
    clearPreferences,
    acceptMemorySuggestion,
    dismissMemorySuggestion,
    startMic,
    stopMic,
    cancelMic,
    playReply,
    stopPlayback,
    toggleMute,
  } = useAskKama();

  const [prefsOpen, setPrefsOpen] = useState(false);
  const [dataOpen, setDataOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [incomeDetailId, setIncomeDetailId] = useState<number | null>(null);
  const [incomeDetail, setIncomeDetail] =
    useState<IncomeTransactionDetail | null>(null);
  const [isIncomeDetailLoading, setIsIncomeDetailLoading] = useState(false);
  const [incomeDetailError, setIncomeDetailError] = useState<string | null>(
    null
  );
  const [isSavingCorrection, setIsSavingCorrection] = useState(false);

  const threadRef = useRef<HTMLElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevMsgCountRef = useRef(0);

  function handleThreadScroll() {
    const el = threadRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottomRef.current = dist < 120;
    sessionStorage.setItem("kama_ask_scroll", String(el.scrollTop));
  }

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    if (prevMsgCountRef.current === 0 && messages.length > 0) {
      const saved = Number(sessionStorage.getItem("kama_ask_scroll") || "0");
      if (saved > 0) {
        el.scrollTop = saved;
      } else {
        el.scrollTop = el.scrollHeight;
      }
    } else if (messages.length > prevMsgCountRef.current && nearBottomRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
    prevMsgCountRef.current = messages.length;
  }, [messages.length]);

  async function handleOpenSource(link: SourceLink) {
    if (link.kind === "bank_entry") {
      onOpenBankEntry(link.target_id);
      return;
    }
    setIncomeDetailId(link.target_id);
    setIncomeDetail(null);
    setIncomeDetailError(null);
    setIsIncomeDetailLoading(true);
    try {
      const detail = await fetchIncomeTransactionDetail(link.target_id);
      setIncomeDetail(detail);
    } catch (err) {
      setIncomeDetailError(
        err instanceof Error
          ? err.message
          : "Unable to load income transaction details."
      );
    } finally {
      setIsIncomeDetailLoading(false);
    }
  }

  function handleOpenSourceId(sourceId: string) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const found = messages[i].source_links?.find((l) => l.id === sourceId);
      if (found) {
        void handleOpenSource(found);
        return;
      }
    }
  }

  async function handleSaveCorrection(
    txId: number,
    payload: CorrectionPayload
  ) {
    setIsSavingCorrection(true);
    try {
      const updated = await correctIncomeTransaction(txId, payload);
      setIncomeDetail(updated);
    } finally {
      setIsSavingCorrection(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void sendMessage();
  }

  function handleTextareaKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  }

  const hasSavedPrefs = Boolean(
    preferences.occupation ||
      preferences.financial_goal ||
      preferences.preferred_language
  );
  const syncAttentionCount =
    syncSnapshot.pendingCount + syncSnapshot.failedCount + legacyGpayCount;

  return (
    <div className="flex h-dvh flex-col overflow-x-hidden bg-background text-foreground">
      {/* Compact Header */}
      <header className="kama-bar sticky top-0 z-20 flex items-center justify-between gap-1.5 border-b border-border bg-background/95 px-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onBack}
            aria-label="Back to Home"
            className="size-11 shrink-0 rounded-full active:scale-[0.96]"
          >
            <ArrowLeft className="size-5" />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-base font-bold tracking-tight">
              Ask Kama
            </h1>
            <p className="truncate text-[11px] text-muted-foreground">
              Voice and text
            </p>
          </div>
        </div>

        <div className="relative flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDataOpen(true)}
            aria-label="Connected data sources"
            className="h-11 gap-1.5 rounded-full px-2.5 text-xs"
          >
            <Database className="size-4 text-primary" />
            <span className="hidden xs:inline">Data</span>
            {syncAttentionCount > 0 && (
              <span className="inline-flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
                {syncAttentionCount}
              </span>
            )}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setPrefsOpen(true)}
            aria-label="FinMemory preferences"
            className="relative size-11 rounded-full"
          >
            <Settings2 className="size-4.5" />
            {hasSavedPrefs && (
              <span className="absolute top-2.5 right-2.5 size-2 rounded-full bg-primary" />
            )}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="More options"
            className="size-11 rounded-full"
          >
            <MoreVertical className="size-4.5" />
          </Button>

          {menuOpen && (
            <div className="absolute top-12 right-0 z-30 w-52 rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-md">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void toggleMute();
                }}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 text-left text-xs font-medium active:bg-muted"
              >
                {isMuted ? (
                  <VolumeX className="size-4" />
                ) : (
                  <Volume2 className="size-4 text-primary" />
                )}
                {isMuted ? "Unmute spoken replies" : "Mute spoken replies"}
              </button>
              {onOpenIncomeGraph && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenIncomeGraph();
                  }}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 text-left text-xs font-medium active:bg-muted"
                >
                  <Sparkles className="size-4 text-primary" />
                  Open Income Graph
                </button>
              )}
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmClearOpen(true);
                  }}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 text-left text-xs font-medium text-destructive active:bg-destructive/10"
                >
                  <Trash2 className="size-4" />
                  Clear chat history
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Message Thread */}
      <main
        ref={threadRef}
        onScroll={handleThreadScroll}
        className="flex-1 space-y-4 overflow-y-auto px-3.5 py-3.5"
      >
        {hasSavedPrefs && (
          <button
            type="button"
            onClick={() => setPrefsOpen(true)}
            className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-left text-xs active:scale-[0.99]"
          >
            <span className="flex min-w-0 items-center gap-2 truncate text-muted-foreground">
              <BookmarkCheck className="size-4 shrink-0 text-primary" />
              <span className="truncate">
                {[
                  preferences.occupation,
                  preferences.financial_goal,
                  preferences.preferred_language,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="shrink-0 font-medium text-primary">Edit</span>
          </button>
        )}

        {error && (
          <Alert
            variant="destructive"
            className="rounded-xl border-destructive/30 bg-destructive/10"
          >
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>{error}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void reload()}
                className="h-9 rounded-lg text-xs"
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {isLoading && messages.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" />
            <span>Loading Ask Kama…</span>
          </div>
        ) : messages.length === 0 ? (
          <Card className="bg-transparent py-0">
            <CardContent className="space-y-5 px-0">
              <div className="flex flex-col items-start gap-3 rounded-2xl bg-linear-to-br from-navy to-teal p-5 text-white">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-lime text-navy">
                  <Sparkles className="size-5" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-xl font-medium tracking-tight">
                    Ask Kama about your money
                  </h2>
                  <p className="text-sm leading-relaxed text-white/80">
                    Ask by typing or voice about your spending, earnings, cash
                    flow, commitments, or loan plans. Every figure traces back to
                    your Kama records.
                  </p>
                </div>
              </div>

              <div className="grid gap-2">
                {QUICK_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={isSending}
                    onClick={() => void sendMessage(q)}
                    className="min-h-11 rounded-xl bg-card px-4 py-3 text-left text-sm font-medium text-foreground transition-colors active:scale-[0.98]"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {messages.map((msg) => (
              <MessageTurn
                key={`${msg.id}:${msg.client_message_id ?? ""}`}
                message={msg}
                isSendingGlobal={isSending}
                isSpeaking={speakingMessageId === msg.id}
                isMuted={isMuted}
                ttsReady={voiceCaps.ttsReady}
                suggestionDismissed={dismissedSuggestions.has(msg.id)}
                onOpenSource={(link) => void handleOpenSource(link)}
                onOpenSourceId={handleOpenSourceId}
                onOpenConnectedData={() => setDataOpen(true)}
                onSendFollowUp={(text, chipId) =>
                  void sendMessage(text, {
                    actionContext: { source_message_id: msg.id, chip_id: chipId },
                  })
                }
                onRetryFailed={() => void retryFailedTurn(msg)}
                onPlayReply={() => void playReply(msg)}
                onStopReply={() => void stopPlayback()}
                onAcceptSuggestion={() => {
                  if (msg.memory_suggestion) {
                    void acceptMemorySuggestion(msg.id, msg.memory_suggestion);
                  }
                }}
                onDismissSuggestion={() => dismissMemorySuggestion(msg.id)}
              />
            ))}

            {isSending && (
              <div className="flex items-center gap-2 px-1 py-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin text-primary" />
                <span>Checking your authorized Kama records…</span>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Keyboard-safe multi-line composer footer */}
      <footer className="sticky bottom-0 z-20 space-y-2 border-t border-border bg-background/95 px-3 pt-2 pb-[calc(0.625rem+env(safe-area-inset-bottom)+var(--kama-keyboard-inset,0px))] backdrop-blur-sm">
        {voiceError && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <span>{voiceError}</span>
            <button
              type="button"
              onClick={() => void cancelMic()}
              aria-label="Dismiss voice error"
              className="p-1"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}

        {voiceNotice && !voiceError && (
          <p className="px-1 text-[11px] text-muted-foreground">
            {voiceNotice}
          </p>
        )}

        {listeningPhase === "listening" && !voiceSheetOpen && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-primary" />
              <span className="truncate font-medium text-foreground">
                {partialTranscript || "Listening… speak your question"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                onClick={() => void stopMic()}
                className="h-9 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground"
              >
                Done
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void cancelMic()}
                className="h-9 rounded-lg px-2 text-xs"
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        <form onSubmit={handleFormSubmit} className="flex items-end gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => setVoiceSheetOpen(true)}
            aria-label="Open AayVoice mode"
            className="size-11 shrink-0 rounded-xl active:scale-[0.96]"
          >
            <AudioWaveform className="size-5 text-primary" />
          </Button>

          <Button
            type="button"
            variant={listeningPhase === "listening" ? "default" : "outline"}
            size="icon"
            onClick={() => void startMic()}
            aria-label={
              listeningPhase === "listening" ? "Stop dictation" : "Quick mic dictation"
            }
            className="size-11 shrink-0 rounded-xl active:scale-[0.96]"
          >
            {listeningPhase === "listening" ? (
              <MicOff className="size-5" />
            ) : (
              <Mic className="size-5" />
            )}
          </Button>

          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder="Ask Kama…"
            rows={1}
            maxLength={1000}
            className="max-h-28 min-h-11 flex-1 resize-none rounded-xl border border-input bg-card px-3 py-2.5 text-sm leading-snug text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          />

          <Button
            type="submit"
            size="icon"
            disabled={!draft.trim() || isSending}
            aria-label="Send question"
            className="size-11 shrink-0 rounded-xl bg-primary text-primary-foreground active:scale-[0.96]"
          >
            <Send className="size-4.5" />
          </Button>
        </form>
      </footer>

      <AayVoiceSheet
        open={voiceSheetOpen}
        onOpenChange={setVoiceSheetOpen}
        listeningPhase={listeningPhase}
        voiceLevel={voiceLevel}
        partialTranscript={partialTranscript}
        draft={draft}
        onChangeDraft={setDraft}
        voiceCaps={voiceCaps}
        voiceError={voiceError}
        voiceNotice={voiceNotice}
        failedTurn={messages[messages.length - 1]?.localStatus === "failed"
          ? messages[messages.length - 1] : undefined}
        isSending={isSending}
        isSpeaking={speakingMessageId !== null}
        isMuted={isMuted}
        lastAssistantMessage={lastAssistantMessage}
        onStartMic={startMic}
        onStopMic={stopMic}
        onCancelMic={cancelMic}
        onSendDraft={async () => {
          await sendMessage();
        }}
        onRetryFailed={retryFailedTurn}
        onReplayLast={async () => {
          if (lastAssistantMessage) await playReply(lastAssistantMessage);
        }}
        onStopSpeaking={stopPlayback}
        onToggleMute={toggleMute}
      />

      <ConnectedDataSheet
        open={dataOpen}
        onOpenChange={setDataOpen}
        snapshot={syncSnapshot}
        gpayStatus={gpayStatus}
        legacyGpayCount={legacyGpayCount}
        onRefreshSync={refreshSyncStatus}
        onOpenSmsReader={() => {
          onOpenSmsImport?.();
        }}
      />

      <FinMemorySheet
        open={prefsOpen}
        onOpenChange={setPrefsOpen}
        preferences={preferences}
        isSaving={isSavingPrefs}
        onSave={savePreferences}
        onClear={clearPreferences}
      />

      <TransactionDetailSheet
        open={incomeDetailId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setIncomeDetailId(null);
            setIncomeDetail(null);
            setIncomeDetailError(null);
          }
        }}
        detail={incomeDetail}
        isLoading={isIncomeDetailLoading}
        error={incomeDetailError}
        isSaving={isSavingCorrection}
        onSaveCorrection={handleSaveCorrection}
      />

      <Dialog open={confirmClearOpen} onOpenChange={setConfirmClearOpen}>
        <DialogContent className="max-w-[360px] rounded-2xl">
          <DialogHeader>
            <DialogTitle>Clear chat history?</DialogTitle>
            <DialogDescription>
              This deletes your Ask Kama conversation history. Saved FinMemory
              preferences remain separate and untouched.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-row justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmClearOpen(false)}
              className="h-11 rounded-xl"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setConfirmClearOpen(false);
                void clearHistory();
              }}
              className="h-11 rounded-xl"
            >
              Clear history
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function MessageTurn({
  message,
  isSendingGlobal,
  isSpeaking,
  isMuted,
  ttsReady,
  suggestionDismissed,
  onOpenSource,
  onOpenSourceId,
  onOpenConnectedData,
  onSendFollowUp,
  onRetryFailed,
  onPlayReply,
  onStopReply,
  onAcceptSuggestion,
  onDismissSuggestion,
}: {
  message: AssistantMessage;
  isSendingGlobal: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  ttsReady: boolean;
  suggestionDismissed: boolean;
  onOpenSource: (link: SourceLink) => void;
  onOpenSourceId: (sourceId: string) => void;
  onOpenConnectedData: () => void;
  onSendFollowUp: (text: string, chipId: string) => void;
  onRetryFailed: () => void;
  onPlayReply: () => void;
  onStopReply: () => void;
  onAcceptSuggestion: () => void;
  onDismissSuggestion: () => void;
}) {
  if (message.role === "user") {
    return (
      <div className="flex flex-col items-end gap-1">
        <div
          className={`max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 text-xs leading-relaxed ${
            message.localStatus === "failed"
              ? "border border-destructive/40 bg-destructive/15 text-foreground"
              : "bg-primary text-primary-foreground"
          }`}
        >
          {message.content}
        </div>
        {message.localStatus === "sending" && (
          <span className="text-[10px] text-muted-foreground">Sending…</span>
        )}
        {message.localStatus === "failed" && (
          <div role="status" className="flex max-w-[85%] flex-wrap items-center gap-x-3 text-xs text-destructive">
            <span>
              {message.localError || "Failed to send"}
            </span>
            <button
              type="button"
              onClick={onRetryFailed}
              className="inline-flex min-h-8 items-center gap-1 font-semibold underline"
            >
              <RotateCcw className="size-3" />
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  const showCoverageInline = Boolean(
    message.coverage_note &&
      (message.coverage?.missing_sources?.length ||
        (message.coverage?.partial_evidence_paise ?? 0) > 0 ||
        message.coverage?.missing_cost_coverage)
  );

  return (
    <div className="space-y-2.5 rounded-2xl border border-border bg-card p-3.5">
      {/* Top row: period label when relevant + Speak/Stop */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {message.coverage?.period_label ? (
            <Badge variant="outline" className="text-[10px] font-normal">
              {message.coverage.period_label}
            </Badge>
          ) : (
            message.period_month && (
              <Badge variant="outline" className="text-[10px] font-normal">
                {message.period_month} (IST)
              </Badge>
            )
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isMuted && !isSpeaking}
          onClick={isSpeaking ? onStopReply : onPlayReply}
          className="h-9 gap-1 px-2 text-[11px] text-primary"
          aria-label={isSpeaking ? "Stop reading reply" : "Listen to reply"}
        >
          {isSpeaking ? (
            <>
              <Square className="size-3.5" />
              Stop
            </>
          ) : (
            <>
              <Volume2 className="size-3.5" />
              {ttsReady ? "Listen" : "Speak"}
            </>
          )}
        </Button>
      </div>

      {/* Main readable response */}
      <div className="whitespace-pre-line text-xs leading-relaxed text-foreground">
        {message.content}
      </div>

      {/* Server-validated structured charts, metrics, tables & loan blocks */}
      {message.blocks && message.blocks.length > 0 && (
        <AssistantBlocks
          blocks={message.blocks}
          onAction={(text) => onSendFollowUp(text, `block_${message.id}`)}
          onOpenSourceId={onOpenSourceId}
        />
      )}

      {/* Contextual Follow-Up Chips */}
      {message.follow_ups && message.follow_ups.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {message.follow_ups.map((chip) => (
            <button
              key={chip.id}
              type="button"
              disabled={isSendingGlobal}
              onClick={() => onSendFollowUp(chip.action_text, chip.id)}
              className="min-h-11 rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-medium text-primary transition-colors active:scale-[0.98]"
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}

      {/* Contextual single-line coverage note when relevant */}
      {showCoverageInline && message.coverage_note && (
        <button
          type="button"
          onClick={onOpenConnectedData}
          className="flex w-full items-center justify-between gap-2 rounded-xl bg-muted/60 px-2.5 py-2 text-left text-[11px] text-muted-foreground active:bg-muted"
        >
          <span className="truncate">{message.coverage_note}</span>
          <span className="shrink-0 font-semibold text-primary">Manage</span>
        </button>
      )}

      {/* Tappable Source Links */}
      {message.source_links.length > 0 && (
        <div className="space-y-1.5 border-t border-border pt-2.5">
          <p className="text-[11px] font-semibold text-muted-foreground">
            Sources
          </p>
          <div className="space-y-1.5">
            {message.source_links.map((link) => (
              <button
                key={link.id}
                type="button"
                onClick={() => onOpenSource(link)}
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2 text-left text-xs transition-transform active:scale-[0.98]"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">
                    {link.label}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {link.kind === "bank_entry"
                      ? "Banking ledger"
                      : "Income record"}{" "}
                    · {formatShortDate(link.created_at)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={`font-semibold tabular-nums ${
                      link.direction === "credit"
                        ? "text-primary"
                        : "text-foreground"
                    }`}
                  >
                    {link.direction === "credit" ? "+" : "-"}
                    {formatPaise(link.amount)}
                  </span>
                  <ArrowUpRight className="size-3.5 text-muted-foreground" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Explicit FinMemory Save Suggestion */}
      {message.memory_suggestion && !suggestionDismissed && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs">
          <span className="font-medium text-foreground">
            {message.memory_suggestion.prompt}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="sm"
              onClick={onAcceptSuggestion}
              className="h-9 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground"
            >
              Remember
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onDismissSuggestion}
              className="h-9 rounded-lg px-2 text-xs"
            >
              No
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
