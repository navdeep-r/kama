/**
 * Integer paise <-> INR formatting helpers.
 * All monetary amounts from/to the backend are integer paise (e.g. 20000 = ₹200.00).
 */

const wholeRupees = new Intl.NumberFormat("en-IN");

export function formatPaise(paise: number): string {
  if (!Number.isSafeInteger(paise)) return "Amount unavailable";
  const absolute = Math.abs(paise);
  const fraction = absolute % 100;
  const whole = (absolute - fraction) / 100;
  return `${paise < 0 ? "-" : ""}₹${wholeRupees.format(whole)}.${String(fraction).padStart(2, "0")}`;
}

/**
 * Parses a user-entered rupee string (e.g. "250", "250.5", "250.50") into integer paise
 * using string arithmetic (zero floating-point drift). Returns null if invalid or <= 0.
 */
export function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.trim().replace(/,/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;

  const [wholePart, fracPart = ""] = cleaned.split(".");
  const whole = Number.parseInt(wholePart, 10);
  const paise = Number.parseInt(fracPart.padEnd(2, "0"), 10);
  const total = whole * 100 + paise;
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  return total;
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}
