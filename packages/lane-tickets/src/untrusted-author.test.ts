import { describe, expect, it } from "vitest";
import { FakeTicketRepository } from "./fake-repository.js";
import type { MandateCharter } from "./types.js";
import { markTicketUntrustedAuthor, ticketAuthorKey } from "./untrusted-author.js";

function charter(): MandateCharter {
  return {
    purpose: "test",
    principles: ["p"],
    guardrails: {
      allowed_action_categories: ["dev"],
      forbidden_action_categories: [],
      max_auto_risk_tier: "L1",
    },
    cadence: { description: "daily" },
    reporting: { expectations: "none" },
    success_measures: ["ok"],
    review_date: "2026-12-31",
    assigned_principals: ["founder"],
    hard_limits: [],
    soft_constraints: [],
  };
}

describe("untrusted_author on ticket reads", () => {
  it("marks ticket_get and ticket_list when the author key is external", async () => {
    const repo = new FakeTicketRepository();
    const created = await repo.create({
      client_id: "personal-jacky",
      actor: { role: "founder", api_key_id: "bot-key" },
      ticket: {
        project: "p",
        function: "research",
        kind: "mandate",
        title: "Read-only research",
        charter: charter(),
      },
    });
    if (!created.ok) throw new Error(created.error.message);
    const keys = new Set(["bot-key"]);
    const got = await repo.get({
      client_id: "personal-jacky",
      ticket_id: created.value.ticket.id,
      include_events: true,
      external_agent_key_ids: keys,
    });
    if (!got.ok) throw new Error(got.error.message);
    expect(got.value.ticket.untrusted_author).toBe(true);
    expect(got.value.events?.[0]?.untrusted_author).toBe(true);

    const listed = await repo.list({
      client_id: "personal-jacky",
      external_agent_key_ids: keys,
    });
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value.tickets[0]?.untrusted_author).toBe(true);
  });

  it("leaves founder-authored tickets unmarked", async () => {
    const repo = new FakeTicketRepository();
    const created = await repo.create({
      client_id: "personal-jacky",
      actor: { role: "founder", api_key_id: "founder-key" },
      ticket: {
        project: "p",
        function: "research",
        kind: "mandate",
        title: "Founder mandate",
        charter: charter(),
      },
    });
    if (!created.ok) throw new Error(created.error.message);
    const listed = await repo.list({
      client_id: "personal-jacky",
      external_agent_key_ids: new Set(["bot-key"]),
    });
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value.tickets[0]?.untrusted_author).toBeUndefined();
    expect("untrusted_author" in (listed.value.tickets[0] ?? {})).toBe(false);
  });

  it("uses the proposer key for proposals", () => {
    expect(
      ticketAuthorKey({ proposer_api_key_id: "bot" }, [
        { verb: "ticket_create", actor: { api_key_id: "other" } },
      ]),
    ).toBe("bot");
    const marked = markTicketUntrustedAuthor(
      {
        id: "00000000-0000-4000-8000-000000000001",
        client_id: "c",
        project: "p",
        function: "research",
        kind: "decision",
        parent_id: null,
        title: "t",
        status: "proposed",
        source: "native",
        version: 1,
        lease_holder: null,
        lease_expires_at: null,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
      "bot",
      new Set(["bot"]),
    );
    expect(marked.untrusted_author).toBe(true);
  });
});
