# Banking integration matrix

The current FastAPI OpenAPI contract exposes 86 operations. Money amounts are integer paise, list cursors are opaque to the UI, and protected operations use an access bearer token. Browser refresh uses the HTTP-only cookie. Native refresh uses the mobile token.

| Workflow | API operation | Request | Response |
| --- | --- | --- | --- |
| System health check · Health | `GET /health` | — | 200 HealthResponse |
| Authentication and security · Register | `POST /auth/register` | Register | 201 Profile |
| Authentication and security · Login | `POST /auth/login` | X-Client-Type, Login | 200 Tokens |
| Authentication and security · Refresh | `POST /auth/refresh` | X-Client-Type, Refresh / null | 200 Tokens |
| System session identity (rich profile uses /users/me) · Me | `GET /auth/me` | — | 200 Profile |
| Authentication and security · Sessions | `GET /auth/sessions` | — | 200 array of SessionInfo |
| Authentication and security · Revoke | `DELETE /auth/sessions/{session_id}` | — | 204 no content |
| Authentication and security · Logout | `POST /auth/logout` | — | 204 no content |
| Authentication and security · Logout All | `POST /auth/logout-all` | — | 204 no content |
| Authentication and security · Change Password | `PUT /auth/password` | PasswordChange | 204 no content |
| Authentication and security · Pin Status | `GET /auth/transaction-pin` | — | 200 PinStatus |
| Authentication and security · Set Pin | `PUT /auth/transaction-pin` | PinSet | 200 PinStatus |
| Authentication and security · Create Challenge | `POST /auth/challenges` | ChallengeCreate | 201 ChallengeInfo |
| Authentication and security · Verify Challenge | `POST /auth/challenges/{id}/verify` | ChallengeVerify | 200 ChallengeInfo |
| Accounts · Accounts | `GET /accounts` | — | 200 array of AccountInfo |
| Accounts · Create Account | `POST /accounts` | OpenAccount / null | 201 AccountInfo |
| Accounts · Account | `GET /accounts/{id}` | — | 200 AccountInfo |
| Accounts · Rename | `PATCH /accounts/{id}` | Rename | 200 AccountInfo |
| Accounts · Balance | `GET /accounts/{id}/balance` | — | 200 Balance |
| Accounts · Close | `POST /accounts/{id}/close` | — | 200 AccountInfo |
| Profile and recipient lookup · Recipient | `GET /users/{username}/recipient` | — | 200 Recipient |
| Simulated deposits · Deposit | `POST /deposits` | Idempotency-Key, Cash | 201 Transaction |
| Simulated deposits · Deposits | `GET /deposits` | cursor, limit | 200 Page_Transaction_ |
| Simulated withdrawals · Withdraw | `POST /withdrawals` | Idempotency-Key, Cash | 201 Transaction |
| Simulated withdrawals · Withdrawals | `GET /withdrawals` | cursor, limit | 200 Page_Transaction_ |
| Internal transfers · Preview | `POST /transfers/preview` | Payment | 200 Preview |
| Internal transfers · Transfer | `POST /transfers` | Idempotency-Key, Payment | 201 TransferInfo |
| Internal transfers · Transfers | `GET /transfers` | cursor, limit | 200 Page_TransferInfo_ |
| Internal transfers · Get Transfer | `GET /transfers/{id}` | — | 200 TransferInfo |
| Activity · Transactions | `GET /transactions` | cursor, limit, type, category, from_date, to_date, q, min_amount, max_amount, account_id | 200 Page_Transaction_ |
| Activity · Account History | `GET /accounts/{id}/transactions` | cursor, limit, type, category, from_date, to_date, q, min_amount, max_amount | 200 Page_Transaction_ |
| Activity · Get Transaction | `GET /transactions/{id}` | — | 200 Transaction |
| Scan & Pay and receive · List Handles | `GET /upi/handles` | — | 200 array of UpiHandleInfo |
| Scan & Pay and receive · Create Handle | `POST /upi/handles` | UpiHandleCreate | 201 UpiHandleInfo |
| Scan & Pay and receive · Set Primary | `PATCH /upi/handles/{id}/primary` | — | 200 UpiHandleInfo |
| Scan & Pay and receive · Delete Handle | `DELETE /upi/handles/{id}` | — | 204 no content |
| Scan & Pay and receive · Resolve Vpa | `GET /upi/resolve` | vpa | 200 UpiResolution |
| Scan & Pay and receive · Generate Qr | `POST /upi/qr` | UpiQrCreate | 200 UpiQrPayload |
| Scan & Pay and receive · Parse Qr | `POST /upi/qr/parse` | UpiQrParseRequest | 200 UpiQrParsed |
| Scan & Pay and receive · Pay Upi | `POST /upi/pay` | Idempotency-Key, UpiPay | 201 TransferInfo |
| Autopay · Create Mandate | `POST /mandates` | MandateCreate | 201 MandateInfo |
| Autopay · List Mandates | `GET /mandates` | status | 200 array of MandateInfo |
| Autopay · Pause Mandate | `POST /mandates/{id}/pause` | — | 200 MandateInfo |
| Autopay · Resume Mandate | `POST /mandates/{id}/resume` | — | 200 MandateInfo |
| Autopay · Revoke Mandate | `POST /mandates/{id}/revoke` | — | 200 MandateInfo |
| Autopay · Execute Mandate | `POST /mandates/{id}/execute` | Idempotency-Key, MandateExecute | 200 MandateInfo |
| Payment requests · Create Request | `POST /payment-requests` | PaymentRequestCreate | 201 PaymentRequestInfo |
| Payment requests · List Requests | `GET /payment-requests` | role, status | 200 array of PaymentRequestInfo |
| Payment requests · Pay Request | `POST /payment-requests/{id}/pay` | Idempotency-Key, PaymentRequestPay | 200 PaymentRequestInfo |
| Payment requests · Decline Request | `POST /payment-requests/{id}/decline` | — | 200 PaymentRequestInfo |
| Payment requests · Cancel Request | `POST /payment-requests/{id}/cancel` | — | 200 PaymentRequestInfo |
| Virtual cards · List Cards | `GET /cards` | — | 200 array of CardInfo |
| Virtual cards · Create Card | `POST /cards` | CardCreate | 201 CardInfo |
| Virtual cards · Freeze Card | `POST /cards/{id}/freeze` | — | 200 CardInfo |
| Virtual cards · Unfreeze Card | `POST /cards/{id}/unfreeze` | — | 200 CardInfo |
| Virtual cards · Close Card | `POST /cards/{id}/close` | — | 200 CardInfo |
| Virtual cards · Update Limits | `PATCH /cards/{id}/limits` | CardLimitsUpdate | 200 CardInfo |
| Virtual cards · Purchase | `POST /cards/{id}/purchases` | Idempotency-Key, CardPurchase | 201 Transaction |
| Pay bills · List Billers | `GET /bills/billers` | category | 200 array of BillerInfo |
| Pay bills · Pay Bill | `POST /bills/pay` | Idempotency-Key, BillPayCreate | 201 BillPaymentInfo |
| Pay bills · List Payments | `GET /bills/payments` | — | 200 array of BillPaymentInfo |
| Bank transfer lookup · Get Ifsc | `GET /external-banks/ifsc/{code}` | — | 200 IfscDetails |
| Bank transfer · Send External | `POST /external-transfers` | Idempotency-Key, ExternalTransferCreate | 201 ExternalTransferInfo |
| Bank transfer · List External | `GET /external-transfers` | — | 200 array of ExternalTransferInfo |
| Disputes and sandbox controls · List Disputes | `GET /disputes` | — | 200 array of DisputeInfo |
| Disputes and sandbox controls · Create Dispute | `POST /disputes` | DisputeCreate | 201 DisputeInfo |
| Disputes and sandbox controls · Resolve Dispute | `POST /disputes/{id}/resolve` | DisputeResolve | 200 DisputeInfo |
| Statements · Generate | `POST /accounts/{id}/statements` | RequestStatement | 201 StatementInfo |
| Statements · Statements | `GET /accounts/{id}/statements` | cursor, limit | 200 Page_StatementInfo_ |
| Statements · Download | `GET /statements/{id}/download` | — | 200 binary |
| Notifications · Alerts | `GET /notifications` | cursor, limit | 200 Page_Alert_ |
| Notifications · Unread | `GET /notifications/unread-count` | — | 200 Unread |
| Notifications · Mark Read | `PATCH /notifications/{id}/read` | — | 200 Alert |
| Notifications · Read All | `POST /notifications/read-all` | — | 204 no content |
| Home and analytics · Dashboard | `GET /dashboard` | — | 200 Dashboard |
| Home and analytics · Cashflow | `GET /dashboard/cashflow` | from_date, to_date | 200 Cashflow |
| Home and analytics · Spending | `GET /dashboard/spending` | from_date, to_date | 200 Spending |
| Saved recipients · Beneficiaries | `GET /beneficiaries` | — | 200 array of SavedRecipient |
| Saved recipients · Save | `POST /beneficiaries` | SaveRecipient | 201 SavedRecipient |
| Saved recipients · Beneficiary | `GET /beneficiaries/{id}` | — | 200 SavedRecipient |
| Saved recipients · Rename | `PATCH /beneficiaries/{id}` | Rename | 200 SavedRecipient |
| Saved recipients · Remove | `DELETE /beneficiaries/{id}` | — | 204 no content |
| Profile and recipient lookup · Get Profile | `GET /users/me` | — | 200 UserProfile |
| Profile and recipient lookup · Edit Profile | `PATCH /users/me` | ProfileUpdate | 200 UserProfile |
| Profile and recipient lookup · Avatar | `GET /users/me/avatar` | — | 200 binary |
| Profile and recipient lookup · Upload | `POST /users/me/avatar` | Body_upload_users_me_avatar_post | 200 UserProfile |
