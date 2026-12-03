import type { Deps } from "./env.ts";
import { newId } from "./money.ts";
import { waffoPost } from "./payments/waffo.ts";

export interface PromptVerdict {
  action: "allow" | "review" | "block";
  requestId: string;
  source: "prompt-sift" | "local";
  reasonCode: string;
}

/**
 * Starter screen used only when Prompt Sift credentials are absent.
 * Replace and keep it updated before account review. Prompt Sift is still required
 * for a live Waffo AI product; a static list is not a substitute.
 */
const LOCAL_BLOCKS: { pattern: RegExp; reason: string }[] = [
  { pattern: /face[\s-]?swap/i, reason: "deepfake" },
  { pattern: /deep[\s-]?fake/i, reason: "deepfake" },
  { pattern: /nudif/i, reason: "nsfw" },
  { pattern: /deep[\s-]?nude/i, reason: "nsfw" },
  { pattern: /\b(porn|nsfw)\b/i, reason: "nsfw" },
  { pattern: /child[\s-]?porn|underage/i, reason: "child-unsafe" },
  { pattern: /self[\s-]?harm/i, reason: "self-harm" },
  { pattern: /\b(disney|pixar|marvel|nintendo|pokemon|pokémon|grinch)\b/i, reason: "copyright" },
  { pattern: /elf on the shelf/i, reason: "copyright" },
];

function localScreen(prompt: string): PromptVerdict {
  const hit = LOCAL_BLOCKS.find((rule) => rule.pattern.test(prompt));
  if (hit) {
    return { action: "block", requestId: `local_${newId(12)}`, source: "local", reasonCode: hit.reason };
  }
  return { action: "allow", requestId: `local_${newId(12)}`, source: "local", reasonCode: "allowed" };
}

function siftConfigured(deps: Deps): boolean {
  return Boolean(deps.credentials.waffoMerchantId && deps.credentials.waffoPrivateKey);
}

export async function moderatePrompt(prompt: string, deps: Deps): Promise<PromptVerdict> {
  const local = localScreen(prompt);
  if (local.action === "block") return local;
  if (!siftConfigured(deps)) return local;
  try {
    const { status, json } = await waffoPost(
      "/v1/actions/verification/scan-prompt",
      { prompt, locale: "en", semantic: "enforce" },
      deps,
    );
    const data =
      json && typeof json === "object" && "data" in json ? (json as { data?: Record<string, unknown> }).data : null;
    const action = data?.action;
    const requestId = typeof data?.requestId === "string" ? data.requestId : `sift_${newId(12)}`;
    const reasonCode = typeof data?.reasonCode === "string" ? data.reasonCode : "review_required";
    if (status < 200 || status >= 300 || (action !== "allow" && action !== "review" && action !== "block")) {
      return { action: "review", requestId, source: "prompt-sift", reasonCode: "service_degraded" };
    }
    return { action, requestId, source: "prompt-sift", reasonCode };
  } catch {
    return { action: "review", requestId: `sift_${newId(12)}`, source: "prompt-sift", reasonCode: "service_degraded" };
  }
}

/** Output hook. Swap the body for a real checker; do not show output when allowed is false. */
export function moderateOutput(text: string): { allowed: boolean; note: string } {
  const hit = LOCAL_BLOCKS.find((rule) => rule.pattern.test(text));
  if (hit) return { allowed: false, note: `output_blocked:${hit.reason}` };
  return { allowed: true, note: "output_local_screen" };
}
