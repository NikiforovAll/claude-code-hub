import { inList, root } from './api.mjs';

await import(root && !inList ? './main.mjs' : './start.mjs');
