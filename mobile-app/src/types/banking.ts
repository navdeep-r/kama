// Schema types derived from the banking OpenAPI contract.

export interface BillPayCreate {
  account_id: number;
  biller_id: string;
  consumer_number: string;
  amount: number;
  challenge_id?: string | null;
}

export interface BillPaymentInfo {
  id: number;
  owner: string;
  account_id: number;
  entry_id: number;
  biller_id: string;
  biller_name: string;
  category: string;
  consumer_number: string;
  amount: number;
  currency: string;
  reference_number: string;
  status: string;
  created_at: string;
}

export interface BillerInfo {
  biller_id: string;
  name: string;
  category: "electricity" | "mobile" | "broadband" | "dth" | "gas" | "water";
  sample_consumer_id: string;
  min_amount: number;
  max_amount: number;
}

export interface CardCreate {
  account_id: number;
  label: string;
  network?: "VISA" | "MASTERCARD" | "RUPAY";
  per_tx_limit?: number;
  daily_limit?: number;
}

export interface CardInfo {
  id: number;
  account_id: number;
  owner: string;
  label: string;
  last4: string;
  network: string;
  expiry_month: number;
  expiry_year: number;
  status: string;
  per_tx_limit: number;
  daily_limit: number;
  created_at: string;
  updated_at: string;
}

export interface CardLimitsUpdate {
  per_tx_limit: number;
  daily_limit: number;
}

export interface CardPurchase {
  amount: number;
  merchant: string;
  challenge_id?: string | null;
}

export interface ChallengeCreate {
  operation: "transfer" | "payment_request_pay" | "card_purchase" | "upi_pay" | "bill_pay" | "external_transfer" | "mandate_execute";
  from_account_id?: number | null;
  to_account_id?: number | null;
  request_id?: number | null;
  card_id?: number | null;
  mandate_id?: number | null;
  vpa?: string | null;
  biller_id?: string | null;
  ifsc?: string | null;
  amount: number;
  currency?: string;
}

export interface ChallengeInfo {
  id: string;
  operation: string;
  status: string;
  expires_at: string;
  verified_at: string | null;
  consumed_at: string | null;
  created_at: string;
}

export interface ChallengeVerify {
  pin: string;
}

export interface DisputeCreate {
  entry_id: number;
  reason: string;
}

export interface DisputeInfo {
  id: number;
  owner: string;
  account_id: number;
  entry_id: number;
  refund_entry_id: number | null;
  reason: string;
  amount: number;
  currency: string;
  status: string;
  resolution_note: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface DisputeResolve {
  resolution: "refund" | "reject";
  note?: string | null;
}

export interface ExternalTransferCreate {
  from_account_id: number;
  beneficiary_name: string;
  account_number: string;
  ifsc: string;
  rail?: "IMPS" | "NEFT" | "RTGS";
  amount: number;
  description?: string | null;
  challenge_id?: string | null;
}

export interface ExternalTransferInfo {
  id: number;
  owner: string;
  from_account_id: number;
  entry_id: number;
  beneficiary_name: string;
  account_number_last4: string;
  ifsc: string;
  bank_name: string;
  rail: string;
  amount: number;
  currency: string;
  utr: string;
  description: string | null;
  status: string;
  created_at: string;
}

export interface IfscDetails {
  ifsc: string;
  bank_code: string;
  bank_name: string;
  branch: string;
  city: string;
  imps_supported?: boolean;
  neft_supported?: boolean;
  rtgs_supported?: boolean;
}

export interface MandateCreate {
  from_account_id: number;
  to_account_id: number;
  payee_label: string;
  amount: number;
  frequency: "daily" | "weekly" | "monthly" | "one_time";
  start_at?: string | null;
}

export interface MandateExecute {
  challenge_id?: string | null;
}

export interface MandateInfo {
  id: number;
  owner: string;
  from_account_id: number;
  to_account_id: number;
  payee_label: string;
  amount: number;
  currency: string;
  frequency: string;
  status: string;
  next_run_at: string;
  last_run_at: string | null;
  execution_count: number;
  created_at: string;
  updated_at: string;
}

export interface PaymentRequestCreate {
  payer_username: string;
  requester_account_id: number;
  amount: number;
  description?: string | null;
  expires_in_hours?: number;
}

export interface PaymentRequestInfo {
  id: number;
  requester_username: string;
  requester_account_id: number;
  payer_username: string;
  amount: number;
  currency: string;
  description: string | null;
  status: string;
  transfer_id: number | null;
  expires_at: string;
  created_at: string;
  responded_at: string | null;
}

export interface PaymentRequestPay {
  from_account_id: number;
  challenge_id?: string | null;
}

export interface PinSet {
  pin: string;
  current_pin?: string | null;
}

export interface PinStatus {
  has_pin: boolean;
  locked_until?: string | null;
  updated_at?: string | null;
}

export interface UpiHandleCreate {
  account_id: number;
  vpa: string;
  is_primary?: boolean;
}

export interface UpiHandleInfo {
  id: number;
  owner: string;
  account_id: number;
  vpa: string;
  is_primary: boolean;
  status: string;
  created_at: string;
}

export interface UpiPay {
  from_account_id: number;
  vpa: string;
  amount: number;
  description?: string | null;
  challenge_id?: string | null;
}

export interface UpiQrCreate {
  vpa: string;
  amount?: number | null;
  note?: string | null;
  reference?: string | null;
}

export interface UpiQrParseRequest {
  uri: string;
}

export interface UpiQrParsed {
  vpa: string;
  payee_name?: string | null;
  amount?: number | null;
  currency?: string;
  note?: string | null;
  reference?: string | null;
  resolved_account_id?: number | null;
  resolved_username?: string | null;
}

export interface UpiQrPayload {
  uri: string;
  vpa: string;
  payee_name: string;
  amount?: number | null;
  currency?: string;
  note?: string | null;
  reference?: string | null;
}

export interface UpiResolution {
  vpa: string;
  account_id: number;
  username: string;
  full_name?: string | null;
  currency?: string;
}
