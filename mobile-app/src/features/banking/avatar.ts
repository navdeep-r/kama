import { useEffect, useState } from "react";
import { apiDownloadText } from "@/lib/api";

export function useAvatar(hasAvatar?: string | null, updatedAt?: string) {
  const [avatar, setAvatar] = useState<string>();
  useEffect(() => {
    if (!hasAvatar) { setAvatar(undefined); return; }
    let active = true;
    let url: string | undefined;
    apiDownloadText("/users/me/avatar")
      .then(response => response.blob())
      .then(blob => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setAvatar(url);
      })
      .catch(() => { if (active) setAvatar(undefined); });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [hasAvatar, updatedAt]);
  return avatar;
}
