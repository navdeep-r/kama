import { useState } from "react";
import { KeyRound, LogOut, Smartphone, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/AuthContext";
import { useAvatar } from "@/features/banking/avatar";
import { ActionForm, LoadState, Screen, dateTime, errorText, textField, useBankData } from "@/features/banking/controls";
import { apiRequest, clearStoredTokens, getApiBaseUrl, setApiBaseUrlOverride } from "@/lib/api";
import type { SessionInfo } from "@/types/api";

interface ProfileScreenProps {
  onOpenSmsReader: () => void;
  onPin: () => void;
  onBeneficiaries: () => void;
}

export function ProfileScreen({ onOpenSmsReader, onPin, onBeneficiaries }: ProfileScreenProps) {
  const { user, logout, logoutAll, refreshProfile } = useAuth();
  const avatar = useAvatar(user?.avatar_url, user?.updated_at);
  const sessions = useBankData<SessionInfo[]>("/auth/sessions");
  const [status, setStatus] = useState("");
  const [working, setWorking] = useState(false);
  const [hide, setHide] = useState(() => localStorage.getItem("kama-hide-balance") === "yes");

  async function signOut(all: boolean) {
    if (working || (all && !window.confirm("Sign out from every device?"))) return;
    setWorking(true);
    try { await (all ? logoutAll() : logout()); }
    catch (cause) { setStatus(errorText(cause)); }
    finally { setWorking(false); }
  }

  return <Screen title="Profile">
    <div className="bank-stack">
      <div className="profile-identity">
        {avatar ? <img src={avatar} alt="" /> : <span aria-hidden>{user?.username.slice(0, 2).toUpperCase()}</span>}
        <div><h2>{user?.full_name || user?.username}</h2><p>@{user?.username}</p><p className="bank-muted">{user?.email}</p></div>
      </div>
      {status && <p role="status">{status}</p>}
      <ActionForm label="Save profile" submit={async form => {
        const values = {
          full_name: textField(form, "name") || null, phone_number: textField(form, "phone") || null,
        };
        await apiRequest("/users/me", { method: "PATCH", body: values });
        await refreshProfile();
        setStatus("Profile saved.");
      }}>
        <label>Full name<input name="name" autoComplete="name" defaultValue={user?.full_name ?? ""} maxLength={100} /></label>
        <label>Phone number<input name="phone" type="tel" autoComplete="tel" placeholder="+91" defaultValue={user?.phone_number ?? ""} /></label>
      </ActionForm>
      <ActionForm label="Upload profile photo" submit={async form => {
        const file = form.get("file");
        if (!(file instanceof File) || !file.size) throw new Error("Choose a photo to upload.");
        await apiRequest("/users/me/avatar", { method: "POST", body: form });
        await refreshProfile();
        setStatus("Profile photo updated.");
      }}>
        <label>Profile photo<input name="file" type="file" accept="image/png,image/jpeg" required /></label>
      </ActionForm>
      <div className="bank-actions">
        <Button variant="outline" onClick={onPin}><KeyRound /> Transaction PIN</Button>
        <Button variant="outline" onClick={onBeneficiaries}><Users /> Saved recipients</Button>
        <Button variant="outline" onClick={onOpenSmsReader}><Smartphone /> Android SMS reader</Button>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={hide} onChange={event => {
        setHide(event.target.checked);
        localStorage.setItem("kama-hide-balance", event.target.checked ? "yes" : "no");
      }} /> Hide balance on Home</label>
      <h2>Change password</h2>
      <ActionForm label="Update password and sign out" submit={async form => {
        await apiRequest("/auth/password", { method: "PUT", body: {
          current_password: String(form.get("current") ?? ""), new_password: String(form.get("new") ?? ""),
        } });
        await clearStoredTokens();
        window.dispatchEvent(new Event("kama:session-expired"));
      }}>
        <label>Current password<input name="current" type="password" autoComplete="current-password" required /></label>
        <label>New password<input name="new" type="password" minLength={8} maxLength={256} autoComplete="new-password" required /></label>
      </ActionForm>
      <h2>Active sessions</h2>
      {!sessions.data ? <LoadState error={sessions.error} reload={sessions.reload} /> : <ul className="bank-list">
        {sessions.data.map(session => <li key={session.id}>
          <div><strong className="capitalize">{session.client}</strong><p>{session.user_agent || "Device session"}</p>
            <p>Started {dateTime(session.created_at)}</p><p>Expires {dateTime(session.expires_at)}</p></div>
          <Button variant="destructive" onClick={async () => {
            if (working || !window.confirm("Revoke this session?")) return;
            setWorking(true);
            try {
              await apiRequest(`/auth/sessions/${session.id}`, { method: "DELETE" });
              await refreshProfile();
              sessions.reload();
            } catch (cause) { setStatus(errorText(cause)); }
            finally { setWorking(false); }
          }} disabled={working}>Revoke session</Button>
        </li>)}
        {!sessions.data.length && <li>No active sessions returned.</li>}
      </ul>}
      <details>
        <summary className="py-3">Sandbox server settings</summary>
        <ActionForm label="Sign out and change server" submit={async form => {
          const next = new URL(textField(form, "server"));
          if (next.protocol !== "https:" && next.protocol !== "http:") throw new Error("Enter an HTTP or HTTPS server URL.");
          if (next.username || next.password || next.search || next.hash) throw new Error("Use a server URL without credentials, a query, or a fragment.");
          if (!window.confirm("Change the sandbox server and sign out of your current session?")) return;
          await logout();
          setApiBaseUrlOverride(next.href);
        }}>
          <label>Backend API URL<input name="server" type="url" defaultValue={getApiBaseUrl()} required /></label>
        </ActionForm>
      </details>
      <div className="bank-actions">
        <Button disabled={working} variant="outline" onClick={() => signOut(false)}><LogOut /> Sign out</Button>
        <Button disabled={working} variant="destructive" onClick={() => signOut(true)}>Sign out all devices</Button>
      </div>
    </div>
  </Screen>;
}
