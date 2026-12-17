import { useEffect, useRef, useState } from "react";
import { Camera, Flashlight, ImagePlus } from "lucide-react";
import decodeQr from "jsqr";
import { toDataURL } from "qrcode";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/api";
import type { AccountInfo } from "@/types/api";
import type { UpiHandleInfo, UpiQrParsed, UpiQrPayload, UpiResolution } from "@/types/banking";
import { AccountSelect, ActionForm, AmountField, LoadState, Screen, accountLabel, amountFrom, errorText, notifyBankingChange, textField, useBankData } from "./controls";
import { androidExport, exportOnAndroid, saveFile } from "./export";
import { PaymentReview, type Payment } from "./PaymentReview";

type TorchTrack = Omit<MediaStreamTrack, "getCapabilities"> & { getCapabilities(): MediaTrackCapabilities & { torch?: boolean } };

function decodeImage(source: CanvasImageSource, width: number, height: number, canvas: HTMLCanvasElement) {
  const reduction = Math.max(1, width / 960, height / 960);
  canvas.width = width / reduction;
  canvas.height = height / reduction;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("The image could not be read.");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const data = context.getImageData(0, 0, canvas.width, canvas.height);
  return decodeQr(data.data, data.width, data.height)?.data;
}

function Scanner({ resolve }: { resolve: (uri: string) => Promise<void> }) {
  const video = useRef<HTMLVideoElement>(null);
  const resolver = useRef(resolve);
  resolver.current = resolve;
  const [scan, setScan] = useState(false);
  const [error, setError] = useState("");
  const [track, setTrack] = useState<TorchTrack>();
  const [torch, setTorch] = useState(false);

  useEffect(() => {
    if (!scan) return;
    let active = true;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    const canvas = document.createElement("canvas");
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is unavailable here. Import a QR image or enter the Kama VPA.");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } });
        if (!active || !video.current) {
          stream.getTracks().forEach(item => item.stop());
          return;
        }
        video.current.srcObject = stream;
        await video.current.play();
        if (!active) return;
        setTrack(stream.getVideoTracks()[0] as TorchTrack);
        timer = window.setInterval(() => {
          const element = video.current;
          if (!element?.videoWidth) return;
          try {
            const uri = decodeImage(element, element.videoWidth, element.videoHeight, canvas);
            if (!uri) return;
            window.clearInterval(timer);
            setScan(false);
            void resolver.current(uri).catch(cause => setError(errorText(cause)));
          } catch (cause) {
            setScan(false);
            setError(errorText(cause));
          }
        }, 230);
      } catch (cause) {
        if (!active) return;
        setScan(false);
        setError(cause instanceof DOMException && (cause.name === "NotAllowedError" || cause.name === "SecurityError")
          ? "Camera permission is off. Allow camera access in your app or browser settings, or import a QR image."
          : errorText(cause));
      }
    }
    const stopWhenHidden = () => { if (document.hidden) setScan(false); };
    document.addEventListener("visibilitychange", stopWhenHidden);
    void start();
    return () => {
      active = false;
      window.clearInterval(timer);
      stream?.getTracks().forEach(item => item.stop());
      setTrack(undefined);
      setTorch(false);
      document.removeEventListener("visibilitychange", stopWhenHidden);
    };
  }, [scan]);

  async function importImage(file?: File) {
    if (!file) return;
    setScan(false);
    setError("");
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const uri = decodeImage(bitmap, bitmap.width, bitmap.height, document.createElement("canvas"));
        if (!uri) throw new Error("No readable QR code was found in this image.");
        await resolve(uri);
      } finally { bitmap.close(); }
    } catch (cause) { setError(errorText(cause)); }
  }

  return <div className="bank-stack">
    {scan && <div className="qr-view"><video ref={video} playsInline muted /><div aria-hidden /></div>}
    <div className="bank-actions">
      <Button variant="outline" onClick={() => { setError(""); setScan(!scan); }}><Camera /> {scan ? "Stop camera" : "Scan with camera"}</Button>
      {track?.getCapabilities?.().torch && <Button aria-pressed={torch} variant="outline" onClick={async () => {
        try {
          await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
          setTorch(!torch);
        } catch (cause) { setError(errorText(cause)); }
      }}><Flashlight /> Flashlight</Button>}
      <label className="qr-import"><ImagePlus size={16} /> Import QR image
        <input type="file" accept="image/*" className="sr-only" onChange={event => {
          void importImage(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }} />
      </label>
    </div>
    {error && <p role="alert" className="bank-error">{error}</p>}
  </div>;
}

