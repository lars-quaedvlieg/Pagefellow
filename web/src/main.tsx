import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { getMe, problemOf, type Me } from "./api";
import App from "./App";
import { hubChanges } from "./changes";
import "./index.css";
import { MeProvider } from "./me";
import { Drafts } from "./offline/drafts";
import { registerServiceWorker } from "./offline/service-worker";
import { startSyncing } from "./offline/sync";
import { keepNotifying, offerNotifications } from "./notifications";
import { startSendingKept } from "./recordings/recorder";
import { noteOpenedToRecord } from "./recordings/shortcut";
import "./theme";

/**
 * Who's using Pagefellow comes first: a guest never sees the person's controls, not even for a moment.
 * The person's app keeps Pagefellow on the device and works offline (`offline/`): without a
 * connection it starts from what the device kept.
 */
async function start(): Promise<Me> {
  await Drafts.load(); // edits kept on this device, before any editor opens
  hubChanges.open(); // before anything is loaded: a change while the app starts would be missed
  const me = await getMe();
  if (!me.guest) {
    registerServiceWorker();
    void startSyncing();
    if (me.recordings) startSendingKept();
    if (me.notifications) {
      void keepNotifying(me.notifications);
      offerNotifications(me.notifications);
    }
  }
  return me;
}

noteOpenedToRecord(); // before the app reads the address: `/.record` is Home, recording

let starting: Promise<Me> | null = null;
const startOnce = () => (starting ??= start()); // once, though development's StrictMode runs effects twice

function Root() {
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    startOnce().then(setMe, (error) => setProblem(problemOf(error)));
  }, []);
  if (problem)
    return (
      <main className="grid min-h-svh place-items-center p-6 text-center text-sm text-muted-foreground">
        <p className="max-w-sm">
          {problem}
          <br />
          This device has nothing of Pagefellow kept yet: open it once with a connection.
        </p>
      </main>
    );
  if (!me) return null;
  return (
    <MeProvider value={me}>
      <App />
    </MeProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
