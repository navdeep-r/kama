import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { API_BASE_URL, NGROK_HEADERS } from "@/config/env";
import type { Tokens } from "@/types/api";

const STORAGE_BASE_URL = "kama_api_base_url";
const native = "__TAURI_INTERNALS__" in window;
const android = native && /Android/i.test(navigator.userAgent);
let accessToken: string | null = null;
let refreshToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;

export class ApiError extends Error {
  constructor(public status: number, message: string, public fields: Record<string, string> = {}) {
    super(message);
    this.name = "ApiError";
  }
}

export function getApiBaseUrl(): string {
  const override = localStorage.getItem(STORAGE_BASE_URL)?.trim();
  return (override || API_BASE_URL).replace(/\/+$/, "");
}

export function setApiBaseUrlOverride(url: string | null) {
  if (!url?.trim()) localStorage.removeItem(STORAGE_BASE_URL);
  else localStorage.setItem(STORAGE_BASE_URL, url.trim().replace(/\/+$/, ""));
}

export async function storeTokens(tokens: Tokens) {
  if (android && tokens.refresh_token) {
    await invoke("write_refresh_token", { origin: getApiBaseUrl(), token: tokens.refresh_token });
  }
  accessToken = tokens.access_token;
  refreshToken = tokens.refresh_token ?? null;
  localStorage.removeItem("kama_access_token");
  localStorage.removeItem("kama_refresh_token");
}

export async function clearStoredTokens() {
  accessToken = null;
  refreshToken = null;
  localStorage.removeItem("kama_access_token");
  localStorage.removeItem("kama_refresh_token");
  if (android) await invoke("write_refresh_token", { origin: getApiBaseUrl(), token: null });
}

async function transport(path: string, init: RequestInit) {
  const url = getApiBaseUrl() + path;
  const options: RequestInit = { ...init, credentials: !native && path.startsWith("/auth/") ? "include" : "omit" };
  const signal = AbortSignal.timeout?.(20000);
  try {
    return await (native ? tauriFetch : window.fetch)(url, { ...options, signal });
  } catch {
    throw new ApiError(0, "Kama could not reach the server. Check your connection and try again.");
  }
}

async function responseError(res: Response) {
  const value: unknown = await res.json().catch(() => null);
  const detail = value && typeof value === "object" && "detail" in value ? value.detail : null;
  if (typeof detail === "string") return new ApiError(res.status, detail);
  if (Array.isArray(detail)) {
    const fields: Record<string, string> = {};
    for (const item of detail) {
      if (typeof item?.msg === "string") fields[String(item.loc?.at(-1) ?? "input")] = item.msg;
    }
    return new ApiError(res.status, Object.values(fields).join(". ") || "Check the entered values.", fields);
  }
  return new ApiError(res.status, `Kama returned an error (${res.status}).`);
}

function clientHeaders(): Record<string, string> {
  return { "X-Client-Type": native ? "mobile" : "web", ...NGROK_HEADERS };
}

async function mobileRefreshToken() {
  if (refreshToken) return refreshToken;
  if (android) return invoke<string | null>("read_refresh_token", { origin: getApiBaseUrl() });
  return null;
}

async function rotateToken() {
  const token = native ? await mobileRefreshToken() : null;
  if (native && !token) return null;
  const res = await transport("/auth/refresh", {
    method: "POST",
    headers: { ...clientHeaders(), "Content-Type": "application/json" },
    body: token ? JSON.stringify({ refresh_token: token }) : undefined,
  });
  if (res.status === 401) {
    await clearStoredTokens();
    return null;
  }
  if (!res.ok) throw await responseError(res);
  const tokens = await res.json() as Tokens;
  await storeTokens(tokens);
  return tokens.access_token;
}

export function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;
  const rotation = !native && navigator.locks
    ? navigator.locks.request(`kama-refresh-${getApiBaseUrl()}`, rotateToken)
    : rotateToken();
  refreshPromise = rotation.finally(() => { refreshPromise = null; });
  return refreshPromise;
}

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  skipAuth?: boolean;
  headers?: Record<string, string>;
}

async function request(path: string, options: ApiRequestOptions) {
  const { method = "GET", body, idempotencyKey, skipAuth, headers } = options;
  const send = (token: string | null) => {
    const requestHeaders = { ...clientHeaders(), ...headers };
    if (body !== undefined && !(body instanceof FormData)) requestHeaders["Content-Type"] = "application/json";
    if (!skipAuth && token) requestHeaders["Authorization"] = `Bearer ${token}`;
    if (idempotencyKey) requestHeaders["Idempotency-Key"] = idempotencyKey;
    return transport(path, {
      method, headers: requestHeaders,
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const token = accessToken;
  let res = await send(token);
  if (res.status === 401 && !skipAuth && path !== "/auth/password") {
    const next = accessToken && accessToken !== token ? accessToken : await refreshAccessToken();
    if (next) res = await send(next);
    if (res.status === 401) window.dispatchEvent(new Event("kama:session-expired"));
  }
  if (!res.ok) throw await responseError(res);
  return res;
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const res = await request(path, options);
  if (res.status === 204) return undefined as T;
  return res.json();
}

export function apiDownloadText(path: string) {
  return request(path, {});
}

export async function endSession(all: boolean) {
  await request(all ? "/auth/logout-all" : "/auth/logout", { method: "POST" });
  await clearStoredTokens();
}

export function newIdempotencyKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}