export function UpiScreen({ activity }: { activity: (entry?: number) => void }) {
  const accounts = useBankData<AccountInfo[]>("/accounts");
  const [mode, setMode] = useState<"pay" | "receive">("pay");
  const [recipient, setRecipient] = useState<(UpiResolution & { amount?: number | null; note?: string | null })>();
  const [payment, setPayment] = useState<Payment>();
  const active = (accounts.data ?? []).filter(item => item.status === "active");

  async function readQr(uri: string) {
    const parsed = await apiRequest<UpiQrParsed>("/upi/qr/parse", { method: "POST", body: { uri } });
    const identity = await apiRequest<UpiResolution>(`/upi/resolve?vpa=${encodeURIComponent(parsed.vpa)}`);
    setRecipient({ ...identity, amount: parsed.amount, note: parsed.note });
  }

  if (payment) return <PaymentReview payment={payment} back={() => setPayment(undefined)}
    done={() => { setPayment(undefined); setRecipient(undefined); }} activity={activity} />;
  return <Screen title={mode === "pay" ? "Scan & Pay" : "Receive money"}>
    <div className="bank-stack">
      <p className="bank-muted">Kama @kama addresses work within the sandbox.</p>
      <div className="bank-actions">
        <Button aria-pressed={mode === "pay"} variant={mode === "pay" ? "default" : "outline"} onClick={() => setMode("pay")}>Pay with UPI</Button>
        <Button aria-pressed={mode === "receive"} variant={mode === "receive" ? "default" : "outline"} onClick={() => setMode("receive")}>Receive money</Button>
      </div>
      {!accounts.data ? <LoadState error={accounts.error} reload={accounts.reload} /> : mode === "receive"
        ? <Receive accounts={active} />
        : recipient ? <ActionForm label="Review UPI payment" submit={form => {
          const amount = amountFrom(form);
          const from_account_id = Number(form.get("account"));
          const description = textField(form, "description") || null;
          setPayment({
            title: "Kama UPI payment", path: "/upi/pay", amount,
            recipient: [recipient.full_name || `@${recipient.username}`, recipient.vpa].join(" · "),
            source: accountLabel(active, from_account_id), details: description ?? undefined,
            body: { from_account_id, vpa: recipient.vpa, amount, description },
            challenge: { operation: "upi_pay", from_account_id, vpa: recipient.vpa, amount },
          });
        }}>
          <h2>{recipient.full_name || recipient.username}</h2>
          <p>{recipient.vpa}</p>
          <Button variant="ghost" type="button" onClick={() => setRecipient(undefined)}>Change recipient</Button>
          <AccountSelect accounts={active} label="Pay from" />
          <AmountField value={recipient.amount} />
          <label>Description<input name="description" defaultValue={recipient.note ?? ""} maxLength={255} /></label>
        </ActionForm> : <>
          <Scanner resolve={readQr} />
          <ActionForm label="Find recipient" submit={async form => {
            const vpa = textField(form, "vpa").toLowerCase();
            setRecipient(await apiRequest<UpiResolution>(`/upi/resolve?vpa=${encodeURIComponent(vpa)}`));
          }}>
            <label>Kama VPA<input name="vpa" placeholder="name@kama" autoCapitalize="none" inputMode="email" required minLength={7} maxLength={54} /></label>
          </ActionForm>
        </>}
    </div>
  </Screen>;
}

