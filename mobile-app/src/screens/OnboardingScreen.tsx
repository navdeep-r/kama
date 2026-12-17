import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import onboardingVendor from "@/assets/onboarding-vendor.png";

interface OnboardingScreenProps {
  onGetStarted: () => void;
  onSignIn: () => void;
}

export function OnboardingScreen({ onGetStarted, onSignIn }: OnboardingScreenProps) {
  return (
    <div className="flex flex-1 flex-col justify-between gap-6 bg-background px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      {/* Brand header */}
      <header className="flex items-center gap-2.5">
        <img
          src="/logo.png"
          alt="Kama logo"
          className="size-8 rounded-lg object-contain"
        />
        <span className="text-lg font-bold tracking-tight text-foreground">
          Kama
        </span>
      </header>

      {/* Main hero content */}
      <section className="my-auto flex flex-col py-4">
        <h1 className="text-[2rem] leading-tight font-bold tracking-tight text-foreground">Banking with Kama</h1>
        <p className="mt-2.5 text-base leading-relaxed text-muted-foreground">
          Open a sandbox account, pay with a Kama address, and manage your simulated money.
        </p>
        {/* Background-free cutout over subtle primary glow */}
        <div className="relative mt-4 flex h-56 w-full items-end justify-center overflow-hidden">
          <div
            aria-hidden="true"
            className="absolute bottom-2 size-44 rounded-full bg-primary/15 blur-xl"
          />
          <img
            src={onboardingVendor}
            alt="Small business vendor using Kama on smartphone"
            className="relative z-10 h-full w-auto object-contain object-bottom drop-shadow-sm"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-8 bg-gradient-to-t from-background to-transparent"
          />
        </div>

      </section>

      <div className="bank-stack">
        <Button type="button" onClick={onGetStarted}>Get started <ArrowRight size={18} /></Button>
        <Button type="button" variant="ghost" onClick={onSignIn}>Sign in</Button>
      </div>
    </div>
  );
}
