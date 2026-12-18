import { useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Phone,
  User,
} from "lucide-react";
import authHero from "@/assets/auth-hero.png";
import { MobileSelect } from "@/components/mobile/MobileSelect";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/context/AuthContext";
import { apiRequest, ApiError, getApiBaseUrl, setApiBaseUrlOverride } from "@/lib/api";

interface AuthScreenProps {
  onBack?: () => void;
  initialMode?: "login" | "register";
}

const RECENT_KEY = "kama-recent-customers";

function getRecentCustomers(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function saveRecentCustomer(username: string) {
  try {
    const clean = username.trim();
    if (!clean) return;
    const next = [clean, ...getRecentCustomers().filter((u) => u !== clean)].slice(0, 4);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

const INITIAL_ACCOUNTS = [
  { value: "B:regular_savings", label: "Regular Savings (Code B)" },
  { value: "B:salary", label: "Salary Account (Code B)" },
  { value: "A:jan_dhan", label: "Jan Dhan / PMJDY (Code A)" },
  { value: "C:business_current", label: "Business Current (Code C)" },
  { value: "F:platform_payout", label: "Gig Platform Payout (Code F)" },
  { value: "G:joint", label: "Joint / Family (Code G)" },
];

const INCOME_PATTERNS = [
  { value: "steady", label: "Steady (Salary / Monthly)" },
  { value: "per_task", label: "Per Task / Gig / Daily" },
  { value: "seasonal", label: "Seasonal (Agri / Trade)" },
  { value: "mixed", label: "Mixed / Business" },
];

/** Branded mobile authentication & customer onboarding screen. */
export function AuthScreen({ onBack, initialMode = "login" }: AuthScreenProps) {
  const { login, register, refreshProfile } = useAuth();
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [recentCustomers] = useState<string[]>(() => getRecentCustomers());

  // Login state
  const [identifier, setIdentifier] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [showLoginPw, setShowLoginPw] = useState(false);

  // Register state (full customer profile + initial account type)
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [dob, setDob] = useState("");
  const [stateName, setStateName] = useState("");
  const [pinCode, setPinCode] = useState("");
  const [occupationTag, setOccupationTag] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [showRegPw, setShowRegPw] = useState(false);
  const [accountSelection, setAccountSelection] = useState("B:regular_savings");
  const [incomePattern, setIncomePattern] = useState("steady");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showServerUrl, setShowServerUrl] = useState(false);
  const [serverUrl, setServerUrl] = useState(() => getApiBaseUrl());

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!identifier.trim() || !loginPassword) {
      setError("Enter your username or email and password.");
      return;
    }
    setIsSubmitting(true);
    try {
      await login(identifier, loginPassword);
      saveRecentCustomer(identifier);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.status === 401
            ? "Username or password is incorrect."
            : err.message
          : "Unable to reach the server. Check your connection.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!fullName.trim()) {
      setError("Enter your full name.");
      return;
    }
    if (!/^[a-zA-Z0-9_]{3,255}$/.test(username.trim())) {
      setError("Username must be at least 3 characters (letters, numbers, underscores).");
      return;
    }
    if (!email.trim().includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    if (registerPassword.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setIsSubmitting(true);
    try {
      await register(username, email, registerPassword);
      saveRecentCustomer(username);
      const [account_code, product_type] = accountSelection.split(":");
      await Promise.allSettled([
        apiRequest("/users/me", {
          method: "PATCH",
          body: {
            full_name: fullName.trim(),
            phone_number: phoneNumber.trim() || null,
          },
        }),
        apiRequest("/persons/me", {
          method: "PATCH",
          body: {
            full_name: fullName.trim(),
            income_pattern: incomePattern,
            ...(dob ? { dob } : {}),
            ...(stateName.trim() ? { state: stateName.trim() } : {}),
            ...(pinCode.trim() ? { pin_code: pinCode.trim() } : {}),
            ...(occupationTag.trim() ? { occupation_tag: occupationTag.trim() } : {}),
          },
        }),
        apiRequest("/accounts", {
          method: "POST",
          body: {
            account_code,
            product_type,
            nickname: `${fullName.trim().split(" ")[0]}'s ${product_type.replace(/_/g, " ")}`.slice(0, 64),
          },
        }),
      ]);
      await refreshProfile().catch(() => undefined);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to create account. Check your connection.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col kama-auth">
      {/* Top Hero Header */}
      <div className="px-5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-4">
        <header className="flex items-center justify-between">
          {onBack ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onBack}
              aria-label="Back"
              className="size-10 rounded-full bg-white/10 active:scale-[0.96]"
            >
              <ArrowLeft className="size-5" />
            </Button>
          ) : (
            <div className="size-10" />
          )}
          <div className="flex items-center gap-2">
            <img src="/logo.png" alt="Kama logo" className="size-7 rounded-lg object-contain" />
            <span className="text-base font-bold tracking-tight">Kama</span>
          </div>
          <div className="size-10" />
        </header>

        <div className="relative mt-2 flex flex-col items-center text-center">
          <div className="relative flex h-24 items-center justify-center">
            <div aria-hidden="true" className="absolute size-20 rounded-full bg-primary/20 blur-xl" />
            <img
              src={authHero}
              alt="Kama secure banking"
              className="relative z-10 h-full w-auto object-contain drop-shadow-sm"
            />
          </div>

          <h1 className="mt-2.5 text-[1.7rem] font-medium tracking-tight">
            {mode === "login" ? "Welcome back to Kama" : "Create your profile"}
          </h1>
          <p className="mt-1 max-w-[310px] text-sm leading-relaxed text-white/80">
            {mode === "login"
              ? "Sign in to access your accounts, UPI & QR, loans, and KYC."
              : "Set up your customer profile and open your first INR account."}
          </p>

        </div>
      </div>

      {/* Docked Bottom Form Sheet */}
      <main className="flex-1 rounded-t-3xl bg-background px-5 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-lg">
        <Tabs
          value={mode}
          onValueChange={(v) => {
            setMode(v as "login" | "register");
            setError(null);
          }}
        >
          <TabsList className="grid h-11 w-full grid-cols-2 rounded-full bg-muted p-1">
            <TabsTrigger value="login" className="rounded-lg text-xs font-semibold">
              Sign In
            </TabsTrigger>
            <TabsTrigger value="register" className="rounded-lg text-xs font-semibold">
              New Customer
            </TabsTrigger>
          </TabsList>

          {error && (
            <Alert variant="destructive" className="mt-3 rounded-xl">
              <AlertDescription className="text-xs font-medium">{error}</AlertDescription>
            </Alert>
          )}

          <TabsContent value="login" className="mt-4">
            <form onSubmit={handleLogin} className="space-y-4">
              {recentCustomers.length > 0 && (
                <div className="space-y-1.5">
                  <Label className="text-[11px] text-muted-foreground">Recent customers</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {recentCustomers.map((u) => (
                      <Button
                        key={u}
                        type="button"
                        variant={identifier === u ? "default" : "outline"}
                        size="sm"
                        className="h-8 rounded-full px-3 text-xs"
                        onClick={() => setIdentifier(u)}
                      >
                        @{u}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="login-identifier" className="text-xs font-medium">
                  Username or Email
                </Label>
                <div className="relative">
                  <User className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                  <Input
                    id="login-identifier"
                    type="text"
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="ravi_sharma"
                    className="h-11 rounded-xl bg-background pl-9"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="login-password" className="text-xs font-medium">
                  Password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                  <Input
                    id="login-password"
                    type={showLoginPw ? "text" : "password"}
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="h-11 rounded-xl bg-background pr-11 pl-9"
                  />
                  <button
                    type="button"
                    aria-label={showLoginPw ? "Hide password" : "Show password"}
                    onClick={() => setShowLoginPw((v) => !v)}
                    className="absolute top-1 right-1 grid size-9 place-items-center rounded-lg text-muted-foreground"
                  >
                    {showLoginPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                disabled={isSubmitting}
                className="mt-1 h-12 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-sm active:scale-[0.98]"
              >
                {isSubmitting ? "Signing in…" : "Sign In"}
              </Button>
            </form>
          </TabsContent>

          <TabsContent value="register" className="mt-4">
            <form onSubmit={handleRegister} className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="reg-fullname" className="text-xs font-medium">
                  Full Name
                </Label>
                <Input
                  id="reg-fullname"
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ravi Kumar"
                  className="h-11 rounded-xl bg-background"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <Label htmlFor="reg-username" className="text-xs font-medium">
                    Username
                  </Label>
                  <div className="relative">
                    <User className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                    <Input
                      id="reg-username"
                      type="text"
                      autoCapitalize="none"
                      autoCorrect="off"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="ravi_sharma"
                      className="h-11 rounded-xl bg-background pl-9"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-phone" className="text-xs font-medium">
                    Phone (optional)
                  </Label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                    <Input
                      id="reg-phone"
                      type="tel"
                      inputMode="tel"
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      placeholder="9876543210"
                      className="h-11 rounded-xl bg-background pl-9"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reg-email" className="text-xs font-medium">
                  Email
                </Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                  <Input
                    id="reg-email"
                    type="email"
                    autoCapitalize="none"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="ravi@example.com"
                    className="h-11 rounded-xl bg-background pl-9"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="reg-dob" className="text-xs font-medium">
                    Date of Birth
                  </Label>
                  <Input
                    id="reg-dob"
                    type="date"
                    value={dob}
                    onChange={(e) => setDob(e.target.value)}
                    className="h-11 rounded-xl bg-background"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-occ" className="text-xs font-medium">
                    Occupation
                  </Label>
                  <Input
                    id="reg-occ"
                    type="text"
                    value={occupationTag}
                    onChange={(e) => setOccupationTag(e.target.value)}
                    placeholder="Kirana / Driver / Salaried"
                    className="h-11 rounded-xl bg-background"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <Label htmlFor="reg-state" className="text-xs font-medium">
                    State
                  </Label>
                  <Input
                    id="reg-state"
                    type="text"
                    value={stateName}
                    onChange={(e) => setStateName(e.target.value)}
                    placeholder="Karnataka"
                    className="h-11 rounded-xl bg-background"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-pin" className="text-xs font-medium">
                    PIN Code
                  </Label>
                  <Input
                    id="reg-pin"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={pinCode}
                    onChange={(e) => setPinCode(e.target.value)}
                    placeholder="560001"
                    className="h-11 rounded-xl bg-background"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">Initial Account Type</Label>
                  <MobileSelect
                    ariaLabel="Initial Account Type"
                    value={accountSelection}
                    onValueChange={setAccountSelection}
                    options={INITIAL_ACCOUNTS}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">Income Pattern</Label>
                  <MobileSelect
                    ariaLabel="Income Pattern"
                    value={incomePattern}
                    onValueChange={setIncomePattern}
                    options={INCOME_PATTERNS}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reg-password" className="text-xs font-medium">
                  Password (8+ characters)
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                  <Input
                    id="reg-password"
                    type={showRegPw ? "text" : "password"}
                    value={registerPassword}
                    onChange={(e) => setRegisterPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="h-11 rounded-xl bg-background pr-11 pl-9"
                  />
                  <button
                    type="button"
                    aria-label={showRegPw ? "Hide password" : "Show password"}
                    onClick={() => setShowRegPw((v) => !v)}
                    className="absolute top-1 right-1 grid size-9 place-items-center rounded-lg text-muted-foreground"
                  >
                    {showRegPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                disabled={isSubmitting}
                className="mt-1 h-12 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-sm active:scale-[0.98]"
              >
                {isSubmitting ? "Setting up account…" : "Create Account & Open"}
              </Button>
            </form>
          </TabsContent>
        </Tabs>

        <div className="mt-4 border-t border-border pt-3">
          <button
            type="button"
            onClick={() => setShowServerUrl((v) => !v)}
            aria-expanded={showServerUrl} className="min-h-11 text-sm font-medium text-muted-foreground"
          >
            {showServerUrl ? "Hide server settings" : "Server settings"}
          </button>
          {showServerUrl && (
            <div className="mt-2 flex gap-2">
              <Input
                aria-label="API server URL" value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="https://recipient-gizmo-ecology.ngrok-free.dev"
                className="h-11 flex-1 rounded-xl bg-background text-xs"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setApiBaseUrlOverride(serverUrl);
                  setServerUrl(getApiBaseUrl());
                  setShowServerUrl(false);
                }}
                className="h-11 rounded-xl px-3 text-xs"
              >
                Save
              </Button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
