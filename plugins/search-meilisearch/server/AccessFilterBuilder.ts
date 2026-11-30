import type {
  Filter,
  FilterCondition,
  FilterGroup,
  FilterValue,
} from "@shared/helpers/FilterHelper";
import { isISO8601Duration } from "@shared/utils/date";
import Logger from "@server/logging/Logger";
import type Team from "@server/models/Team";
import type { SearchOptions } from "@server/utils/BaseSearchProvider";

/**
 * User access context used to build the Meilisearch authorization filter.
 * Loaded in parallel from `user.collectionIds()` and `user.groupIds()` at
 * query time.
 */
export interface UserAccessContext {
  /** The team the user belongs to. */
  teamId: string;
  /** The user performing the search. */
  userId: string;
  /** Collections the user can access. */
  collectionIds: string[];
  /** Groups the user belongs to. */
  groupIds: string[];
}

/**
 * Document filter fields mapped to the index attribute that holds them.
 * Fields that are not indexed are omitted here and skipped when encountered.
 */
const DocumentAttributeByField: Record<string, string> = {
  collectionId: "collectionId",
  createdById: "createdById",
  userId: "collaboratorIds",
  ownerIds: "ownerIds",
  documentId: "id",
  title: "title",
  createdAt: "createdAt",
  updatedAt: "updatedAt",
  publishedAt: "publishedAt",
  archivedAt: "archivedAt",
  deletedAt: "deletedAt",
};

/** Index attributes stored as epoch milliseconds. */
const TimestampAttributes = new Set([
  "createdAt",
  "updatedAt",
  "publishedAt",
  "archivedAt",
  "deletedAt",
]);

/** A clause that never matches, used for an empty `in` filter. */
const EmptyClause = "id IS NULL AND id IS NOT NULL";

/**
 * Quote a string literal for use in a Meilisearch filter expression using
 * JSON.stringify. This neutralizes quotes, backslashes, and other characters
 * that could break out of the literal.
 *
 * @param value - the raw string to quote.
 * @returns the quoted, escaped literal.
 */
function quote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Format an `IN [...]` clause for an attribute.
 *
 * @param attribute - the filterable attribute name.
 * @param values - the allowed values.
 * @returns the `attribute IN [...]` clause, or a never-matching clause when empty.
 */
export function inListClause(attribute: string, values: string[]): string {
  if (values.length === 0) {
    return EmptyClause;
  }

  return `${attribute} IN [${values.map(quote).join(", ")}]`;
}

/**
 * Deduplicate and sort an id array for deterministic filter output. Returns
 * the original array reference when empty so callers can detect emptiness
 * without allocating.
 *
 * @param ids - the id array to normalize.
 * @returns a sorted, de-duplicated copy, or the empty input.
 */
function normalizeIds(ids: string[]): string[] {
  if (ids.length === 0) {
    return ids;
  }

  return Array.from(new Set(ids)).sort();
}

/**
 * Check whether a filter node is a group rather than a single condition.
 *
 * @param filter - the filter node.
 * @returns true if the node combines nested filters.
 */
function isGroup(filter: Filter): filter is FilterGroup {
  return "filters" in filter;
}

/**
 * Convert an ISO 8601 duration such as `-P1W` into an absolute date relative
 * to the given clock. Only the year, month, week, and day components are
 * supported, which covers the relative filters used by the API.
 *
 * @param duration - the signed ISO 8601 duration.
 * @param now - the clock the duration is relative to.
 * @returns the resulting date, or undefined when the duration is unsupported.
 */
function dateFromDuration(duration: string, now: Date): Date | undefined {
  const match = /^(-)?P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/.exec(
    duration
  );

  if (!match) {
    return undefined;
  }

  const sign = match[1] === "-" ? -1 : 1;
  const years = Number(match[2] ?? 0);
  const months = Number(match[3] ?? 0);
  const weeks = Number(match[4] ?? 0);
  const days = Number(match[5] ?? 0);

  const result = new Date(now);
  result.setUTCFullYear(result.getUTCFullYear() + sign * years);
  result.setUTCMonth(result.getUTCMonth() + sign * months);
  result.setUTCDate(result.getUTCDate() + sign * (weeks * 7 + days));
  return result;
}

/**
 * Convert a filter value for a timestamp attribute into epoch milliseconds.
 *
 * @param value - the filter value, an ISO date or an ISO 8601 duration.
 * @param now - the clock relative durations are resolved against.
 * @returns the epoch milliseconds, or undefined when the value is invalid.
 */
