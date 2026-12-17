import { useState, type FormEvent } from "react";
import { ArrowLeft, Lock, Mail, ShieldCheck, User, Zap } from "lucide-react";
import authHero from "@/assets/auth-hero.png";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/context/AuthContext";
import { ApiError } from "@/lib/api";

interface AuthScreenProps {
  onBack?: () => void;
  initialMode?: "login" | "register";
}

/** Branded mobile authentication screen with top hero illustration and docked form sheet. */
export function AuthScreen({ onBack, initialMode = "login" }: AuthScreenProps) {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<"login" | "register">(initialMode);

  const [identifier, setIdentifier] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.status === 401 ? "Username or password is incorrect." : err.message
          : "Unable to reach the server. Check your connection."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^[a-zA-Z0-9_]{3,255}$/.test(username.trim())) {
      setError(
        "Username must be at least 3 characters (letters, numbers, underscores)."
      );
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
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to create account. Check your connection."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col bg-gradient-to-b from-primary/10 via-primary/5 to-background text-foreground">
      {/* Top Hero Header */}
      <div className="px-5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-5">
        <header className="flex items-center justify-between">
          {onBack ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onBack}
              aria-label="Back"
              className="size-10 rounded-full bg-background/80 active:scale-[0.96]"
            >
              <ArrowLeft className="size-5" />
            </Button>
          ) : (
            <div className="size-10" />
          )}
          <div className="flex items-center gap-2">
            <img
              src="/logo.png"
              alt="Kama logo"
              className="size-7 rounded-lg object-contain"
            />
            <span className="text-base font-bold tracking-tight">Kama</span>
          </div>
          <div className="size-10" />
        </header>

        <div className="relative mt-3 flex flex-col items-center text-center">
          <div className="relative flex h-28 items-center justify-center">
            <div
              aria-hidden="true"
              className="absolute size-24 rounded-full bg-primary/20 blur-xl"
            />
            <img
              src={authHero}
              alt="Kama secure banking"
              className="relative z-10 h-full w-auto object-contain drop-shadow-sm"
            />
          </div>

          <h1 className="mt-3 text-xl font-bold tracking-tight">
            {mode === "login" ? "Welcome back to Kama" : "Open your Kama account"}
          </h1>
          <p className="mt-1 max-w-[280px] text-xs leading-relaxed text-muted-foreground">
            {mode === "login"
              ? "Access your INR accounts, instant transfers, and real-time spending insights."
              : "Set up your secure INR banking profile in under a minute."}
          </p>

          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background/90 px-2.5 py-1 text-[11px] font-medium text-foreground">
              <Zap className="size-3 text-primary" />
              Instant INR
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background/90 px-2.5 py-1 text-[11px] font-medium text-foreground">
              <ShieldCheck className="size-3 text-primary" />
              Session Protected
            </span>
          </div>
        </div>
      </div>

      {/* Docked Bottom Form Sheet */}
      <main className="flex-1 rounded-t-3xl border-t border-border bg-card px-5 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-lg">
        <Tabs
          value={mode}
          onValueChange={(v) => {
            setMode(v as "login" | "register");
            setError(null);
          }}
        >
          <TabsList className="w-full bg-background">
            <TabsTrigger value="login">Sign In</TabsTrigger>
            <TabsTrigger value="register">Register</TabsTrigger>
          </TabsList>

          {error && (
            <div role="alert" className="mt-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive">
              {error}
            </div>
          )}

          <TabsContent value="login" className="mt-3">
            <form onSubmit={handleLogin} className="space-y-4">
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
                    type="password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="h-11 rounded-xl bg-background pl-9"
                  />
                </div>
              </div>

              <Button
                type="submit"
                disabled={isSubmitting}
                className="mt-1 h-12 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-sm active:scale-[0.98]"
              >
                {isSubmitting ? "Signing in..." : "Sign In"}
              </Button>
            </form>
          </TabsContent>

          <TabsContent value="register" className="mt-3">
            <form onSubmit={handleRegister} className="space-y-3.5">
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

              <div className="space-y-1.5">
                <Label htmlFor="reg-password" className="text-xs font-medium">
                  Password (8+ characters)
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
                  <Input
                    id="reg-password"
                    type="password"
                    value={registerPassword}
                    onChange={(e) => setRegisterPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="h-11 rounded-xl bg-background pl-9"
                  />
                </div>
              </div>

              <Button
                type="submit"
                disabled={isSubmitting}
                className="mt-1 h-12 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-sm active:scale-[0.98]"
              >
                {isSubmitting ? "Creating account..." : "Create Account"}
              </Button>
            </form>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
