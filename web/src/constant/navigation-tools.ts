import { Blocks, Folder, Images, LayoutTemplate, LibraryBig, Settings } from "lucide-react";

export const navigationTools = [
    {
        slug: "canvas",
        label: "项目",
        icon: Folder,
        section: "创作空间",
    },
    {
        slug: "assets",
        label: "资产",
        icon: Images,
        section: "创作空间",
    },
    {
        slug: "templates",
        label: "模板",
        icon: LayoutTemplate,
        section: "创作空间",
    },
    {
        slug: "skills",
        label: "技能",
        icon: LibraryBig,
        section: "工作台管理",
    },
    {
        slug: "plugins",
        label: "插件",
        icon: Blocks,
        section: "工作台管理",
    },
    {
        slug: "settings",
        label: "设置",
        icon: Settings,
        section: "工作台管理",
    },
] as const;

export type NavigationToolSlug = (typeof navigationTools)[number]["slug"];
