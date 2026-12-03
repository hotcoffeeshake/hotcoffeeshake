export function formatUsd(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}USD ${(abs / 100).toFixed(2)}`;
}

export function centsToDisplay(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** Parse a provider display amount ("1.00") into cents. Rejects anything else. */
export function displayToCents(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value !== "string") return null;
  if (!/^\d+\.\d{2}$/.test(value)) return null;
  const [whole, frac] = value.split(".");
  const cents = Number(whole) * 100 + Number(frac);
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

export function newId(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = "";
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  for (const byte of buf) out += alphabet[byte % alphabet.length];
  return out;
}
