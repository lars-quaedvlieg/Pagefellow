/** The id of the recording a page's player has (`/.recordings/<id>.ogg`). */
export const idOf = (src: string) => /\/([a-z0-9]+)\.ogg$/.exec(src)![1];
