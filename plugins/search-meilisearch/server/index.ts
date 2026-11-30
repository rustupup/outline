import { PluginManager, Hook } from "@server/utils/PluginManager";
import config from "../plugin.json";
import { MeilisearchSearchProvider } from "./MeilisearchSearchProvider";
import searchIndex from "./api/searchIndex";
import RebuildSearchIndexTask from "./tasks/RebuildSearchIndexTask";

const provider = new MeilisearchSearchProvider();

PluginManager.add([
  {
    ...config,
    type: Hook.SearchProvider,
    value: provider,
  },
  {
    ...config,
    type: Hook.API,
    value: searchIndex,
  },
  {
    type: Hook.Task,
    value: RebuildSearchIndexTask,
  },
]);
