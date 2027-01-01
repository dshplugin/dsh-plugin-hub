import type { HubSettings } from './settings.ts';
export interface ProxyEndpoint {
    host: string;
    port: number;
}
export interface ProxyDetection {
    /** 代理地址是否能解析出 host:port */
    supported: boolean;
    /** 端口是否有人监听（地址解析失败时为 false） */
    available: boolean;
    /** TCP 建连耗时（毫秒）；地址解析失败为 null */
    latencyMs: number | null;
    /** 失败原因：timeout / 错误码（ECONNREFUSED 等）/ invalid */
    error: string | null;
    /** 结果产生时间（毫秒时间戳） */
    checkedAt: number;
    /** 是否直接来自缓存（没有重新探测） */
    cached: boolean;
}
/** 统一代理决策：实际用哪个代理（空串 = 明确直连），以及为什么。 */
export interface ProxyRoute {
    /** 实际使用的代理地址；空串 = 直连（调用方会清掉从宿主继承的代理环境变量） */
    proxy: string;
    /** settings=手填代理；auto-direct=手填代理侦测到未开启而直连；system/env/none=未手填时跟随系统/环境/直连 */
    source: 'settings' | 'auto-direct' | 'system' | 'env' | 'none';
    /** 手填代理的侦测结果（仅在设置里填了代理且启用自动侦测时有值） */
    detected: ProxyDetection | null;
}
/**
 * 从设置里的代理地址解析出 host:port。
 * 支持 `127.0.0.1:7890`、`http://127.0.0.1:7890`、`socks5://[::1]:1080` 等写法；
 * 解析不出返回 null（调用方按原样使用该地址，不擅自改走直连）。
 */
export declare function parseProxyEndpoint(proxy: string): ProxyEndpoint | null;
/** 设置变更 / 手动重测时清空缓存，下一次请求重新探测。 */
export declare function clearProxyDetectionCache(): void;
/**
 * 侦测代理端口是否在监听。
 * - 默认走缓存：在线结果 30s、离线结果 8s；
 * - force=true 跳过缓存强制重测；
 * - 同一地址并发调用共享同一次 TCP 探测，避免重复建连。
 */
export declare function detectProxy(proxy: string, options?: {
    force?: boolean;
    timeoutMs?: number;
}): Promise<ProxyDetection>;
/**
 * 解析本次请求实际使用的代理：
 * - 设置里填了代理：开启自动侦测（autoDetectProxy=true）时先侦测该地址是否在监听，
 *   在监听就用它，没监听就自动直连；自动侦测关闭（默认）时与旧行为一致，始终使用手填代理；
 * - 设置里没填代理：维持原有优先级 —— 系统代理 → 环境变量 HTTPS_PROXY → 直连。
 */
export declare function resolveProxyRoute(settings: Pick<HubSettings, 'proxy' | 'autoDetectProxy'>): Promise<ProxyRoute>;
/** resolveProxyRoute 的简写：只要最终代理地址（空串 = 直连）。 */
export declare function resolveProxy(settings: Pick<HubSettings, 'proxy' | 'autoDetectProxy'>): Promise<string>;