function toEpoch(value: string, now: Date): number | undefined {
  if (isISO8601Duration(value)) {
    return dateFromDuration(value, now)?.getTime();
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Build the Meilisearch filter expression for a user-scoped search.
 *
 * The filter always enforces team scope, excludes deleted/template/trial
 * documents, and gates access via collection membership, direct user/group
 * membership, or own uncollected drafts. The API filter tree is translated and
 * ANDed onto the authorization clause.
 */
export class AccessFilterBuilder {
  /**
   * @param now - clock used to calculate date filter thresholds.
   */
  public constructor(private readonly now: () => Date = () => new Date()) {}

  /**
   * Build the filter for a user search.
   *
   * @param access - the user's access context.
   * @param options - the search options.
   * @returns a Meilisearch filter string.
   */
  public buildForUser(
    access: UserAccessContext,
    options: SearchOptions
  ): string {
    const clauses: string[] = [];

    clauses.push(`teamId = ${quote(access.teamId)}`);
    clauses.push("deletedAt IS NULL");
    clauses.push("template = false");
    clauses.push("trialImport = false");

    // Authorization OR group: collection OR direct user OR direct group OR
    // own uncollected draft. Each branch is only emitted when it can match.
    const orBranches: string[] = [];

    if (access.collectionIds.length > 0) {
      orBranches.push(
        inListClause("collectionId", normalizeIds(access.collectionIds))
      );
    }

    orBranches.push(`directUserIds = ${quote(access.userId)}`);

    if (access.groupIds.length > 0) {
      orBranches.push(
        inListClause("directGroupIds", normalizeIds(access.groupIds))
      );
    }

    orBranches.push(
      `(collectionId IS NULL AND createdById = ${quote(access.userId)} AND publishedAt IS NULL)`
    );

    clauses.push(`(${orBranches.join(" OR ")})`);

    const filterClause = this.buildFilterClause(options.filter, this.now());
    if (filterClause) {
      clauses.push(filterClause);
    }

    return clauses.join(" AND ");
  }

  /**
   * Build the filter for a team-scoped (share) search. Team searches always
   * require published, non-archived documents.
   *
   * @param team - the team to search within.
   * @param options - the search options.
   * @returns a Meilisearch filter string.
   */
  public buildForTeam(team: Team, options: SearchOptions): string {
    const clauses: string[] = [];

    clauses.push(`teamId = ${quote(team.id)}`);
    clauses.push("deletedAt IS NULL");
    clauses.push("template = false");
    clauses.push("trialImport = false");
    clauses.push("publishedAt IS NOT NULL");
    clauses.push("archivedAt IS NULL");

    const filterClause = this.buildFilterClause(options.filter, this.now());
    if (filterClause) {
      clauses.push(filterClause);
    }

    return clauses.join(" AND ");
  }

  /**
   * Translate an API filter tree into a Meilisearch filter expression.
   *
   * Conditions the index cannot evaluate, such as substring matches, are
   * skipped with a warning rather than failing the search.
   *
   * @param filter - the API filter, when one was requested.
   * @param now - the clock relative durations are resolved against.
   * @returns the filter expression, or undefined when nothing applies.
   */
  private buildFilterClause(
    filter: Filter | undefined,
    now: Date
  ): string | undefined {
    if (!filter) {
      return undefined;
    }

    return isGroup(filter)
      ? this.buildGroup(filter, now)
      : this.buildCondition(filter, now);
  }

  /**
   * Translate a group of filters, combining the parts that could be
   * translated.
   *
   * @param group - the group to translate.
   * @param now - the clock relative durations are resolved against.
   * @returns the combined expression, or undefined when no part applies.
   */
  private buildGroup(group: FilterGroup, now: Date): string | undefined {
    const parts = group.filters
      .map((filter) =>
        isGroup(filter)
          ? this.buildGroup(filter, now)
          : this.buildCondition(filter, now)
      )
      .filter((part): part is string => Boolean(part));

    if (parts.length === 0) {
      return undefined;
    }

    if (parts.length === 1) {
      return parts[0];
    }

    return `(${parts.join(group.operator === "OR" ? " OR " : " AND ")})`;
  }

  /**
   * Translate a single filter condition.
   *
   * @param condition - the condition to translate.
   * @param now - the clock relative durations are resolved against.
   * @returns the expression, or undefined when it cannot be evaluated.
   */
  private buildCondition(
    condition: FilterCondition,
    now: Date
  ): string | undefined {
    const attribute = DocumentAttributeByField[condition.field];

    if (!attribute) {
      Logger.warn(
        "plugins",
        `Search filter field "${condition.field}" is not indexed by Meilisearch, ignoring`
      );
      return undefined;
    }

    const { operator, value } = condition;

    switch (operator) {
      case "isNull":
        return `${attribute} IS NULL`;
      case "isNotNull":
        return `${attribute} IS NOT NULL`;
      case "eq":
      case "neq": {
        if (value === undefined || Array.isArray(value)) {
          return undefined;
        }

        const literal = this.toLiteral(attribute, value, now);
        if (!literal) {
          return undefined;
        }

        return `${attribute} ${operator === "eq" ? "=" : "!="} ${literal}`;
      }
      case "in":
      case "notIn": {
        if (!Array.isArray(value)) {
          return undefined;
        }

        const literals = value
          .map((item) => this.toLiteral(attribute, item, now))
          .filter((item): item is string => Boolean(item));

        if (literals.length === 0) {
          return operator === "in" ? EmptyClause : undefined;
        }

        return `${attribute} ${
          operator === "in" ? "IN" : "NOT IN"
        } [${literals.join(", ")}]`;
      }
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        if (value === undefined || Array.isArray(value)) {
          return undefined;
        }

        const literal = this.toLiteral(attribute, value, now);
        if (!literal) {
          return undefined;
        }

        const symbol = {
          gt: ">",
          gte: ">=",
          lt: "<",
          lte: "<=",
        }[operator];

        return `${attribute} ${symbol} ${literal}`;
      }
      default:
        Logger.warn(
          "plugins",
          `Search filter operator "${operator}" is not supported by Meilisearch, ignoring`
        );
        return undefined;
    }
  }

  /**
   * Render a filter value as a Meilisearch literal, converting dates to the
   * epoch milliseconds stored in the index.
   *
   * @param attribute - the index attribute the value is compared against.
   * @param value - the filter value.
   * @param now - the clock relative durations are resolved against.
   * @returns the literal, or undefined when the value cannot be rendered.
   */
  private toLiteral(
    attribute: string,
    value: FilterValue,
    now: Date
  ): string | undefined {
    if (TimestampAttributes.has(attribute)) {
      if (typeof value === "number") {
        return String(value);
      }

      if (typeof value === "string") {
        const epoch = toEpoch(value, now);
        return epoch === undefined ? undefined : String(epoch);
      }

      return undefined;
    }

    if (typeof value === "string") {
      return quote(value);
    }

    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }

    return undefined;
  }
}