function Receive({ accounts }: { accounts: AccountInfo[] }) {
  const handles = useBankData<UpiHandleInfo[]>("/upi/handles");
  const [edit, setEdit] = useState(false);
  const [image, setImage] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const active = handles.data?.filter(item => item.status === "active") ?? [];

  async function change(id: number, remove: boolean) {
    if (busy || (remove && !window.confirm("Delete this Kama address?"))) return;
    setBusy(true);
    try {
      await apiRequest(`/upi/handles/${id}${remove ? "" : "/primary"}`, { method: remove ? "DELETE" : "PATCH" });
      setImage("");
      handles.reload();
    } catch (cause) { setStatus(errorText(cause)); }
    finally { setBusy(false); }
  }

  if (!handles.data) return <LoadState error={handles.error} reload={handles.reload} />;
  return <div className="bank-stack">
    {status && <p role="status">{status}</p>}
    <ul className="bank-list">{active.map(handle => <li key={handle.id}>
      <div><strong>{handle.vpa}</strong>{handle.is_primary && <p className="bank-muted">Primary address</p>}</div>
      <div className="bank-actions">
        <Button variant="outline" onClick={async () => {
          try { await navigator.clipboard.writeText(handle.vpa); setStatus("Address copied."); }
          catch (cause) { setStatus(errorText(cause)); }
        }}>Copy</Button>
        {!handle.is_primary && <Button variant="outline" disabled={busy} onClick={() => change(handle.id, false)}>Set primary</Button>}
        <Button variant="destructive" disabled={busy} onClick={() => change(handle.id, true)}>Delete</Button>
      </div>
    </li>)}</ul>
    {edit || !active.length ? <ActionForm label="Create address" submit={async form => {
      await apiRequest("/upi/handles", { method: "POST", body: {
        account_id: Number(form.get("account")), vpa: textField(form, "vpa"), is_primary: !active.length,
      } });
      setEdit(false);
      notifyBankingChange();
    }}>
      <AccountSelect accounts={accounts} />
      <label>New address<input name="vpa" placeholder="name@kama" required autoCapitalize="none" /></label>
    </ActionForm> : <Button variant="outline" onClick={() => setEdit(true)}>Add an address</Button>}
    {active.length > 0 && <ActionForm label="Generate payment QR" submit={async form => {
      const amount = textField(form, "amount") ? amountFrom(form) : null;
      const payload = await apiRequest<UpiQrPayload>("/upi/qr", { method: "POST", body: { vpa: textField(form, "vpa"), amount } });
      setImage(await toDataURL(payload.uri, { width: 480, margin: 3 }));
    }}>
      <label>QR address<select aria-label="QR address" name="vpa" defaultValue={active.find(h => h.is_primary)?.vpa}>{active.map(h => <option key={h.id}>{h.vpa}</option>)}</select></label>
      <label>Request amount (optional)<input inputMode="decimal" name="amount" /></label>
    </ActionForm>}
    {image && <>
      <img className="qr-image" src={image} alt="Kama payment QR code" />
      <Button variant="outline" onClick={async () => {
        try { await saveFile(await (await fetch(image)).blob(), "kama-payment.png"); }
        catch (cause) { setStatus(errorText(cause)); }
      }}>Save QR image</Button>
      {(androidExport || typeof navigator.share === "function") && <Button variant="outline" onClick={async () => {
        try {
          const blob = await (await fetch(image)).blob();
          if (androidExport) {
            await exportOnAndroid(blob, "kama-payment.png", true);
            return;
          }
          const file = new File([blob], "kama-payment.png", { type: "image/png" });
          if (!navigator.canShare?.({ files: [file] })) throw new Error("Image sharing is unavailable. Save the QR image to share it.");
          await navigator.share({ files: [file], title: "Kama payment QR" });
        } catch (cause) {
          if (!(cause instanceof DOMException && cause.name === "AbortError")) setStatus(errorText(cause));
        }
      }}>Share QR image</Button>}
    </>}
  </div>;
}
