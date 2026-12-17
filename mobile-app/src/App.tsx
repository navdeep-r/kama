import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Banknote, ChartNoAxesCombined, CreditCard, HandCoins, History, Landmark, List, Receipt, ScanLine, Shield, Smartphone, Users, Wallet } from "lucide-react";
import { MobileBottomNav, type MobileTabId } from "@/components/mobile/MobileBottomNav";
import { Button } from "@/components/ui/button";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { AccountsScreen, AccountDetails } from "@/screens/AccountsScreen";
import { ActivityScreen, TransactionDetail } from "@/screens/ActivityScreen";
import { AuthScreen } from "@/screens/AuthScreen";
import { HomeScreen } from "@/screens/HomeScreen";
import { OnboardingScreen } from "@/screens/OnboardingScreen";
import { ProfileScreen } from "@/screens/ProfileScreen";
import { TransferScreen } from "@/screens/TransferScreen";
import { Analytics, BankingSetup, Beneficiaries, Disputes, PinSettings } from "@/features/banking/SettingsScreens";
import { LoadState, Screen, useBankData } from "@/features/banking/controls";
import type { PaymentPage } from "@/features/banking/PaymentsScreen";
import type { AccountInfo, Transaction } from "@/types/api";
import type { PinStatus } from "@/types/banking";

const Cards = lazy(() => import("@/features/banking/CardsScreen").then(module => ({ default: module.CardsScreen })));
const Upi = lazy(() => import("@/features/banking/UpiScreen").then(module => ({ default: module.UpiScreen })));
const Payments = lazy(() => import("@/features/banking/PaymentsScreen").then(module => ({ default: module.PaymentsScreen })));
const SmsReader = lazy(() => import("@/screens/SmsReaderScreen").then(module => ({ default: module.SmsReaderScreen })));

type Destination = MobileTabId | PaymentPage | "accounts" | "deposit" | "withdraw" | "send" | "services" | "beneficiaries" | "insights" | "disputes" | "pin" | "sms";
interface Route {
  page: Destination;
  entry?: number;
  account?: number;
  accountHistory?: boolean;
  activityTab?: "transactions" | "notifications";
}

const directory = [
  { page: "send", label: "Send money", icon: Banknote },
  { page: "scan", label: "Scan & Pay", icon: ScanLine },
  { page: "requests", label: "Request money", icon: HandCoins },
  { page: "deposit", label: "Deposit cash", icon: ArrowDownToLine },
  { page: "withdraw", label: "Withdraw cash", icon: ArrowUpFromLine },
  { page: "bills", label: "Pay bills", icon: Receipt },
  { page: "bank", label: "Bank transfer", icon: Landmark },
  { page: "accounts", label: "Accounts & statements", icon: Wallet },
  { page: "cards", label: "Virtual cards", icon: CreditCard },
  { page: "mandates", label: "Autopay", icon: History },
  { page: "beneficiaries", label: "Saved recipients", icon: Users },
  { page: "transfers", label: "Transfer history", icon: List },
  { page: "insights", label: "Insights", icon: ChartNoAxesCombined },
  { page: "disputes", label: "Disputes", icon: Shield },
  { page: "sms", label: "Android SMS reader", icon: Smartphone },
] as const;

function AppContent() {
  const { user, isHydrating, sessionState, restoreSession } = useAuth();
  const [auth, setAuth] = useState<"login" | "register">();
  if (isHydrating) return <div className="m-auto p-6" role="status">Opening Kama…</div>;
  if (!user) return <div className="flex flex-1 flex-col">
    {sessionState && <div className="bank-error m-4 mt-[max(1rem,env(safe-area-inset-top))]" role="status">
      {sessionState === "expired" ? "Your session has expired. Sign in again to continue." : <>
        Kama could not restore your session. Check your connection. <Button variant="outline" onClick={restoreSession}>Retry</Button>
      </>}
    </div>}
    {auth ? <AuthScreen initialMode={auth} onBack={() => setAuth(undefined)} />
      : <OnboardingScreen onGetStarted={() => setAuth("register")} onSignIn={() => setAuth("login")} />}
  </div>;
  return <BankingApp key={user.username} />;
}

