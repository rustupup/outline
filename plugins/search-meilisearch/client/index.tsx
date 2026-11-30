import { UserRole } from "@shared/types";
import { createLazyComponent } from "~/components/LazyLoad";
import { Hook, PluginManager } from "~/utils/PluginManager";
import config from "../plugin.json";
import Icon from "./Icon";

PluginManager.add([
  {
    ...config,
    name: "重建索引",
    type: Hook.Settings,
    value: {
      group: "Workspace",
      icon: Icon,
      description:
        "把数据库中的文档与集合全量重建到搜索引擎索引。新装或迁移后执行一次即可。",
      component: createLazyComponent(() => import("./Settings")),
      enabled: (_, user) => user.role === UserRole.Admin,
    },
  },
]);
