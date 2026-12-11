/** Pull complete SSE events out of a text buffer. `rest` keeps a partial event. */
export function consumeSseBuffer(buffer) {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const events = [];
  let rest = normalized;
  while (true) {
    const split = rest.indexOf("\n\n");
    if (split < 0) break;
    const raw = rest.slice(0, split);
    rest = rest.slice(split + 2);
    const event = parseSseBlock(raw);
    if (event) events.push(event);
  }
  return { events, rest };
}

function parseSseBlock(raw) {
  let event = "message";
  const dataLines = [];
  for (const line of raw.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}
