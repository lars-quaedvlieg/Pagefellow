/** How long to wait before the next try at reaching Pagefellow, after `failed` tries: 1 s, doubling each time, at most `most` ms. */
export const retryDelay = (failed: number, most: number) => Math.min(most, 1000 * 2 ** failed);
