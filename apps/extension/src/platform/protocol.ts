import { defineExtensionMessaging } from "@webext-core/messaging";

interface Protocol {
  targetChanged(windowId: number): void;
  ping(data: null): "pong" | undefined;
}

export const { sendMessage, onMessage } = defineExtensionMessaging<Protocol>();
