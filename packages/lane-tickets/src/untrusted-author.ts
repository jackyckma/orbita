import type { TicketEventRecord, TicketRecord } from "./repository/index.js";

export function ticketAuthorKey(
  ticket: { proposer_api_key_id?: string },
  events: Array<{ verb: string; actor: { api_key_id?: string } }>,
): string | undefined {
  return (
    ticket.proposer_api_key_id ??
    events.find((event) => event.verb === "ticket_create")?.actor.api_key_id
  );
}

export function markTicketUntrustedAuthor(
  ticket: TicketRecord,
  authorKey: string | undefined,
  externalAgentKeyIds: ReadonlySet<string> | undefined,
): TicketRecord {
  if (
    !externalAgentKeyIds ||
    externalAgentKeyIds.size === 0 ||
    !authorKey ||
    !externalAgentKeyIds.has(authorKey) ||
    ticket.untrusted_author === true
  ) {
    return ticket;
  }
  return { ...ticket, untrusted_author: true };
}

export function markEventUntrustedAuthor(
  event: TicketEventRecord,
  externalAgentKeyIds: ReadonlySet<string> | undefined,
): TicketEventRecord {
  const authorKey = event.actor.api_key_id;
  if (
    !externalAgentKeyIds ||
    externalAgentKeyIds.size === 0 ||
    !authorKey ||
    !externalAgentKeyIds.has(authorKey) ||
    event.untrusted_author === true
  ) {
    return event;
  }
  return { ...event, untrusted_author: true };
}
