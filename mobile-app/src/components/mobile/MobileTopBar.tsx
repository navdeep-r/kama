import { Bell } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";

interface MobileTopBarProps {
  displayName: string;
  avatarUrl?: string | null;
  unreadCount?: number;
  onAvatarClick?: () => void;
  onNotificationClick?: () => void;
}

/** Sticky compact mobile top app bar with user greeting and unread notification badge. */
export function MobileTopBar({
  displayName,
  avatarUrl,
  unreadCount = 0,
  onAvatarClick,
  onNotificationClick,
}: MobileTopBarProps) {
  const initials = displayName.slice(0, 2).toUpperCase() || "KM";

  return (
    <header className="sticky top-0 z-20 flex items-center justify-between bg-background/95 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 backdrop-blur-sm">
      <button
        type="button"
        onClick={onAvatarClick}
        className="flex min-h-11 min-w-0 items-center gap-3 rounded-full pr-2 text-left"
      >
        <Avatar className="size-10 shrink-0 border border-border">
          {avatarUrl && (
            <AvatarImage
              src={avatarUrl}
              alt={displayName}
              className="object-cover"
            />
          )}
          <AvatarFallback className="bg-primary/15 text-sm font-semibold text-primary">
            {initials}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 leading-tight">
          <p className="text-xs text-muted-foreground">Welcome back,</p>
          <p className="text-base font-semibold tracking-tight text-foreground [overflow-wrap:anywhere]">
            {displayName}
          </p>
        </div>
      </button>

      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onNotificationClick}
        aria-label="Notifications"
        className="relative size-11 rounded-full bg-card text-foreground active:scale-[0.96]"
      >
        <Bell className="size-5" />
        {unreadCount > 0 && (
          <span className="absolute top-2 right-2 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-4 font-bold text-destructive-foreground ring-2 ring-card">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </Button>
    </header>
  );
}
