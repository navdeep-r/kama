export type SourceLinkKind = "bank_entry" | "income_tx";

export interface SourceLink {
  id: string;
  kind: SourceLinkKind;
  target_id: number;
  label: string;
  amount: number;
  direction: "credit" | "debit";
  created_at: string;
}

export interface MemorySuggestion {
  field: "occupation" | "financial_goal" | "preferred_language";
  value: string;
  prompt: string;
}

export interface ActionContext {
  source_message_id: number;
  chip_id: string;
}

export interface MetricItem {
  label: string;
  value: string;
  raw_paise?: number | null;
  sublabel?: string | null;
  badge?: string | null;
  provenance:
    | "recorded"
    | "simulated"
    | "user_declared"
    | "assumed"
    | "calculated"
    | "provisional";
  fact_id?: string | null;
}

export interface SummaryMetricsBlock {
  type: "summary_metrics";
  title?: string | null;
  metrics: MetricItem[];
}

export interface BreakdownItem {
  key: string;
  label: string;
  value_paise: number;
  formatted_value: string;
  share_percent: string;
  share_bps: number;
  filter_action?: string | null;
  fact_id?: string | null;
}

export interface BreakdownChartBlock {
  type: "breakdown_chart";
  title: string;
  subtitle?: string | null;
  total_paise: number;
  formatted_total: string;
  items: BreakdownItem[];
}

export interface TrendPoint {
  label: string;
  period_key: string;
  primary_paise?: number | null;
  secondary_paise?: number | null;
  formatted_primary: string;
  formatted_secondary?: string | null;
  change_paise?: number | null;
  change_percent?: string | null;
  is_partial: boolean;
  is_missing: boolean;
}

export interface TrendChartBlock {
  type: "trend_chart";
  title: string;
  subtitle?: string | null;
  chart_type: "line" | "paired_bar";
  primary_label: string;
  secondary_label?: string | null;
  series: TrendPoint[];
}

export interface TableRow {
  cells: string[];
  action_text?: string | null;
  source_link_id?: string | null;
  highlight?: boolean;
}

export interface TableBlock {
  type: "table";
  title: string;
  columns: string[];
  rows: TableRow[];
}

export interface TenureComparisonRow {
  tenure_years: number;
  tenure_months: number;
  monthly_emi_paise: number;
  formatted_monthly_emi: string;
  total_interest_paise: number;
  formatted_total_interest: string;
  target_monthly_income_paise: number;
  formatted_target_monthly_income: string;
  is_selected: boolean;
}

export interface LoanScenarioBlock {
  type: "loan_scenario";
  principal_paise: number;
  formatted_principal: string;
  annual_rate_percent: string;
  tenure_months: number;
  budget_share_percent: string;
  existing_monthly_emis_paise: number;
  existing_emi_known: boolean;
  existing_emi_source: "assumed_zero" | "user_declared" | "recorded_debt";
  monthly_emi_paise: number;
  formatted_monthly_emi: string;
  formatted_monthly_emi_approx: string;
  total_interest_paise: number;
  formatted_total_interest: string;
  total_repayment_paise: number;
  formatted_total_repayment: string;
  target_monthly_income_paise: number;
  formatted_target_monthly_income: string;
  formatted_target_monthly_income_approx: string;
  baseline_monthly_income_paise?: number | null;
  formatted_baseline_monthly_income?: string | null;
  baseline_period_label?: string | null;
  baseline_complete_months: number;
  shortfall_paise?: number | null;
  formatted_shortfall?: string | null;
  tenure_comparisons: TenureComparisonRow[];
  sensitivity_notes: string[];
  disclosures: string[];
}

export interface ReviewTrailLeg {
  from_party: string;
  to_party: string;
  amount_paise: number;
  formatted_amount: string;
  timestamp?: string | null;
  source: string;
  masked_reference?: string | null;
  reason: string;
  is_missing_leg: boolean;
}

export interface ReviewTrailBlock {
  type: "review_trail";
  title: string;
  status: "possible_circular_flow" | "incomplete_trail" | "review_item";
  path_nodes: string[];
  legs: ReviewTrailLeg[];
}

export interface CalloutBlock {
  type: "callout";
  tone: "info" | "warning" | "assumption";
  title: string;
  body: string;
}

export type AssistantBlock =
  | SummaryMetricsBlock
  | BreakdownChartBlock
  | TrendChartBlock
  | TableBlock
  | LoanScenarioBlock
  | ReviewTrailBlock
  | CalloutBlock;

export interface FollowUpChip {
  id: string;
  label: string;
  action_text: string;
  source_message_id?: number | null;
  kind: "action" | "compare" | "chart" | "drilldown" | "assumption";
}

export interface CoverageInfo {
  sources_connected: string[];
  missing_sources: string[];
  partial_evidence_paise: number;
  missing_cost_coverage: boolean;
  has_simulator_data: boolean;
  has_incomplete_trail: boolean;
  period_label?: string | null;
  is_partial_period: boolean;
  summary: string;
}

export interface AssistantMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  client_message_id: string | null;
  resolved_intent: string | null;
  period_month: string | null;
  period_start: string | null;
  period_end: string | null;
  coverage_note: string | null;
  used_fallback: boolean;
  clarification_needed: boolean;
  source_links: SourceLink[];
  memory_suggestion: MemorySuggestion | null;
  structured_payload_version?: number | null;
  blocks?: AssistantBlock[];
  follow_ups?: FollowUpChip[];
  spoken_summary?: string | null;
  coverage?: CoverageInfo | null;
  as_of?: string | null;
  result_ref?: string | null;
  created_at: string;
  // Client-only optimistic state
  localStatus?: "sending" | "failed";
  localError?: string;
  localActionContext?: ActionContext;
}

export interface AssistantChatResponse {
  user_message: AssistantMessage;
  assistant_message: AssistantMessage;
}

export interface AssistantHistoryResponse {
  messages: AssistantMessage[];
}

export interface AssistantPreferences {
  occupation: string | null;
  financial_goal: string | null;
  preferred_language: string | null;
  updated_at: string | null;
}

export interface AssistantPreferencesUpdate {
  occupation?: string | null;
  financial_goal?: string | null;
  preferred_language?: string | null;
}

export type MicPermissionState =
  | "unknown"
  | "prompt"
  | "granted"
  | "denied"
  | "restricted"
  | "unsupported";

export type VoiceProcessingMode = "on_device" | "system_service" | "unavailable";

export interface VoiceCapabilities {
  micPermission: MicPermissionState;
  sttAvailable: boolean;
  onDeviceSttSupported: boolean;
  processingMode: VoiceProcessingMode;
  ttsReady: boolean;
  supportedLocales: string[];
}

export type ListeningPhase =
  | "idle"
  | "requesting_permission"
  | "listening"
  | "processing"
  | "cancelled"
  | "error";

export interface VoiceSttEvent {
  type: "listening" | "partial" | "rms" | "processing" | "result" | "cancelled" | "error";
  sessionId?: number;
  level?: number;
  transcript?: string;
  processingMode?: VoiceProcessingMode;
  code?: number;
  message?: string;
}

export interface VoiceTtsEvent {
  type: "started" | "done" | "stopped" | "error" | "ready";
  utteranceId?: string;
  ttsReady?: boolean;
  supportedLocales?: string[];
  message?: string;
}
