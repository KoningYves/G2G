/**
 * Minimal Odoo client for Cloudflare Workers.
 *
 * Supports two protocols:
 *  - "json2"   : the JSON-2 API of Odoo 19+ (`/json/2/<model>/<method>`, bearer API key)
 *  - "jsonrpc" : the classic `/jsonrpc` endpoint (Odoo 14-18), API key used as password
 */

export type OdooProtocol = "json2" | "jsonrpc";

export interface OdooConfig {
  url: string;
  db: string;
  apiKey: string;
  /** Login (e-mail) of the Odoo user that owns the API key. Required for "jsonrpc". */
  username?: string;
  protocol: OdooProtocol;
}

export type Domain = unknown[];

export class OdooError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "OdooError";
  }
}

export class OdooClient {
  private uid?: number;

  constructor(private readonly cfg: OdooConfig) {
    if (!cfg.url || !cfg.db || !cfg.apiKey) {
      throw new OdooError("Odoo is not configured: ODOO_URL, ODOO_DB and ODOO_API_KEY are required.");
    }
    if (cfg.protocol === "jsonrpc" && !cfg.username) {
      throw new OdooError("ODOO_USERNAME is required when ODOO_PROTOCOL is 'jsonrpc'.");
    }
  }

  private get baseUrl(): string {
    return this.cfg.url.replace(/\/+$/, "");
  }

  async searchRead<T = Record<string, unknown>>(
    model: string,
    domain: Domain,
    fields: string[],
    opts: { limit?: number; offset?: number; order?: string } = {},
  ): Promise<T[]> {
    return this.call<T[]>(model, "search_read", [], {
      domain,
      fields,
      limit: opts.limit,
      offset: opts.offset ?? 0,
      order: opts.order,
    });
  }

  async create(model: string, vals: Record<string, unknown>): Promise<number> {
    const result = await this.call<number | number[]>(model, "create", [[vals]], { vals_list: [vals] });
    const id = Array.isArray(result) ? result[0] : result;
    if (typeof id !== "number") throw new OdooError(`Unexpected create() result: ${JSON.stringify(result)}`);
    return id;
  }

  /**
   * @param rpcArgs   positional args for the jsonrpc protocol
   * @param kwargs    named args (json2 body; jsonrpc kwargs). For json2, positional
   *                  args are expressed as named args (e.g. `vals_list`).
   */
  private async call<T>(
    model: string,
    method: string,
    rpcArgs: unknown[],
    kwargs: Record<string, unknown>,
  ): Promise<T> {
    const clean = Object.fromEntries(Object.entries(kwargs).filter(([, v]) => v !== undefined));
    return this.cfg.protocol === "json2"
      ? this.callJson2<T>(model, method, clean)
      : this.callJsonRpc<T>(model, method, rpcArgs, rpcArgs.length ? omit(clean, "vals_list") : clean);
  }

  private async callJson2<T>(model: string, method: string, body: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${this.baseUrl}/json/2/${model}/${method}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `bearer ${this.cfg.apiKey}`,
        "X-Odoo-Database": this.cfg.db,
        "User-Agent": "odoo-mcp-worker",
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new OdooError(`Odoo returned non-JSON (HTTP ${res.status}): ${text.slice(0, 300)}`, res.status);
    }
    if (!res.ok) {
      const msg = (data as { message?: string } | null)?.message ?? text.slice(0, 300);
      throw new OdooError(`Odoo ${model}.${method} failed (HTTP ${res.status}): ${msg}`, res.status);
    }
    return data as T;
  }

  private async rpc<T>(service: string, method: string, args: unknown[]): Promise<T> {
    const res = await fetch(`${this.baseUrl}/jsonrpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "odoo-mcp-worker" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "call", id: Date.now(), params: { service, method, args } }),
    });
    if (!res.ok) throw new OdooError(`Odoo JSON-RPC HTTP ${res.status}`, res.status);
    const data = (await res.json()) as { result?: T; error?: { message: string; data?: { message?: string } } };
    if (data.error) throw new OdooError(`Odoo: ${data.error.data?.message ?? data.error.message}`);
    return data.result as T;
  }

  private async callJsonRpc<T>(
    model: string,
    method: string,
    args: unknown[],
    kwargs: Record<string, unknown>,
  ): Promise<T> {
    if (this.uid === undefined) {
      const uid = await this.rpc<number | false>("common", "authenticate", [
        this.cfg.db,
        this.cfg.username,
        this.cfg.apiKey,
        {},
      ]);
      if (!uid) throw new OdooError("Odoo authentication failed: check ODOO_DB, ODOO_USERNAME and ODOO_API_KEY.");
      this.uid = uid;
    }
    return this.rpc<T>("object", "execute_kw", [
      this.cfg.db,
      this.uid,
      this.cfg.apiKey,
      model,
      method,
      args,
      kwargs,
    ]);
  }
}

function omit(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const { [key]: _, ...rest } = obj;
  return rest;
}

/** Turns Odoo many2one values `[id, "Name"]` into `{ id, name }` and `false` into `null`. */
export function normalizeRecord(rec: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (v === false) out[k] = null;
    else if (Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "string")
      out[k] = { id: v[0], name: v[1] };
    else out[k] = v;
  }
  return out;
}
