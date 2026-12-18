import { type WebRoute, type WebServerService } from './shared.ts';
/**
 * 在两个候选正文里挑一份能返回的：实时正文优先，其次任意年龄的旧缓存。
 *
 * 「200 但正文不是 JSON」与「拉取失败」的后果对用户是同一个 —— 代理注入的错误页、
 * 被截断的响应、空壳 200 都会走到这里。此时该给的是上次成功拿到的数据，
 * 而不是一整块打不开的空白（缓存的意义就在这里，见下方调用处的注释）。
 *
 * @returns 能返回的载荷与它的来源；两者都不可用时 null。
 */
export declare function pickCatalogBody(live: string | null, stale: string | null): {
    payload: unknown;
    fromLive: boolean;
} | null;
export declare function profileDirectory(profile: string): string;
/** 读取安装进某 profile 的非官方依赖。 */
export declare function readInstalled(profile: string): Record<string, string>;
/** 读已装依赖实际落在磁盘上的仓库身份（`owner/repo`）：解析 node_modules/<name>/package.json
 *  的 repository 字段。已装 spec 可能是纯版本号（丢了仓库身份），但真实包元数据仍指向来源仓库，
 *  据此可区分「同名依赖其实是同一仓库的残留（应转 update）」还是「跨仓库包名冲突（应报错）」。
 *  读不到 / 解析不出返回 null（交给调用方按冲突处理）。 */
export declare function installedRepoOf(profile: string, name: string): string | null;
export declare function registerCatalogRoutes(webServer: WebServerService, profile: string): WebRoute[];
