/** 1-based line numbers of !important declarations in a stylesheet; comments are skipped. */
export function findImportant(css: string): number[];
