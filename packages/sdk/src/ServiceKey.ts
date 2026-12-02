declare const serviceType: unique symbol;

/** 能力契约的稳定字符串 ID。 */
export type CapabilityKey = string;

export type ServiceKey<T> = CapabilityKey & Readonly<{
  /** 只供 TypeScript 关联能力接口，不存在于运行时。 */
  [serviceType]?: (value: T) => T;
}>;

/** 将公开能力 ID 与接口类型关联，运行时返回原字符串。 */
export function createServiceKey<T>(id: string): ServiceKey<T> {
  if (!id.trim()) throw new Error("Service key id cannot be empty.");
  return id;
}
