import { invoke } from "@tauri-apps/api/core";

export const androidExport = "__TAURI_INTERNALS__" in window && /Android/i.test(navigator.userAgent);

export async function saveFile(blob: Blob, name: string) {
  if (androidExport) {
    await exportOnAndroid(blob, name, false);
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportOnAndroid(blob: Blob, name: string, share: boolean) {
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read this file."));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.readAsDataURL(blob);
  });
  await invoke("export_banking_file", { payload: { name, data: image, share } });
}
