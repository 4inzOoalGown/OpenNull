export * from './types.js';
export { ghosteryFactory, hasWellFormedArguments, preprocessorConditionHolds } from './ghostery.js';
import { ghosteryFactory } from './ghostery.js';
import type { EngineFactory } from './types.js';

/** Single switch point for exchanging the filter engine. */
export const engineFactory: EngineFactory = ghosteryFactory;
