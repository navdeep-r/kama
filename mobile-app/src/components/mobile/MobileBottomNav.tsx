import {
  Activity,
  Home,
  CircleUserRound,
  CreditCard,
  ScanLine,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type MobileTabId = "home" | "activity" | "scan" | "cards" | "profile";

interface MobileBottomNavProps {
  activeTab: MobileTabId;
  onTabChange: (tab: MobileTabId) => void;
}

const LEFT_TABS: { id: MobileTabId; label: string; icon: typeof Home }[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "activity", label: "Activity", icon: Activity },
];

const RIGHT_TABS: { id: MobileTabId; label: string; icon: typeof Home }[] = [
  { id: "cards", label: "Cards", icon: CreditCard },
  { id: "profile", label: "Profile", icon: CircleUserRound },
];

/** Sticky bottom navigation within the document flow. */
export function MobileBottomNav({
  activeTab,
  onTabChange,
}: MobileBottomNavProps) {
  const renderTab = ({
    id,
    label,
    icon: Icon,
  }: {
    id: MobileTabId;
    label: string;
    icon: typeof Home;
  }) => {
    const isActive = activeTab === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => onTabChange(id)}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1 text-center transition-colors",
          isActive
            ? "font-semibold text-primary"
            : "font-medium text-muted-foreground"
        )}
      >
        <Icon className="size-5" strokeWidth={isActive ? 2.25 : 1.75} />
        <span className="max-w-full text-xs leading-tight [overflow-wrap:anywhere]">{label}</span>
      </button>
    );
  };

  return (
    <nav
      aria-label="Primary navigation"
      className="kama-navigation z-20 shrink-0 border-t border-border bg-background px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="grid grid-cols-5 items-center justify-items-stretch">
        {LEFT_TABS.map(renderTab)}

        <button
          type="button"
          onClick={() => onTabChange("scan")}
          aria-label="Scan & Pay"
          aria-current={activeTab === "scan" ? "page" : undefined}
          className="flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-0.5 text-center font-semibold text-primary"
        >
          <span className="grid min-h-11 w-full max-w-11 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm">
            <ScanLine className="size-5.5" strokeWidth={2.5} />
          </span>
          <span className="max-w-full text-xs leading-tight [overflow-wrap:anywhere]">Scan & Pay</span>
        </button>

        {RIGHT_TABS.map(renderTab)}
      </div>
    </nav>
  );
}