function BankingApp() {
  const accounts = useBankData<AccountInfo[]>("/accounts");
  const pin = useBankData<PinStatus>("/auth/transaction-pin");
  const [route, setRoute] = useState<Route>({ page: "home" });
  const [setup, setSetup] = useState<"account" | "pin">();
  const [setupDone, setSetupDone] = useState(false);
  const [disputeEntry, setDisputeEntry] = useState<Transaction>();
  const [activityMounted, setActivityMounted] = useState(false);
  const [activityTab, setActivityTab] = useState<"transactions" | "notifications">("transactions");
  const scrollPositions = useRef(new Map<number, number>());
  const historyDepth = useRef(0);

  useEffect(() => {
    history.replaceState({ kamaRoute: { page: "home" }, depth: 0 }, "");
    const onPop = (event: PopStateEvent) => {
      if (!event.state?.kamaRoute) return;
      historyDepth.current = event.state.depth;
      setRoute(event.state.kamaRoute);
      requestAnimationFrame(() => scrollTo(0, scrollPositions.current.get(event.state.depth) ?? 0));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!accounts.data || !pin.data || setupDone || setup) return;
    if (accounts.data.length === 0) setSetup("account");
    else if (!pin.data.has_pin) setSetup("pin");
    else setSetupDone(true);
  }, [accounts.data, pin.data, setupDone, setup]);

  function go(next: Route | Destination) {
    const destination = typeof next === "string" ? { page: next } : next;
    if (destination.page === "activity" && !destination.account && !destination.entry) {
      setActivityMounted(true);
      setActivityTab(destination.activityTab ?? "transactions");
    }
    if (JSON.stringify(route) === JSON.stringify(destination)) return;
    scrollPositions.current.set(historyDepth.current, window.scrollY);
    historyDepth.current++;
    scrollPositions.current.delete(historyDepth.current);
    history.pushState({ kamaRoute: destination, depth: historyDepth.current }, "");
    setRoute(destination);
    requestAnimationFrame(() => window.scrollTo(0, 0));
  }

  const back = () => historyDepth.current > 0 ? history.back() : go("home");
  const activity = (entry?: number) => go({ page: "activity", entry });
  const dispute = (entry: Transaction) => { setDisputeEntry(entry); go({ page: "disputes", entry: entry.id }); };
  const { page } = route;
  const active = (["home", "activity", "scan", "cards", "profile"] as const).find(item => item === page);

  if (!accounts.data || !pin.data) return <Screen title="Opening Kama">
    <LoadState error={accounts.error ?? pin.error} reload={() => { accounts.reload(); pin.reload(); }} />
  </Screen>;
  if (setup) return <BankingSetup stage={setup} next={() => {
    if (setup === "account") {
      accounts.reload();
      if (!pin.data?.has_pin) { setSetup("pin"); return; }
    }
    setSetupDone(true);
    setSetup(undefined);
  }} />;
  if (!setupDone) return <div className="m-auto p-6" role="status">Opening your accounts…</div>;

  let content;
  switch (page) {
    case "home": content = <HomeScreen onOpenAccounts={() => go("accounts")} onOpenTransfer={() => go("send")}
      onOpenActivity={(tab = "transactions") => go({ page: "activity", activityTab: tab })}
      onOpenProfile={() => go("profile")} onService={go} onTransaction={activity} />; break;
    case "profile": content = <ProfileScreen onOpenSmsReader={() => go("sms")}
      onPin={() => go("pin")} onBeneficiaries={() => go("beneficiaries")} />; break;
    case "accounts":
    case "deposit":
    case "withdraw":
      content = route.account && route.accountHistory
        ? <ActivityScreen account={route.account} back={back} onTransaction={activity} />
        : route.account ? <AccountDetails id={route.account} back={back} history={() => go({ page: "accounts", account: route.account, accountHistory: true })} />
        : <AccountsScreen key={page} initialAction={page === "accounts" ? undefined : page} onBack={back} onDetails={id => go({ page: "accounts", account: id })} />; break;
    case "activity":
      if (route.entry) content = <TransactionDetail id={route.entry} back={back} dispute={dispute} />;
      break;
    case "sms": content = <SmsReader onBack={back} />; break;
    case "send": content = <TransferScreen onBack={back} onSuccess={() => activity()} />; break;
    case "scan": content = <Upi activity={activity} />; break;
    case "cards": content = <Cards activity={activity} />; break;
    case "requests":
    case "mandates":
    case "bills":
    case "bank":
    case "transfers":
      content = <Payments key={page} page={page} back={back} activity={activity} />; break;
    case "pin": content = <PinSettings back={back} />; break;
    case "beneficiaries": content = <Beneficiaries back={back} />; break;
    case "insights": content = <Analytics back={back} />; break;
    case "disputes": content = <Disputes key={route.entry ?? "all"} back={back} entry={route.entry ? disputeEntry : undefined} detail={activity} />; break;
    case "services":
      content = <Screen title="Banking services" back={back}>
        <div className="service-directory">
          {directory.map(({ page: destination, label, icon: Icon }) =>
            <Button variant="ghost" key={destination} onClick={() => go(destination)}><Icon />{label}</Button>
          )}
        </div>
      </Screen>; break;
  }

  return <div className="flex min-w-0 flex-1 flex-col">
    <div className="min-w-0 flex-1">
      {activityMounted && <div hidden={page !== "activity" || Boolean(route.entry)}>
        <ActivityScreen initialTab={activityTab} onTransaction={activity} />
      </div>}
      <Suspense fallback={<div className="p-6" role="status">Loading…</div>}>{content}</Suspense>
    </div>
    {active && !route.entry && <MobileBottomNav activeTab={active} onTabChange={go} />}
  </div>;
}

function App() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    const root = document.documentElement;
    const updateKeyboardInset = () => {
      // Pinch zoom also shrinks the visual viewport. Keep normal browser panning
      // in that case and only lift the sheet for a keyboard at normal scale.
      const inset = Math.abs(viewport.scale - 1) < 0.01
        ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
        : 0;
      root.style.setProperty("--kama-keyboard-inset", `${inset}px`);
    };
    updateKeyboardInset();
    viewport.addEventListener("resize", updateKeyboardInset);
    viewport.addEventListener("scroll", updateKeyboardInset);
    window.addEventListener("resize", updateKeyboardInset);
    return () => {
      viewport.removeEventListener("resize", updateKeyboardInset);
      viewport.removeEventListener("scroll", updateKeyboardInset);
      window.removeEventListener("resize", updateKeyboardInset);
      root.style.removeProperty("--kama-keyboard-inset");
    };
  }, []);

  return (
    <AuthProvider>
      <div className="kama-shell">
        <AppContent />
      </div>
    </AuthProvider>
  );
}

export default App;
