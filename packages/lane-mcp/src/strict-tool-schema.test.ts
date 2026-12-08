import { describe, expect, it } from "vitest";
import { strictToolInputSchema } from "./strict-tool-schema.js";

describe("strictToolInputSchema", () => {
  it("drops keywords strict validators reject and keeps a type object root", () => {
    const cleaned = strictToolInputSchema({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", format: "uuid", minLength: 1 },
        title: { type: ["string", "null"] },
        frontmatter: { type: "object", additionalProperties: {} },
        actor: {},
        limit: { type: "integer", minimum: 1, exclusiveMinimum: 0 },
      },
      required: ["id"],
    });

    const serialized = JSON.stringify(cleaned);
    expect(serialized).not.toContain("$schema");
    expect(serialized).not.toContain("additionalProperties");
    expect(serialized).not.toContain("exclusiveMinimum");
    expect(cleaned.type).toBe("object");
    expect(cleaned.required).toEqual(["id"]);

    const properties = cleaned.properties as Record<string, Record<string, unknown>>;
    expect(properties.id).toEqual({ type: "string", format: "uuid", minLength: 1 });
    expect(properties.title).toEqual({ type: "string" });
    expect(properties.frontmatter).toEqual({ type: "object" });
    expect(properties.actor).toEqual({ type: "string" });
    expect(properties.limit).toEqual({ type: "integer", minimum: 1 });
  });

  it("forces a non-object root to type object", () => {
    expect(strictToolInputSchema({ type: "string" }).type).toBe("object");
    expect(strictToolInputSchema(null)).toEqual({
      type: "object",
      properties: {},
    });
  });
});
