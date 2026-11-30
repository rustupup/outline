import type Team from "@server/models/Team";
import { DirectionFilter, SortFilter } from "@shared/types";
import { AccessFilterBuilder } from "./AccessFilterBuilder";
import type { UserAccessContext } from "./AccessFilterBuilder";

function ctx(overrides: Partial<UserAccessContext> = {}): UserAccessContext {
  return {
    teamId: "team-1",
    userId: "user-1",
    collectionIds: ["col-1"],
    groupIds: ["grp-1"],
    ...overrides,
  };
}

function team(overrides: Partial<Team> = {}): Team {
  return { id: "team-1", ...overrides } as Team;
}

describe("AccessFilterBuilder", () => {
  const builder = new AccessFilterBuilder();

  describe("buildForUser", () => {
    it("always includes team, deleted, template, and trial filters", () => {
      const filter = builder.buildForUser(ctx(), {});
      expect(filter).toMatch(/teamId = /);
      expect(filter).toMatch(/deletedAt IS NULL/);
      expect(filter).toMatch(/template = false/);
      expect(filter).toMatch(/trialImport = false/);
    });

    it("includes collection OR direct user OR direct group OR own uncollected draft", () => {
      const filter = builder.buildForUser(ctx(), {});
      expect(filter).toMatch(/collectionId IN/);
      expect(filter).toMatch(/directUserIds = /);
      expect(filter).toMatch(/directGroupIds IN/);
      expect(filter).toMatch(/collectionId IS NULL/);
      expect(filter).toMatch(/createdById = /);
      expect(filter).toMatch(/publishedAt IS NULL/);
    });

    it("produces valid syntax with no groups and no collections", () => {
      const filter = builder.buildForUser(
        ctx({ collectionIds: [], groupIds: [] }),
        {}
      );
      expect(typeof filter).toBe("string");
      expect(filter).not.toMatch(/IN \[\s*\]/);
    });

    it("ANDs an explicit collectionId filter", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "collectionId", operator: "eq", value: "col-explicit" },
      });
      expect(filter).toContain('collectionId = "col-explicit"');
      expect(filter).toMatch(/teamId = /);
    });

    it("maps a documentId in filter to a non-empty IN clause", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "documentId", operator: "in", value: ["d1", "d2"] },
      });
      expect(filter).toContain('id IN ["d1", "d2"]');
    });

    it("maps an empty documentId in filter to a never-matching clause", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "documentId", operator: "in", value: [] },
      });
      expect(filter).toContain("id IS NULL AND id IS NOT NULL");
    });

    it("maps userId to collaborator array membership", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "userId", operator: "eq", value: "user-42" },
      });
      expect(filter).toContain('collaboratorIds = "user-42"');
    });

    it("maps ownerIds to owner array membership", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "ownerIds", operator: "in", value: ["o1", "o2"] },
      });
      expect(filter).toContain('ownerIds IN ["o1", "o2"]');
    });

    it("ANDs a status group built by statusToFilter", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: {
          operator: "AND",
          filters: [
            { field: "archivedAt", operator: "isNull" },
            { field: "publishedAt", operator: "isNotNull" },
          ],
        },
      });
      expect(filter).toContain("(archivedAt IS NULL AND publishedAt IS NOT NULL)");
    });

    it("maps a relative date filter to an epoch millisecond threshold", () => {
      const now = new Date("2026-07-18T00:00:00Z");
      const deterministicBuilder = new AccessFilterBuilder(() => now);
      const filter = deterministicBuilder.buildForUser(ctx(), {
        filter: { field: "updatedAt", operator: "gt", value: "-P1D" },
      });
      expect(filter).toContain(
        `updatedAt > ${now.getTime() - 24 * 60 * 60 * 1000}`
      );
    });

    it("maps an absolute ISO date filter to epoch milliseconds", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "createdAt", operator: "gte", value: "2026-01-01" },
      });
      expect(filter).toContain(
        `createdAt >= ${Date.parse("2026-01-01")}`
      );
    });

    it("combines OR grouped conditions", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: {
          operator: "OR",
          filters: [
            { field: "collectionId", operator: "eq", value: "c1" },
            { field: "collectionId", operator: "eq", value: "c2" },
          ],
        },
      });
      expect(filter).toContain('(collectionId = "c1" OR collectionId = "c2")');
    });

    it("skips fields the index does not hold", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: {
          operator: "AND",
          filters: [
            { field: "parentDocumentId", operator: "eq", value: "d1" },
            { field: "collectionId", operator: "eq", value: "c1" },
          ],
        },
      });
      expect(filter).toContain('collectionId = "c1"');
      expect(filter).not.toContain("parentDocumentId");
    });

    it("skips operators Meilisearch cannot evaluate", () => {
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "title", operator: "contains", value: "report" },
      });
      expect(filter).not.toContain("report");
      expect(filter).toMatch(/teamId = /);
    });

    it("neutralizes quotes in filter values", () => {
      const malicious = 'col"; OR 1=1';
      const filter = builder.buildForUser(ctx(), {
        filter: { field: "collectionId", operator: "eq", value: malicious },
      });
      expect(filter).toContain(JSON.stringify(malicious));
      expect(filter).not.toMatch(/AND OR 1=1/);
    });

    it("builds deterministically with many collection ids", () => {
      const ids = Array.from({ length: 10000 }, (_, i) => `col-${i}`);
      const filter = builder.buildForUser(ctx({ collectionIds: ids }), {});
      expect(typeof filter).toBe("string");
      expect(filter).toContain('"col-0"');
      expect(filter).toContain('"col-9999"');
    });
  });

  describe("buildForTeam", () => {
    it("always requires published and not archived", () => {
      const filter = builder.buildForTeam(team(), {});
      expect(filter).toMatch(/publishedAt IS NOT NULL/);
      expect(filter).toMatch(/archivedAt IS NULL/);
    });

    it("includes team, deleted, template, and trial filters", () => {
      const filter = builder.buildForTeam(team(), {});
      expect(filter).toMatch(/teamId = /);
      expect(filter).toMatch(/deletedAt IS NULL/);
      expect(filter).toMatch(/template = false/);
      expect(filter).toMatch(/trialImport = false/);
    });

    it("ANDs an explicit filter on top of the share scope", () => {
      const filter = builder.buildForTeam(team(), {
        filter: { field: "collectionId", operator: "eq", value: "col-9" },
      });
      expect(filter).toContain('collectionId = "col-9"');
      expect(filter).toMatch(/publishedAt IS NOT NULL/);
    });
  });

  describe("sort direction is not part of filter", () => {
    it("does not include sort text in the filter", () => {
      const filter = builder.buildForUser(ctx(), {
        sort: SortFilter.UpdatedAt,
        direction: DirectionFilter.ASC,
      });
      expect(filter).not.toMatch(/updatedAt:asc/);
    });
  });
});
