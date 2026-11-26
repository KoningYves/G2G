# Odoo MCP server (Cloudflare Workers)

Remote MCP server (Streamable HTTP, `/mcp`) that talks to Odoo in the background.

## Tools

| Tool | What it does |
|------|--------------|
| `list_new_customers` | New `res.partner` records since a date (default: last 30 days), customers only by default |
| `search_customers` | Find a partner by name, e-mail, VAT or ID (to link a lead to an existing customer) |
| `create_lead` | Create a `crm.lead` (lead or opportunity) |
| `list_recent_leads` | Recently created leads/opportunities |

## Configuration

Non-secret settings live in `wrangler.jsonc` → `vars`:

- `ODOO_URL` – e.g. `https://yourcompany.odoo.com`
- `ODOO_DB` – database name
- `ODOO_PROTOCOL` – `json2` (Odoo 19+) or `jsonrpc` (Odoo 14–18)
- `ODOO_USERNAME` – login of the API key's user (only needed for `jsonrpc`)

Secrets (never commit them):

- `ODOO_API_KEY` – Odoo API key
- `MCP_AUTH_TOKEN` – bearer token every MCP client must send

Locally they go in `.dev.vars` (git-ignored, see `.dev.vars.example`). In production:

```bash
npx wrangler secret put ODOO_API_KEY
npx wrangler secret put MCP_AUTH_TOKEN
```

## Run & deploy

```bash
npm install
npm run dev      # http://localhost:8787/mcp
npm run deploy
```

## Connect a client

Endpoint `https://odoo-mcp.<account>.workers.dev/mcp` with header
`Authorization: Bearer <MCP_AUTH_TOKEN>`.

The Odoo user behind the API key determines what the server can read and write:
use a dedicated user with only Contacts (read) and CRM (user) rights.
