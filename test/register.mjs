// Test loader: sends the bare specifier 'obsidian' to the stub next to this file and gives the repository's
// extensionless relative imports their .ts. The pure tests need the second part, the picker test needs both.
import { register } from 'node:module';

register('./loader.mjs', import.meta.url);
