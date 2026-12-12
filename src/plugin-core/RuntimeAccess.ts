/**
 * 每次激活独立管理 runtimeRequires 的访问期。调用者可能在停止前缓存服务或方法，
 * 所以取服务和实际调用都要检查状态。普通 requires 仍直接使用原服务。
 */
export class RuntimeAccess {
    private state: "activating" | "ready" | "stopping" = "activating";
    private readonly pending = new Set<Promise<unknown>>();
    private readonly views = new WeakMap<object, object>();
    private readonly originals = new WeakMap<object, object>();

    constructor(private readonly id: string) {}

    open(): void {
        this.state = "ready";
    }

    async close(): Promise<void> {
        this.state = "stopping";
        // 调用结果（包括业务异常）归调用方处理，停用只需等待它们结束。
        await Promise.allSettled(this.pending);
    }

    private check(key: string): void {
        if (this.state !== "ready") {
            throw new Error(`Plugin '${this.id}' cannot access runtime service '${key}' while ${this.state}.`);
        }
    }

    private track(result: unknown): unknown {
        if (result === null || (typeof result !== "object" && typeof result !== "function")) return result;
        if ("then" in result && typeof result.then === "function") {
            const task = Promise.resolve(result);
            this.pending.add(task);
            const done = () => this.pending.delete(task);
            void task.then(done, done);
        }
        // 链式方法返回 this 时，继续通过同一入口调用。普通业务返回值保持原样。
        return this.views.get(result) ?? result;
    }

    get<T>(key: string, read: () => T): T {
        this.check(key);
        return this.wrap(key, read()) as T;
    }

    private wrap(key: string, value: unknown): unknown {
        if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
        const cached = this.views.get(value);
        if (cached) return cached;

        // SDK 服务经常被 Object.freeze。用独立的代理目标，避免替换只读方法违反 Proxy 的约束。
        const view = typeof value === "function" ? new Proxy(value, {
            apply: (fn, receiver, args) => {
                this.check(key);
                return this.track(Reflect.apply(fn, this.originals.get(receiver) ?? receiver, args));
            },
            construct: (fn, args, newTarget) => {
                this.check(key);
                return Reflect.construct(fn, args, newTarget);
            },
        }) : new Proxy(Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value)), {
            get: (_, name) => {
                this.check(key);
                return this.wrap(key, Reflect.get(value, name));
            },
            set: (_, name, next) => {
                this.check(key);
                return Reflect.set(value, name, next);
            },
            has: (_, name) => Reflect.has(value, name),
            ownKeys: () => Reflect.ownKeys(value),
            getOwnPropertyDescriptor: (target, name) => {
                const descriptor = Reflect.getOwnPropertyDescriptor(value, name);
                // 数组目标自身的 length 不可配置，必须保持数据属性的形状。
                if (Array.isArray(target) && name === "length") return {...descriptor, writable: true};
                if (descriptor) return {configurable: true, enumerable: descriptor.enumerable, get: () => Reflect.get(view, name)};
            },
        });
        this.views.set(value, view);
        this.originals.set(view, value);
        return view;
    }
}
