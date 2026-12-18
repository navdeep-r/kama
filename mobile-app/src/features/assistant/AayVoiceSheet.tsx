import { useEffect, useState } from "react";
import {
  Keyboard,
  Mic,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import type {
  AssistantMessage,
  ListeningPhase,
  VoiceCapabilities,
} from "./types";

interface AayVoiceSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listeningPhase: ListeningPhase;
  voiceLevel: number;
  partialTranscript: string;
  draft: string;
  onChangeDraft: (val: string) => void;
  voiceCaps: VoiceCapabilities;
  voiceError: string | null;
  voiceNotice: string | null;
  failedTurn?: AssistantMessage;
  isSending: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  lastAssistantMessage: AssistantMessage | null;
  onStartMic: () => Promise<void>;
  onStopMic: () => Promise<void>;
  onCancelMic: () => Promise<void>;
  onSendDraft: () => Promise<void>;
  onRetryFailed: (message: AssistantMessage) => Promise<void>;
  onReplayLast: () => Promise<void>;
  onStopSpeaking: () => Promise<void>;
  onToggleMute: () => Promise<void>;
}

const WAVE_MULTIPLIERS = [0.45, 0.72, 1.0, 0.85, 0.55];

export function AayVoiceSheet({
  open,
  onOpenChange,
  listeningPhase,
  voiceLevel,
  partialTranscript,
  draft,
  onChangeDraft,
  voiceCaps,
  voiceError,
  voiceNotice,
  failedTurn,
  isSending,
  isSpeaking,
  isMuted,
  lastAssistantMessage,
  onStartMic,
  onStopMic,
  onCancelMic,
  onSendDraft,
  onRetryFailed,
  onReplayLast,
  onStopSpeaking,
  onToggleMute,
}: AayVoiceSheetProps) {
  const [hidden, setHidden] = useState(
    () => typeof document !== "undefined" && document.visibilityState === "hidden"
  );

  useEffect(() => {
    const onVis = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const isListening = listeningPhase === "listening";
  const isProcessing = listeningPhase === "processing" || isSending;
  const activeLevel = isListening
    ? Math.max(0.18, Math.min(1, voiceLevel || 0.32))
    : isSpeaking
      ? 0.55
      : isProcessing
        ? 0.3
        : 0.14;

  const orbScale = hidden
    ? 1
    : isListening
      ? 1 + activeLevel * 0.22
      : isSpeaking
        ? 1.08
        : 1;

  const phaseLabel = isListening
    ? "Listening…"
    : isProcessing
      ? "Thinking…"
      : isSpeaking
        ? "Speaking…"
        : "Tap mic to ask by voice";

  const captionText = isListening
    ? partialTranscript || "Speak your question in English or Hinglish…"
    : draft
      ? draft
      : lastAssistantMessage?.spoken_summary ||
        lastAssistantMessage?.content ||
        "Ask about a ₹1 crore loan, spending, cash flow, or recent payments.";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto flex max-h-[92dvh] max-w-[430px] flex-col justify-between gap-4 rounded-t-3xl bg-background px-5 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom)+var(--kama-keyboard-inset,0px))]"
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-bold tracking-tight text-foreground">
              AayVoice
            </p>
            <p className="text-[11px] text-muted-foreground">
              {voiceCaps.processingMode === "on_device"
                ? "On-device speech · text only sent to Kama"
                : voiceCaps.sttAvailable
                  ? "System speech service may process audio remotely"
                  : "Voice unavailable here · edit text below"}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void onToggleMute()}
              aria-label={isMuted ? "Unmute AayVoice" : "Mute AayVoice"}
              className="size-11 rounded-full"
            >
              {isMuted ? (
                <VolumeX className="size-5 text-muted-foreground" />
              ) : (
                <Volume2 className="size-5 text-primary" />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => onOpenChange(false)}
              aria-label="Close voice sheet"
              className="size-11 rounded-full"
            >
              <X className="size-5" />
            </Button>
          </div>
        </div>

        {/* Layered Emerald & Mint Reactive Orb + Waveform */}
        <div className="flex flex-col items-center gap-4 py-2">
          <div className="relative flex size-36 items-center justify-center">
            {/* Outer mint halo */}
            <div
              className={`absolute inset-0 rounded-full bg-primary/15 transition-transform duration-150 motion-reduce:transform-none ${
                isProcessing && !hidden ? "animate-spin" : ""
              }`}
              style={{
                transform: hidden ? undefined : `scale(${(orbScale + 0.08).toFixed(3)})`,
              }}
            />
            {/* Inner accent ring */}
            <div
              className={`absolute inset-4 rounded-full bg-accent/70 transition-transform duration-150 motion-reduce:transform-none ${
                !isListening && !hidden ? "animate-pulse" : ""
              }`}
              style={{
                transform: hidden ? undefined : `scale(${orbScale.toFixed(3)})`,
              }}
            />
            {/* Core button */}
            <button
              type="button"
              onClick={() =>
                isListening ? void onStopMic() : void onStartMic()
              }
              aria-label={isListening ? "Stop listening" : "Start speaking"}
              className="relative z-10 flex size-20 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md transition-transform active:scale-95"
            >
              {isListening ? (
                <Square className="size-7 fill-current" />
              ) : (
                <Mic className="size-8" />
              )}
            </button>
          </div>

          {/* 5-bar waveform */}
          <div
            className="flex h-7 items-center justify-center gap-1.5"
            aria-hidden
          >
            {WAVE_MULTIPLIERS.map((m, i) => {
              const barHeight = Math.max(
                6,
                Math.round(6 + activeLevel * m * 20)
              );
              return (
                <span
                  key={i}
                  className="w-1.5 rounded-full bg-primary transition-all duration-100 motion-reduce:transition-none"
                  style={{ height: `${barHeight}px` }}
                />
              );
            })}
          </div>

          <p className="text-xs font-semibold text-primary">{phaseLabel}</p>
        </div>

        {/* Live caption & errors */}
        <div className="space-y-2">
          <div className="max-h-28 overflow-y-auto rounded-2xl border border-border bg-card px-3.5 py-2.5 text-center">
            <p className="text-sm leading-relaxed text-foreground">
              {captionText}
            </p>
          </div>

          {failedTurn?.localError && (
            <div role="status" className="flex flex-wrap items-center justify-center gap-x-3 text-sm text-destructive">
              <p>{failedTurn.localError}</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => void onRetryFailed(failedTurn)}>
                Retry
              </Button>
            </div>
          )}
          {(voiceError || voiceNotice) && (
            <p
              className={`text-center text-xs ${
                voiceError ? "text-destructive" : "text-muted-foreground"
              }`}
            >
              {voiceError || voiceNotice}
            </p>
          )}
        </div>

        {/* Editable Transcript + Playback + Send Controls */}
        <div className="space-y-2.5">
          <div className="flex items-center gap-2">
            <textarea
              value={draft}
              onChange={(e) => onChangeDraft(e.target.value)}
              placeholder="Edit transcript before sending..."
              rows={2}
              className="max-h-24 min-h-11 flex-1 resize-none rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            />
            <Button
              type="button"
              size="icon"
              disabled={!draft.trim() || isSending}
              onClick={() => void onSendDraft()}
              aria-label="Send transcript"
              className="size-11 shrink-0 rounded-xl bg-primary text-primary-foreground"
            >
              <Send className="size-4.5" />
            </Button>
          </div>

          <div className="flex items-center justify-between gap-2">
            {isListening ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void onCancelMic()}
                className="h-11 flex-1 rounded-xl text-xs"
              >
                Cancel mic
              </Button>
            ) : isSpeaking ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void onStopSpeaking()}
                className="h-11 flex-1 gap-1.5 rounded-xl text-xs"
              >
                <Square className="size-3.5" />
                Stop audio
              </Button>
            ) : lastAssistantMessage ? (
              <Button
                type="button"
                variant="outline"
                disabled={isMuted}
                onClick={() => void onReplayLast()}
                className="h-11 flex-1 gap-1.5 rounded-xl text-xs"
              >
                <Volume2 className="size-3.5" />
                Replay reply
              </Button>
            ) : null}

            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              className="h-11 flex-1 gap-1.5 rounded-xl text-xs"
            >
              <Keyboard className="size-3.5" />
              Switch to typing
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
