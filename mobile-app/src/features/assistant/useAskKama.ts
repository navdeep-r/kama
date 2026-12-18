import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  getGpayAccessStatus,
  listLegacyGpayTransactions,
} from "@/features/gpay/api";
import type { GpayAccessStatus } from "@/features/gpay/types";
import {
  getSyncQueueSnapshot,
  type SyncQueueSnapshot,
} from "@/features/income-graph/sync";
import { newIdempotencyKey } from "@/lib/api";
import {
  clearAssistantHistory,
  clearAssistantPreferences,
  fetchAssistantHistory,
  fetchAssistantPreferences,
  sendAssistantMessage,
  updateAssistantPreferences,
} from "./api";
import type {
  ActionContext,
  AssistantMessage,
  AssistantPreferences,
  AssistantPreferencesUpdate,
  ListeningPhase,
  MemorySuggestion,
  VoiceCapabilities,
} from "./types";
import {
  cancelVoiceListening,
  getVoiceCapabilities,
  releaseVoice,
  requestMicPermission,
  resolveLocaleTag,
  speakReply,
  startVoiceListening,
  stopSpeaking,
  stopVoiceListening,
  subscribeVoiceEvents,
} from "./voice";

function draftStorageKey(username: string | null | undefined): string {
  return `kama_assistant_draft:${(username || "anon").toLowerCase()}`;
}

