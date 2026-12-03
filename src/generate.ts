import type { Deps } from "./env.ts";
import { newId } from "./money.ts";
import { notify } from "./alerts.ts";
import { track } from "./analytics.ts";
import { dayUtc, iso } from "./config.ts";
import { moderateOutput, moderatePrompt } from "./moderation.ts";

/**
 * Generation hook.
 * `generate()` is the only function to replace when a real model is connected.
 * `runGeneration()` must keep calling moderatePrompt() first and moderateOutput()
 * before anything is shown. This product does not accept photos and has no
 * face-swap path — do not add one.
 *
 * GENERATOR_IMPLEMENTATION stays "mock" until that replacement. Live mode refuses
 * to deliver mock text for a paid credit.
 */
export const GENERATOR_IMPLEMENTATION = "mock" as const;

export type Simulate = "success" | "failure" | "timeout";

export class GenerationError extends Error {
  code: "failure" | "timeout" | "live_mock_blocked";
  constructor(code: "failure" | "timeout" | "live_mock_blocked") {
    super(code);
    this.code = code;
  }
}

export async function generate(input: {
  prompt: string;
  simulate: Simulate | null;
  paymentMode: Deps["paymentMode"];
}): Promise<{ text: string }> {
  if (input.paymentMode === "live" && GENERATOR_IMPLEMENTATION === "mock") {
    throw new GenerationError("live_mock_blocked");
  }
  if (input.simulate === "timeout") throw new GenerationError("timeout");
  if (input.simulate === "failure") throw new GenerationError("failure");
  return {
    text: "Mock result. No model was called. The prompt passed the safety hook and would be sent to the model named in site config once generate() is replaced.",
  };
}

export interface RunInput {
  prompt: string;
  simulate: Simulate | null;
  kind: "free" | "paid";
  orderId: string | null;
  source: string;
  referrer: string;
  path: string;
}

export interface RunResult {
  status: "success" | "failed" | "timeout" | "blocked" | "review" | "cap" | "no_credit" | "not_connected";
  message: string;
  resultText: string | null;
  requestId: string | null;
  credits?: number;
}

