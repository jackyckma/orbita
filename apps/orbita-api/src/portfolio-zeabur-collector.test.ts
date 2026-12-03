import { describe, expect, it } from "vitest";
import { coolifyTokenFromEnv } from "./portfolio-zeabur-collector.js";

describe("coolifyTokenFromEnv", () => {
  const source = { COOLIFY_TOKEN: "Bearer instance-token" } as NodeJS.ProcessEnv;

  it("returns the instance token only for the hub client", () => {
    expect(coolifyTokenFromEnv("personal-jacky", "personal-jacky", source)).toBe(
      "instance-token",
    );
  });

  it("refuses the instance token for any other client", () => {
    expect(coolifyTokenFromEnv("other-tenant", "personal-jacky", source)).toBeNull();
    expect(coolifyTokenFromEnv("other-tenant", "personal-jacky", {})).toBeNull();
  });
});
