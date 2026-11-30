import Router from "@koa/router";
import { UserRole } from "@shared/types";
import env from "@server/env";
import { ValidationError } from "@server/errors";
import auth from "@server/middlewares/authentication";
import { taskQueue } from "@server/queues";
import type { Context } from "@server/types";
import type { RebuildIndexResult } from "../RebuildIndexService";
import RebuildSearchIndexTask from "../tasks/RebuildSearchIndexTask";

/**
 * The id of the queue job that rebuilds the search index. A single job is
 * kept so that repeated clicks cannot start concurrent rebuilds.
 */
export const RebuildJobId = "search-index-rebuild";

/**
 * The state of the index rebuild as presented to the client.
 */
export interface RebuildStatus {
  /** Whether the active search provider supports a rebuild. */
  enabled: boolean;
  /** The current state of the rebuild job. */
  state: "idle" | "waiting" | "running" | "completed" | "failed";
  /** When the current or last rebuild started. */
  startedAt?: string;
  /** When the current or last rebuild finished. */
  finishedAt?: string;
  /** The number of documents written, once finished. */
  documents?: number;
  /** The number of collections written, once finished. */
  collections?: number;
  /** Why the last rebuild failed, if it did. */
  error?: string;
}

const router = new Router();

/**
 * Check whether a job result has the shape of a rebuild result.
 *
 * @param value the raw job result.
 * @returns true if the value can be presented as a rebuild result.
 */
function isRebuildResult(value: unknown): value is RebuildIndexResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "documents" in value &&
    "collections" in value
  );
}

/**
 * Read the current rebuild job from the queue and present its state.
 *
 * @returns the status of the rebuild.
 */
async function presentStatus(): Promise<RebuildStatus> {
  const enabled = env.SEARCH_PROVIDER === "meilisearch";
  const job = await taskQueue().getJob(RebuildJobId);

  if (!job) {
    return { enabled, state: "idle" };
  }

  const rawState = await job.getState();
  const startedAt =
    typeof job.processedOn === "number"
      ? new Date(job.processedOn).toISOString()
      : undefined;
  const finishedAt =
    typeof job.finishedOn === "number"
      ? new Date(job.finishedOn).toISOString()
      : undefined;

  switch (rawState) {
    case "active":
      return { enabled, state: "running", startedAt };
    case "completed": {
      const rawResult: unknown = job.returnvalue;
      const result = isRebuildResult(rawResult) ? rawResult : undefined;
      return {
        enabled,
        state: "completed",
        startedAt,
        finishedAt,
        documents: result?.documents,
        collections: result?.collections,
      };
    }
    case "failed":
      return {
        enabled,
        state: "failed",
        startedAt,
        finishedAt,
        error: job.failedReason,
      };
    default:
      return { enabled, state: "waiting", startedAt };
  }
}

router.post(
  "searchIndex.status",
  auth({ role: UserRole.Admin }),
  async (ctx: Context) => {
    ctx.body = await presentStatus();
  }
);

router.post(
  "searchIndex.rebuild",
  auth({ role: UserRole.Admin }),
  async (ctx: Context) => {
    if (env.SEARCH_PROVIDER !== "meilisearch") {
      throw ValidationError(
        "Rebuilding the search index requires SEARCH_PROVIDER to be set to meilisearch"
      );
    }

    const queue = taskQueue();
    const existing = await queue.getJob(RebuildJobId);

    if (existing) {
      const state = await existing.getState();

      // A finished job must be removed before a new one can take its id.
      if (state !== "completed" && state !== "failed") {
        ctx.body = await presentStatus();
        return;
      }

      await existing.remove();
    }

    await new RebuildSearchIndexTask().schedule({}, { jobId: RebuildJobId });
    ctx.body = await presentStatus();
  }
);

export default router;
