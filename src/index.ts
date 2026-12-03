import { handle } from "./app.ts";
import { adaptD1, type D1Like } from "./db.ts";
import { depsFromEnv, type EnvBag } from "./env.ts";

export interface Env extends EnvBag {
  DB: D1Like;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const deps = depsFromEnv(env, adaptD1(env.DB), { assets: env.ASSETS });
    return handle(request, deps);
  },
};
