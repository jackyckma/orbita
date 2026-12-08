/** Server-wide MCP initialize instructions (always set, including when tickets are off). */
export const ORBITA_MCP_SERVER_INSTRUCTIONS = `Orbita agent runtime MCP. call orbita_start_here first in every session. It returns this tenant's hub/start-here memory and the other tools. Use orbita_whoami for client_id, scopes, and (when tickets are enabled) ticket role and mandate bindings.

Executors find work with ticket_list for the mandates on this key. If that list is empty, exit immediately. executor_list and executor_get describe dispatch (push vs pull). Pull executors poll on their cadence and do not wait.

Tickets (when enabled): read your mandate charter with ticket_get before acting; never mutate work when the mandate is not active. Executors: to suggest a change or ask for something, use ticket_propose — never instruct another bot directly; the integrator answers via ticket_resolve.

See https://get-orbita.com/docs/ticket-executors for executor guidance.`;
