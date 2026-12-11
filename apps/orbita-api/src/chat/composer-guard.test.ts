import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { shouldSendOnEnter } from "../../public/chat/composer-guard.js";

const chatJs = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../public/chat/chat.js"),
  "utf8",
);

describe("chat composer", () => {
  it("does not send Enter while an IME composition is active", () => {
    const enter = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };
    expect(shouldSendOnEnter({ ...enter, isComposing: true }, false)).toBe(false);
    expect(shouldSendOnEnter({ ...enter, keyCode: 229 }, false)).toBe(false);
    expect(shouldSendOnEnter(enter, true)).toBe(false);
    expect(shouldSendOnEnter(enter, false)).toBe(true);
    expect(shouldSendOnEnter({ ...enter, shiftKey: true }, false)).toBe(false);
  });

  it("updates the thread without rebuilding the textarea", () => {
    const start = chatJs.indexOf("form.onsubmit");
    const end = chatJs.indexOf("function renderShell");
    const submit = chatJs.slice(start, end);
    expect(submit).not.toContain("app.innerHTML");
    expect(submit).not.toContain("renderShell");
    expect(submit).toContain("insertAdjacentHTML");
    expect(chatJs).toContain('if (document.getElementById("draft")) return');
    expect(chatJs).toContain("thread.innerHTML");
    expect(chatJs).toContain("處理中…");
    expect(chatJs).toContain("text/event-stream");
    expect(chatJs).toContain("button.disabled = locked");
    expect(chatJs).toContain("AbortError");
    expect(chatJs).toContain('querySelector(".empty")?.remove()');
  });
});