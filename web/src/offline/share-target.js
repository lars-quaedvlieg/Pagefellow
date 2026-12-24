// The app in the phone's Share menu (`share_target` in vite.config.ts): part of the service worker, which answers
// the form the phone sends. What's shared goes into a cache, where the app finds it: so it's on the device, whatever
// happens to the connection or the app. A sound is a recording (src/recordings/shared-files.ts); anything else, a link,
// text or files, waits for the person to say which page it's for (src/shared-in/store.ts). The build fills in the
// names between percent signs, from `src/brand.ts` (`names` in vite.config.ts).
self.addEventListener("fetch", (event) => {
  const { method, url } = event.request;
  if (method === "POST" && new URL(url).pathname === "/.share") event.respondWith(takeShared(event.request));
});

// A video that shares a sound's ending (.webm) comes as a sound: it's a file. Not .3gp, which old phones' recorders make
// and call a video.
const isSound = (file) => !file.type.startsWith("video/") || /\.3gp$/i.test(file.name);

const newAddress = () => `/.share/${crypto.randomUUID().replaceAll("-", "")}`;

async function takeShared(request) {
  try {
    const form = await request.formData();
    const sounds = form.getAll("sound").filter(isSound);
    for (const file of form.getAll("sound")) if (!isSound(file)) form.append("file", file);
    const cache = await caches.open("%SHORT_NAME%-shared");
    for (const file of sounds) {
      const headers = { "X-Name": encodeURIComponent(file.name), "X-Made": String(file.lastModified) };
      await cache.put(newAddress(), new Response(file, { headers }));
    }
    form.delete("sound");
    // The words that come with a sound alone are its name, or the like.
    const words = !sounds.length && ["title", "text", "url"].some((name) => form.get(name)?.trim());
    if (words || form.has("file")) {
      const waiting = await caches.open("%SHORT_NAME%-shared-in");
      await waiting.put(newAddress(), new Response(form, { headers: { "X-At": String(Date.now()) } }));
    }
    return Response.redirect("/", 303);
  } catch {
    const said = '<p>%NAME% couldn\'t take that over: this device may be full. <a href="/">Open %NAME%</a></p>';
    const page = `<!doctype html><meta name="viewport" content="width=device-width"><title>%NAME%</title>${said}`;
    return new Response(page, { status: 507, headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
}
