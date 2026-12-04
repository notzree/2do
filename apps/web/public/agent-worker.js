function fallbackNotification() {
  return self.registration.showNotification("2do", {
    body: "Open 2do to view updates.",
    tag: "2do-update",
    icon: "/icon-192.png",
    data: { url: new URL("/app", self.location.origin).href },
  });
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      if (!event.data) {
        await fallbackNotification();
        return;
      }
      let notice;
      try {
        notice = event.data.json();
      } catch {
        await fallbackNotification();
        return;
      }
      if (!notice || typeof notice !== "object" || typeof notice.id !== "string" || !notice.id) {
        await fallbackNotification();
        return;
      }
      const cache = await caches.open("2do-notification-device");
      const active = await cache.match("/.2do-push-scope");
      if (!active || typeof notice.scope !== "string" || (await active.text()) !== notice.scope) {
        await fallbackNotification();
        return;
      }
      const url = new URL("/app", self.location.origin);
      if (typeof notice.taskId === "string" && notice.taskId) url.searchParams.set("task", notice.taskId);
      if (!notice.test) url.searchParams.set("inbox", notice.id);
      await self.registration.showNotification(
        typeof notice.title === "string" && notice.title ? notice.title : "2do",
        {
          body: typeof notice.body === "string" ? notice.body : "",
          tag: typeof notice.tag === "string" && notice.tag ? notice.tag : notice.id,
          icon: "/icon-192.png",
          data: { url: url.href },
        },
      );
    })(),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification.data?.url;
  let url;
  try {
    url = new URL(typeof raw === "string" && raw ? raw : "/app", self.location.origin);
  } catch {
    url = new URL("/app", self.location.origin);
  }
  if (url.origin !== self.location.origin || url.pathname !== "/app") return;
  event.waitUntil(self.clients.openWindow(url.href));
});
