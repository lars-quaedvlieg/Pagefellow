// Pagefellow in the phone's Share menu (`share_target` in vite.config.ts): part of the service worker, which
// answers the form the phone sends. A sound goes into a cache, where the app finds it
// (src/recordings/shared-files.ts): so it's on the device, whatever happens to the connection or the app.
self.addEventListener("fetch", (event) => {
  const { method, url } = event.request;
  if (method === "POST" && new URL(url).pathname === "/.share") event.respondWith(takeShared(event.request));
});

async function takeShared(request) {
  try {
    const form = await request.formData();
    const cache = await caches.open("pagefellow-shared");
    for (const file of form.getAll("sound")) {
      const headers = { "X-Name": encodeURIComponent(file.name), "X-Made": String(file.lastModified) };
      await cache.put(`/.share/${crypto.randomUUID().replaceAll("-", "")}`, new Response(file, { headers }));
    }
    return Response.redirect("/", 303);
  } catch {
    const said = '<p>Pagefellow couldn\'t take that over: this device may be full. <a href="/">Open Pagefellow</a></p>';
    const page = `<!doctype html><meta name="viewport" content="width=device-width"><title>Pagefellow</title>${said}`;
    return new Response(page, { status: 507, headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
}
