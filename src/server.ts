import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { normalizeRecord, OdooClient, type Domain } from "./odoo";

const PARTNER_FIELDS = [
  "id",
  "name",
  "is_company",
  "parent_id",
  "email",
  "phone",
  "website",
  "vat",
  "street",
  "zip",
  "city",
  "country_id",
  "customer_rank",
  "user_id",
  "create_date",
];

const LEAD_FIELDS = [
  "id",
  "name",
  "type",
  "partner_id",
  "partner_name",
  "contact_name",
  "email_from",
  "phone",
  "stage_id",
  "user_id",
  "expected_revenue",
  "create_date",
];

function json(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

/** Odoo stores datetimes as "YYYY-MM-DD HH:MM:SS" in UTC. */
function toOdooDatetime(d: Date): string {
  return d.toISOString().replace("T", " ").slice(0, 19);
}

export function buildServer(odoo: OdooClient): McpServer {
  const server = new McpServer({ name: "odoo-mcp", version: "0.1.0" });

  server.registerTool(
    "list_new_customers",
    {
      title: "Nieuwe klanten",
      description:
        "List customers (res.partner) created in Odoo since a given date, newest first. " +
        "By default only partners flagged as customer (customer_rank > 0) are returned.",
      inputSchema: z.object({
        since: z
          .string()
          .optional()
          .describe("ISO date or datetime (UTC), e.g. 2026-11-01. Defaults to `days` ago."),
        days: z.number().int().min(1).max(3650).default(30).describe("Look-back window when `since` is not given."),
        only_customers: z
          .boolean()
          .default(true)
          .describe("true: only partners with customer_rank > 0. false: every new contact/company."),
        companies_only: z.boolean().default(false).describe("Only return companies, not individual contacts."),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ since, days, only_customers, companies_only, limit, offset }) => {
      try {
        const from = since ? new Date(since) : new Date(Date.now() - days * 86_400_000);
        if (Number.isNaN(from.getTime())) return errorResult(`Invalid date: ${since}`);
        const domain: Domain = [["create_date", ">=", toOdooDatetime(from)]];
        if (only_customers) domain.push(["customer_rank", ">", 0]);
        if (companies_only) domain.push(["is_company", "=", true]);
        const rows = await odoo.searchRead("res.partner", domain, PARTNER_FIELDS, {
          limit,
          offset,
          order: "create_date desc",
        });
        return json({ since: from.toISOString(), count: rows.length, customers: rows.map(normalizeRecord) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "search_customers",
    {
      title: "Klant zoeken",
      description:
        "Search partners (res.partner) by name, e-mail, VAT number or ID. Use this before create_lead to link an existing customer.",
      inputSchema: z.object({
        query: z.string().min(1).optional().describe("Matches name, e-mail or VAT (case-insensitive)."),
        id: z.number().int().positive().optional().describe("Fetch one partner by its Odoo ID."),
        limit: z.number().int().min(1).max(100).default(20),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, id, limit }) => {
      try {
        if (!query && !id) return errorResult("Give a `query` or an `id`.");
        const domain: Domain = id
          ? [["id", "=", id]]
          : ["|", "|", ["name", "ilike", query], ["email", "ilike", query], ["vat", "ilike", query]];
        const rows = await odoo.searchRead("res.partner", domain, PARTNER_FIELDS, { limit, order: "name asc" });
        return json({ count: rows.length, partners: rows.map(normalizeRecord) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "create_lead",
    {
      title: "Lead aanmaken",
      description:
        "Create a lead (or opportunity) in Odoo CRM (crm.lead). Returns the new record's ID. " +
        "Link it to an existing customer with partner_id (find it with search_customers).",
      inputSchema: z.object({
        name: z.string().min(1).describe("Title of the lead, e.g. 'Digitale transformatie - Acme NV'."),
        contact_name: z.string().optional().describe("Name of the contact person."),
        partner_name: z.string().optional().describe("Company name (when no partner_id is given)."),
        email: z.string().email().optional(),
        phone: z.string().optional(),
        website: z.string().optional(),
        description: z.string().optional().describe("Internal notes about the lead."),
        expected_revenue: z.number().min(0).optional(),
        partner_id: z.number().int().positive().optional().describe("ID of an existing res.partner."),
        user_id: z.number().int().positive().optional().describe("ID of the salesperson (res.users)."),
        type: z.enum(["lead", "opportunity"]).default("lead"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      try {
        const vals: Record<string, unknown> = {
          name: input.name,
          type: input.type,
          contact_name: input.contact_name,
          partner_name: input.partner_name,
          email_from: input.email,
          phone: input.phone,
          website: input.website,
          description: input.description,
          expected_revenue: input.expected_revenue,
          partner_id: input.partner_id,
          user_id: input.user_id,
        };
        for (const k of Object.keys(vals)) if (vals[k] === undefined) delete vals[k];
        const id = await odoo.create("crm.lead", vals);
        const [lead] = await odoo.searchRead("crm.lead", [["id", "=", id]], LEAD_FIELDS, { limit: 1 });
        return json({ created: true, id, lead: lead ? normalizeRecord(lead) : null });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "list_recent_leads",
    {
      title: "Recente leads",
      description: "List the most recently created leads/opportunities in Odoo CRM.",
      inputSchema: z.object({
        days: z.number().int().min(1).max(3650).default(30),
        type: z.enum(["lead", "opportunity", "all"]).default("all"),
        limit: z.number().int().min(1).max(200).default(50),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ days, type, limit }) => {
      try {
        const domain: Domain = [["create_date", ">=", toOdooDatetime(new Date(Date.now() - days * 86_400_000))]];
        if (type !== "all") domain.push(["type", "=", type]);
        const rows = await odoo.searchRead("crm.lead", domain, LEAD_FIELDS, { limit, order: "create_date desc" });
        return json({ count: rows.length, leads: rows.map(normalizeRecord) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
