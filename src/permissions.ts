import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { errorText } from "./types.ts";

// Narrow consumer view of the fork's documented API. No permission verdicts or transport internals.
export interface DelegationService {
  connectDelegation(
    identity: {
      parentSessionId: string;
      childSessionId: string;
      agentName: string;
      childCwd: string;
    },
    options: { signal: AbortSignal },
  ): Promise<{
    capability: string;
    parentSessionId: string;
    childSessionId: string;
  }>;
  subscribeDelegatedWaits(listener: (pending: readonly unknown[]) => void): () => void;
}
export interface PermissionProvider {
  getPermissionsService(sessionId: string): DelegationService | undefined;
}
export async function loadPermissionProvider(): Promise<PermissionProvider> {
  const name = "@gotgenes/pi-permission-system";
  const provider = await import(name);
  if (typeof provider.getPermissionsService !== "function")
    throw new Error("pi-permission-system public consumer API is unavailable");
  return provider;
}
/** The documented startup/ready-event recipe; provider owns discovery, requests and teardown. */
export function permissionBinding(
  pi: ExtensionAPI,
  identity: { parentSessionId: string; agentName: string },
  callbacks: {
    initializing: () => void;
    ready: () => void;
    waiting: (active: boolean) => void;
    failed: (error: string) => void;
  },
  load = loadPermissionProvider,
) {
  let ctx: ExtensionContext | undefined;
  let current: DelegationService | undefined;
  let attempt: AbortController | undefined;
  let unsubscribeWait: (() => void) | undefined;
  const lifetime = new AbortController();
  function reconcile(): void {
    void load()
      .then((provider) => {
        if (lifetime.signal.aborted || !ctx) return;
        const next = provider.getPermissionsService(ctx.sessionManager.getSessionId());
        if (next === current) return;
        attempt?.abort();
        unsubscribeWait?.();
        unsubscribeWait = undefined;
        callbacks.waiting(false);
        current = next;
        callbacks.initializing();
        if (!next) return; // Publication can follow our session_start.
        if (typeof next.connectDelegation !== "function" || typeof next.subscribeDelegatedWaits !== "function")
          throw new Error(
            "pi-permission-system lacks interactive-delegation-v1; load the documented fork in both processes",
          );
        const controller = new AbortController();
        attempt = controller;
        const childSessionId = ctx.sessionManager.getSessionId();
        void next
          .connectDelegation({ ...identity, childSessionId, childCwd: ctx.cwd }, { signal: controller.signal })
          .then((ack) => {
            if (lifetime.signal.aborted || controller.signal.aborted || current !== next) return;
            if (
              ack.capability !== "interactive-delegation-v1" ||
              ack.parentSessionId !== identity.parentSessionId ||
              ack.childSessionId !== childSessionId
            )
              throw new Error("pi-permission-system returned an invalid delegation acknowledgement");
            unsubscribeWait = next.subscribeDelegatedWaits((pending) => callbacks.waiting(pending.length > 0));
            callbacks.ready();
          })
          .catch((error) => {
            if (!lifetime.signal.aborted && !controller.signal.aborted && current === next)
              callbacks.failed(errorText(error));
          });
      })
      .catch((error) => {
        if (!lifetime.signal.aborted) callbacks.failed(errorText(error));
      });
  }
  const unsubscribeReady = pi.events.on("permissions:ready", reconcile);
  return {
    start(context: ExtensionContext) {
      ctx = context;
      reconcile();
    },
    dispose() {
      lifetime.abort();
      ctx = undefined;
      current = undefined;
      attempt?.abort();
      unsubscribeReady();
      unsubscribeWait?.();
      callbacks.waiting(false);
    },
  };
}
