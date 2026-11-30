import type { JobOptions } from "bull";
import { Hour } from "@shared/utils/time";
import { BaseTask, TaskPriority } from "@server/queues/tasks/base/BaseTask";
import type {
  RebuildIndexOptions,
  RebuildIndexResult,
} from "../RebuildIndexService";
import { RebuildIndexService } from "../RebuildIndexService";

/**
 * Rebuilds the Meilisearch indexes in the background.
 *
 * Scheduled from the admin settings page so a long running rebuild does not
 * block the request that started it.
 */
export default class RebuildSearchIndexTask extends BaseTask<RebuildIndexOptions> {
  /**
   * Lower priority than user facing work, with a generous timeout as indexing
   * an entire workspace can take a while.
   */
  public get options(): JobOptions {
    return {
      ...super.options,
      priority: TaskPriority.Low,
      timeout: 6 * Hour.ms,
    };
  }

  /**
   * Run the rebuild.
   *
   * @param props the rebuild options.
   * @returns the number of records written and whether the indexes were swapped.
   */
  public async perform(
    props: RebuildIndexOptions
  ): Promise<RebuildIndexResult> {
    return new RebuildIndexService().rebuild(props);
  }
}