export function useAskKama() {
  const { user } = useAuth();
  const username = user?.username ?? null;

  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [preferences, setPreferences] = useState<AssistantPreferences>({
    occupation: null,
    financial_goal: null,
    preferred_language: null,
    updated_at: null,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [isSavingPrefs, setIsSavingPrefs] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraftState] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    return sessionStorage.getItem(draftStorageKey(username)) || "";
  });

  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      setDraftState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (typeof window !== "undefined") {
          if (resolved) {
            sessionStorage.setItem(draftStorageKey(username), resolved);
          } else {
            sessionStorage.removeItem(draftStorageKey(username));
          }
        }
        return resolved;
      });
    },
    [username]
  );

  const [voiceCaps, setVoiceCaps] = useState<VoiceCapabilities>({
    micPermission: "unknown",
    sttAvailable: false,
    onDeviceSttSupported: false,
    processingMode: "unavailable",
    ttsReady: false,
    supportedLocales: [],
  });
  const [listeningPhase, setListeningPhase] = useState<ListeningPhase>("idle");
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [partialTranscript, setPartialTranscript] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [speakingMessageId, setSpeakingMessageId] = useState<number | null>(
    null
  );
  const [isMuted, setIsMuted] = useState(false);
  const [voiceSheetOpen, setVoiceSheetOpen] = useState(false);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Set<number>>(
    () => new Set()
  );

  const [syncSnapshot, setSyncSnapshot] = useState<SyncQueueSnapshot>(() =>
    getSyncQueueSnapshot(username)
  );
  const [gpayStatus, setGpayStatus] = useState<GpayAccessStatus>("disabled");
  const [legacyGpayCount, setLegacyGpayCount] = useState(0);

  const activeSessionIdRef = useRef<number | null>(null);
  const voiceSheetOpenRef = useRef(false);
  const isMutedRef = useRef(false);
  const prefsRef = useRef(preferences);
  const capsRef = useRef(voiceCaps);
  voiceSheetOpenRef.current = voiceSheetOpen;
  isMutedRef.current = isMuted;
  prefsRef.current = preferences;
  capsRef.current = voiceCaps;

  const refreshSyncStatus = useCallback(async () => {
    setSyncSnapshot(getSyncQueueSnapshot(username));
    const [status, legacy] = await Promise.all([
      getGpayAccessStatus().catch(() => "unsupported" as const),
      username ? listLegacyGpayTransactions().catch(() => []) : Promise.resolve([]),
    ]);
    setGpayStatus(status);
    setLegacyGpayCount(legacy.length);
  }, [username]);

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [hist, prefs, caps] = await Promise.all([
        fetchAssistantHistory(),
        fetchAssistantPreferences(),
        getVoiceCapabilities().catch(() => ({
          micPermission: "unsupported" as const,
          sttAvailable: false,
          onDeviceSttSupported: false,
          processingMode: "unavailable" as const,
          ttsReady: false,
          supportedLocales: [],
        })),
      ]);
      setMessages(hist.messages);
      setPreferences(prefs);
      setVoiceCaps(caps);
      await refreshSyncStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load Ask Kama."
      );
    } finally {
      setIsLoading(false);
    }
  }, [refreshSyncStatus]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onSynced = () => {
      void refreshSyncStatus();
    };
    window.addEventListener("kama:income-synced", onSynced);
    return () => window.removeEventListener("kama:income-synced", onSynced);
  }, [refreshSyncStatus]);

  // Subscribe to native Android STT & TTS events, ignoring stale sessions and updating TTS readiness live
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void subscribeVoiceEvents({
      onSttEvent: (ev) => {
        if (disposed) return;
        if (
          ev.sessionId != null &&
          activeSessionIdRef.current != null &&
          ev.sessionId < activeSessionIdRef.current
        ) {
          return;
        }
        if (ev.sessionId != null && ev.type === "listening") {
          activeSessionIdRef.current = ev.sessionId;
        }
        if (ev.type === "listening") {
          setListeningPhase("listening");
          setVoiceError(null);
          setVoiceLevel(0.15);
        } else if (ev.type === "rms") {
          if (typeof ev.level === "number") {
            setVoiceLevel(Math.max(0, Math.min(1, ev.level)));
          }
        } else if (ev.type === "partial") {
          setPartialTranscript(ev.transcript ?? "");
        } else if (ev.type === "processing") {
          setListeningPhase("processing");
          setVoiceLevel(0);
        } else if (ev.type === "result") {
          const text = (ev.transcript ?? "").trim();
          setListeningPhase("idle");
          setVoiceLevel(0);
          setPartialTranscript("");
          if (text) {
            setDraft((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
          }
        } else if (ev.type === "cancelled") {
          setListeningPhase("cancelled");
          setVoiceLevel(0);
          setPartialTranscript("");
        } else if (ev.type === "error") {
          setListeningPhase("error");
          setVoiceLevel(0);
          setPartialTranscript("");
          setVoiceError(
            ev.message || "Voice input failed. Please type your question."
          );
        }
      },
      onTtsEvent: (ev) => {
        if (disposed) return;
        if (ev.type === "ready") {
          setVoiceCaps((prev) => ({
            ...prev,
            ttsReady: Boolean(ev.ttsReady),
            supportedLocales:
              Array.isArray(ev.supportedLocales) && ev.supportedLocales.length > 0
                ? ev.supportedLocales
                : prev.supportedLocales,
          }));
        } else if (ev.type === "done" || ev.type === "stopped") {
          setSpeakingMessageId(null);
        } else if (ev.type === "error") {
          setSpeakingMessageId(null);
          setVoiceNotice(ev.message || "Audio playback interrupted.");
        }
      },
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
      void releaseVoice();
    };
  }, [setDraft]);

  useEffect(() => {
    if (!user) {
      void releaseVoice();
      setSpeakingMessageId(null);
      setListeningPhase("idle");
      setVoiceLevel(0);
      setVoiceSheetOpen(false);
    }
  }, [user]);

  const playReply = useCallback(
    async (msg: AssistantMessage) => {
      if (isMutedRef.current) {
        setVoiceNotice("Audio replies are muted. Unmute to hear replies.");
        return;
      }
      setVoiceNotice(null);
      if (speakingMessageId === msg.id) {
        await stopSpeaking();
        setSpeakingMessageId(null);
        return;
      }
      try {
        const locale = resolveLocaleTag(
          prefsRef.current.preferred_language,
          capsRef.current.supportedLocales
        );
        setSpeakingMessageId(msg.id);
        const res = await speakReply({
          text: msg.spoken_summary || msg.content,
          locale,
          utteranceId: `msg_${msg.id}`,
        });
        if (res.warning) {
          setVoiceNotice(res.warning);
        }
      } catch (err) {
        setSpeakingMessageId(null);
        setVoiceNotice(
          err instanceof Error ? err.message : "Spoken playback unavailable."
        );
      }
    },
    [speakingMessageId]
  );

  const sendMessage = useCallback(
    async (
      explicitText?: string,
      options?: { clientMessageId?: string; actionContext?: ActionContext; retryTempId?: number }
    ) => {
      const text = (explicitText ?? draft).trim();
      if (!text || isSending) return;

      const clientId = options?.clientMessageId || newIdempotencyKey();
      const tempId = options?.retryTempId ?? -Date.now();
      const nowIso = new Date().toISOString();

      setIsSending(true);
      setError(null);
      if (!explicitText && !options?.clientMessageId) {
        setDraft("");
      }

      // Add or update optimistic pending user bubble immediately
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === tempId || (m.client_message_id === clientId && m.role === "user"));
        const optimistic: AssistantMessage = {
          id: tempId,
          role: "user",
          content: text,
          client_message_id: clientId,
          resolved_intent: null,
          period_month: null,
          period_start: null,
          period_end: null,
          coverage_note: null,
          used_fallback: false,
          clarification_needed: false,
          source_links: [],
          memory_suggestion: null,
          created_at: nowIso,
          localStatus: "sending",
          localActionContext: options?.actionContext,
        };
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = optimistic;
          return copy;
        }
        return [...prev, optimistic];
      });

      try {
        const res = await sendAssistantMessage({
          message: text,
          clientMessageId: clientId,
          actionContext: options?.actionContext,
        });
        setMessages((prev) => {
          const withoutTemp = prev.filter(
            (m) => m.id !== tempId && m.client_message_id !== clientId
          );
          const ids = new Set(withoutTemp.map((m) => m.id));
          const additions = [res.user_message, res.assistant_message].filter(
            (m) => !ids.has(m.id)
          );
          return [...withoutTemp, ...additions];
        });
        if (voiceSheetOpenRef.current && !isMutedRef.current) {
          void playReply(res.assistant_message);
        }
      } catch (err) {
        const msgText =
          err instanceof Error
            ? err.message
            : "Could not send message. Tap Retry to resend.";
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId || (m.client_message_id === clientId && m.role === "user")
              ? { ...m, localStatus: "failed", localError: msgText }
              : m
          )
        );
      } finally {
        setIsSending(false);
      }
    },
    [draft, isSending, setDraft, playReply]
  );

  const retryFailedTurn = useCallback(
    async (failedMsg: AssistantMessage) => {
      await sendMessage(failedMsg.content, {
        clientMessageId: failedMsg.client_message_id || newIdempotencyKey(),
        actionContext: failedMsg.localActionContext,
        retryTempId: failedMsg.id,
      });
    },
    [sendMessage]
  );

  const clearHistory = useCallback(async () => {
    setError(null);
    await stopSpeaking();
    setSpeakingMessageId(null);
    await clearAssistantHistory();
    setMessages([]);
  }, []);

  const savePreferences = useCallback(
    async (payload: AssistantPreferencesUpdate) => {
      setIsSavingPrefs(true);
      setError(null);
      try {
        const updated = await updateAssistantPreferences(payload);
        setPreferences(updated);
        return updated;
      } finally {
        setIsSavingPrefs(false);
      }
    },
    []
  );

  const clearPreferences = useCallback(async () => {
    setIsSavingPrefs(true);
    setError(null);
    try {
      await clearAssistantPreferences();
      setPreferences({
        occupation: null,
        financial_goal: null,
        preferred_language: null,
        updated_at: null,
      });
    } finally {
      setIsSavingPrefs(false);
    }
  }, []);

  const acceptMemorySuggestion = useCallback(
    async (messageId: number, suggestion: MemorySuggestion) => {
      await savePreferences({ [suggestion.field]: suggestion.value });
      setDismissedSuggestions((prev) => new Set(prev).add(messageId));
    },
    [savePreferences]
  );

  const dismissMemorySuggestion = useCallback((messageId: number) => {
    setDismissedSuggestions((prev) => new Set(prev).add(messageId));
  }, []);

  const startMic = useCallback(async () => {
    setVoiceError(null);
    setVoiceNotice(null);
    if (listeningPhase === "listening") {
      await stopVoiceListening();
      return;
    }

    // Stop playback before requesting/opening microphone
    await stopSpeaking();
    setSpeakingMessageId(null);

    if (voiceCaps.micPermission !== "granted") {
      setListeningPhase("requesting_permission");
      const status = await requestMicPermission();
      const refreshed = await getVoiceCapabilities().catch(() => voiceCaps);
      setVoiceCaps({ ...refreshed, micPermission: status });
      if (status !== "granted") {
        setListeningPhase("error");
        setVoiceError(
          status === "unsupported"
            ? "Voice input requires an Android device. Please type your question."
            : "Microphone permission denied. Type below or grant mic permission in Android Settings."
        );
        return;
      }
    }

    try {
      const locale = resolveLocaleTag(
        preferences.preferred_language,
        voiceCaps.supportedLocales
      );
      setPartialTranscript("");
      setVoiceLevel(0.15);
      setListeningPhase("listening");
      const res = await startVoiceListening(locale);
      if (res.sessionId != null) {
        activeSessionIdRef.current = res.sessionId;
      }
      if (res.processingMode === "system_service") {
        setVoiceNotice(
          "System speech service may process audio remotely. Type below anytime."
        );
      }
    } catch (err) {
      setListeningPhase("error");
      setVoiceLevel(0);
      setVoiceError(
        err instanceof Error
          ? err.message
          : "Unable to start speech recognition. Please type your question."
      );
    }
  }, [listeningPhase, preferences.preferred_language, voiceCaps]);

  const stopMic = useCallback(async () => {
    await stopVoiceListening();
    setVoiceLevel(0);
    setListeningPhase("processing");
  }, []);

  const cancelMic = useCallback(async () => {
    await cancelVoiceListening();
    setVoiceLevel(0);
    setPartialTranscript("");
    setListeningPhase("cancelled");
  }, []);

  const stopPlayback = useCallback(async () => {
    await stopSpeaking();
    setSpeakingMessageId(null);
  }, []);

  const toggleMute = useCallback(async () => {
    if (!isMuted) {
      await stopSpeaking();
      setSpeakingMessageId(null);
    }
    setIsMuted((m) => !m);
  }, [isMuted]);

  const lastAssistantMessage =
    [...messages].reverse().find((m) => m.role === "assistant") ?? null;

  return {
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
    reload: loadAll,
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
  };
}
