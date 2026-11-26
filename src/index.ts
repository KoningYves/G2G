import { createMcpHandler } from "agents/mcp/server";
import { OdooClient, type OdooProtocol } from "./odoo";
import { buildServer } from "./server";

export interface Env {
  ODOO_URL: string;
  ODOO_DB: string;
  ODOO_USERNAME?: string;
  ODOO_PROTOCOL?: OdooProtocol;
  /** Secret: Odoo API key. */
  ODOO_API_KEY: string;
  /** Secret: bearer token MCP clients must send in the Authorization header. */
  MCP_AUTH_TOKEN: string;
}

async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  if (!env.MCP_AUTH_TOKEN) return false;
  const header = request.headers.get("Authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "");
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(token)),
    crypto.subtle.digest("SHA-256", enc.encode(env.MCP_AUTH_TOKEN)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return new Response("Odoo MCP server. Endpoint: /mcp", { headers: { "Content-Type": "text/plain" } });
    }
    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });

    // Let CORS preflight through; everything else needs the bearer token.
    if (request.method !== "OPTIONS" && !(await isAuthorized(request, env))) {
      return new Response("Unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="odoo-mcp"' },
      });
    }

    let odoo: OdooClient;
    try {
      odoo = new OdooClient({
        url: env.ODOO_URL,
        db: env.ODOO_DB,
        apiKey: env.ODOO_API_KEY,
        username: env.ODOO_USERNAME,
        protocol: env.ODOO_PROTOCOL === "jsonrpc" ? "jsonrpc" : "json2",
      });
    } catch (err) {
      return new Response(err instanceof Error ? err.message : "Odoo misconfigured", { status: 500 });
    }

    return createMcpHandler(() => buildServer(odoo), { route: "/mcp" })(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
