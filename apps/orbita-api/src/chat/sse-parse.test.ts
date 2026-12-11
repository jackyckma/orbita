import { describe, expect, it } from "vitest";
import { consumeSseBuffer } from "../../public/chat/sse-parse.js";

describe("chat SSE parser", () => {
  it("keeps a partial event and then emits tool and done", () => {
    const first = consumeSseBuffer("event: status\ndata: {\"phase\":\"working\"}\n\nevent: tool\ndata: {");
    expect(first.events).toEqual([
      { event: "status", data: "{\"phase\":\"working\"}" },
    ]);
    const second = consumeSseBuffer(
      `${first.rest}"name":"memory_get","success":true}\n\nevent: done\ndata: {"ok":true}\n\n`,
    );
    expect(second.events.map((event) => event.event)).toEqual(["tool", "done"]);
    expect(second.rest).toBe("");
  });

  it("accepts CRLF frames", () => {
    const parsed = consumeSseBuffer("event: tool\r\ndata: {\"name\":\"portfolio_brief\"}\r\n\r\n");
    expect(parsed.events).toEqual([
      { event: "tool", data: "{\"name\":\"portfolio_brief\"}" },
    ]);
  });
});
