import { UserRole } from "@shared/types";
import { createLazyComponent } from "~/components/LazyLoad";
import { Hook, PluginManager } from "~/utils/PluginManager";
import config from "../plugin.json";
import Icon from "./Icon";

PluginManager.add([
  {
    ...config,
    name: "Search index",
    type: Hook.Settings,
    value: {
      group: "Workspace",
      icon: Icon,
      description:
        "Rebuild the full-text search index from the database. Run this once after installing or migrating the workspace.",
      component: createLazyComponent(() => import("./Settings")),
      enabled: (_, user) => user.role === UserRole.Admin,
    },
  },
]);