async function insertGeneration(
  deps: Deps,
  row: {
    id: string;
    orderId: string | null;
    kind: string;
    status: string;
    prompt: string;
    result: string | null;
    requestId: string | null;
    outputNote: string | null;
  },
): Promise<void> {
  await deps.db.run(
    `INSERT INTO generations (id, order_id, kind, status, prompt, result_text, moderation_request_id, output_moderation, credit_restored, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    row.id,
    row.orderId,
    row.kind,
    row.status,
    row.prompt,
    row.result,
    row.requestId,
    row.outputNote,
    iso(deps.now()),
  );
}

async function restoreCredit(deps: Deps, generationId: string, orderId: string, status: string): Promise<void> {
  await deps.db.transaction(async () => {
    const updated = await deps.db.run(
      `UPDATE generations SET status = ?, credit_restored = 1 WHERE id = ? AND credit_restored = 0`,
      status,
      generationId,
    );
    if (updated.changes === 1) {
      await deps.db.run(`UPDATE orders SET credits = credits + 1 WHERE id = ?`, orderId);
    }
  });
}

export async function runGeneration(deps: Deps, input: RunInput): Promise<RunResult> {
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 4000) {
    return { status: "blocked", message: "Enter a prompt of 1 to 4000 characters.", resultText: null, requestId: null };
  }
  await track(deps, "start", {
    orderId: input.orderId,
    source: input.source,
    referrer: input.referrer,
    path: input.path,
  });

  const verdict = await moderatePrompt(prompt, deps);
  if (verdict.action !== "allow") {
    const status = verdict.action === "block" ? "blocked" : "review";
    await insertGeneration(deps, {
      id: newId(16),
      orderId: input.orderId,
      kind: input.kind,
      status,
      prompt,
      result: null,
      requestId: verdict.requestId,
      outputNote: verdict.reasonCode,
    });
    const message =
      status === "blocked"
        ? "This content doesn't meet our usage guidelines."
        : "This prompt is held for a safety check. Nothing was generated, and no credit was used.";
    return { status, message, resultText: null, requestId: verdict.requestId };
  }

  if (input.kind === "free") {
    const day = dayUtc(deps.now());
    const cap = deps.config.dailySpendCapCents;
    const cost = deps.config.freeGenerationCostCents;
    const row = await deps.db.get<{ total: number }>(
      `SELECT COALESCE(SUM(cost_cents), 0) AS total FROM free_spend WHERE day = ?`,
      day,
    );
    const spent = Number(row?.total ?? 0);
    if (typeof cap !== "number" || typeof cost !== "number" || spent + cost > cap) {
      const notice = await deps.db.run(
        `INSERT INTO spend_cap_notices (day, created_at) VALUES (?, ?) ON CONFLICT(day) DO NOTHING`,
        day,
        iso(deps.now()),
      );
      if (notice.changes === 1) {
        await notify(deps, "spend_cap", { day, capCents: typeof cap === "number" ? cap : 0 });
      }
      return {
        status: "cap",
        message: "Free tries are paused today because the daily spend cap was reached. Paid orders still run.",
        resultText: null,
        requestId: verdict.requestId,
      };
    }
    await deps.db.run(
      `INSERT INTO free_spend (day, cost_cents, created_at) VALUES (?, ?, ?)`,
      day,
      cost,
      iso(deps.now()),
    );
  }

  let orderCredits = 0;
  if (input.kind === "paid") {
    if (!input.orderId) return { status: "no_credit", message: "Missing order.", resultText: null, requestId: null };
    const consumed = await deps.db.run(
      `UPDATE orders SET credits = credits - 1 WHERE id = ? AND credits > 0 AND status = 'paid'`,
      input.orderId,
    );
    if (consumed.changes !== 1) {
      return {
        status: "no_credit",
        message: "This order has no credit left. A failed run puts the credit back; a refund is a separate step.",
        resultText: null,
        requestId: verdict.requestId,
      };
    }
  }

  const generationId = newId(16);
  await insertGeneration(deps, {
    id: generationId,
    orderId: input.orderId,
    kind: input.kind,
    status: "running",
    prompt,
    result: null,
    requestId: verdict.requestId,
    outputNote: null,
  });

  try {
    const output = await generate({
      prompt,
      simulate: deps.paymentMode === "test" ? input.simulate : null,
      paymentMode: deps.paymentMode,
    });
    const screened = moderateOutput(output.text);
    if (!screened.allowed) {
      await failAndMaybeRestore(deps, input, generationId, "failed", screened.note);
      return {
        status: "failed",
        message: "The result was blocked by the output check. A paid credit was restored.",
        resultText: null,
        requestId: verdict.requestId,
      };
    }
    await deps.db.run(
      `UPDATE generations SET status = 'success', result_text = ?, output_moderation = ? WHERE id = ?`,
      output.text,
      screened.note,
      generationId,
    );
    await track(deps, "deliver_success", {
      orderId: input.orderId,
      source: input.source,
      referrer: input.referrer,
      path: input.path,
    });
    if (input.orderId) {
      const order = await deps.db.get<{ credits: number }>(`SELECT credits FROM orders WHERE id = ?`, input.orderId);
      orderCredits = Number(order?.credits ?? 0);
    }
    return {
      status: "success",
      message: "Done. This result stays on this page.",
      resultText: output.text,
      requestId: verdict.requestId,
      credits: orderCredits,
    };
  } catch (error) {
    const code = error instanceof GenerationError ? error.code : "failure";
    const status = code === "timeout" ? "timeout" : "failed";
    if (code === "live_mock_blocked") {
      await failAndMaybeRestore(deps, input, generationId, "failed", "mock_blocked");
      return {
        status: "not_connected",
        message: "Live mode will not deliver the mock generator. Replace generate() before taking live payments.",
        resultText: null,
        requestId: verdict.requestId,
      };
    }
    await failAndMaybeRestore(deps, input, generationId, status, code);
    return {
      status: status === "timeout" ? "timeout" : "failed",
      message:
        status === "timeout"
          ? "The generator timed out. A paid credit was restored."
          : "The generator failed. A paid credit was restored.",
      resultText: null,
      requestId: verdict.requestId,
    };
  }
}

async function failAndMaybeRestore(
  deps: Deps,
  input: RunInput,
  generationId: string,
  status: string,
  note: string,
): Promise<void> {
  if (input.kind === "paid" && input.orderId) {
    await restoreCredit(deps, generationId, input.orderId, status);
    await deps.db.run(`UPDATE generations SET output_moderation = ? WHERE id = ?`, note, generationId);
  } else {
    await deps.db.run(
      `UPDATE generations SET status = ?, output_moderation = ? WHERE id = ?`,
      status,
      note,
      generationId,
    );
  }
  await track(deps, "deliver_fail", {
    orderId: input.orderId,
    source: input.source,
    referrer: input.referrer,
    path: input.path,
  });
  await notify(deps, "deliver_fail", {
    orderId: input.orderId ?? "",
    reason: status,
    kind: input.kind,
  });
}
