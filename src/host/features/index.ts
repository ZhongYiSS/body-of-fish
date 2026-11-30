/**
 * 内置功能清单：加一个功能只在这里加一行。
 *
 * 这里不写逻辑，只做显式注册；真正的 start/stop 由 features/registry 的宿主负责。
 */
import type { FeatureSpec } from './registry';
import { probeFeature } from './probe';

export const builtinFeatures: readonly FeatureSpec[] = [
  probeFeature,
];
