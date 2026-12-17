# Kama Mobile App (Tauri 2 + React + Android)

## Development Setup

From `mobile-app/`:

```powershell
pnpm install
pnpm build
pnpm tauri android dev
```

For browser development, start the migrated FastAPI backend and pass its URL
with `VITE_API_BASE_URL=http://localhost:8000 pnpm dev`. Open
`http://localhost:1420` so both browser origins use the same hostname for the
refresh cookie. For Android, configure `VITE_API_BASE_URL` with an API address
reachable from the device. The Android emulator can reach host loopback services
at `10.0.2.2` in a debug build.

Android stores its refresh credential using Android Keystore-backed encryption.
Browser sessions use the backend's HttpOnly refresh cookie. Other Tauri targets
currently retain a native session in memory for the lifetime of the app.

See the [banking integration matrix](INTEGRATION.md) for the 86 OpenAPI operations.
All banking workflows use the sandbox API and simulated money.

## Live Google Pay Notification Capture (Android)

Kama can capture completed Google Pay India (`com.google.android.apps.nbu.paisa.user`) INR payment notifications on-device and show them in **Recent GPay activity** on the Home screen without manual refresh.

### Enabling Notification Access

1. Run the app on an Android device (`pnpm tauri android dev`).
2. Complete onboarding (`Get Started`) to open the Home screen.
3. In the **Recent GPay activity** section, tap **Enable Notification Access**.
4. In Android **Notification access** settings, enable **Kama GPay Activity** and return to Kama.
   - On Android 13+, if the toggle is restricted for sideloaded debug builds, open Android **Settings -> Apps -> mobile-app -> Menu (top-right) -> Allow restricted settings** first, then enable Notification Access.

### Supported Notification Formats

The Kotlin parser (`GpayNotificationParser.kt`) checks `com.google.android.apps.nbu.paisa.user` before inspecting extras and keeps raw notification text out of storage and logs. It parses completed INR payments such as:

- **Credits (`CREDIT`)**: `"Received ₹500 from <Sender>"`, `"You received ₹1,250.50 from <Sender>"`, `"<Sender> paid you ₹500"`, `"Credited Rs. 2,000.05 to your bank account"`
- **Debits (`DEBIT`)**: `"Paid ₹250 to <Merchant>"`, `"You sent ₹1,499.00 to <Recipient>"`, `"Payment of ₹320.50 to <Merchant> successful"`, `"Debited ₹800 for payment to <Merchant>"`
- **Optional Reference**: Extracts labeled references (`UPI Ref`, `UPI transaction ID`, `UTR`, `Ref No`, `Txn ID`) when present.
- **Ignored**: Payment requests, mandates, pending/processing/failed/declined states, scratch cards/cashback/promos, group summaries, ongoing notifications, non-INR currencies, and ambiguous multi-amount messages.

### Testing

- **Frontend build check** (from `mobile-app/`):
  ```powershell
  pnpm build
  ```
- **Rust check** (from `mobile-app/src-tauri/`):
  ```powershell
  cargo check
  ```
- **Android Kotlin unit tests** (from `mobile-app/src-tauri/gen/android/`):
  ```powershell
  .\gradlew.bat testDebugUnitTest
  ```
- **On-device verification**:
  - Enable Notification Access, keep Home open, and complete/receive a real Google Pay INR transfer to confirm it appears immediately.
  - Background Kama, complete another transfer, and reopen/relaunch Kama to confirm background capture and persistence across restarts.
  - Tap **Clear** to remove saved GPay activity, or revoke Notification Access in Android Settings to confirm capture stops.
