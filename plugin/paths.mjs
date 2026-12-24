/**
 * plugin/paths.mjs —— 兼容出口。实现已下沉到 SDK 独立半：
 * `@morning-start/dsh-context-forge-sdk/infra/paths.mjs`（第三方可独立使用同一份路径/配置读写）。
 * 宿主适配层保留这个文件只为不破坏已有导入；新代码请直接用 SDK。
 */
export * from "@morning-start/dsh-context-forge-sdk/infra/paths.mjs";
