import { defineExtensionMessaging } from "@webext-core/messaging";

interface Protocol {
  targetChanged(windowId: number): void;
}

export const { sendMessage, onMessage } = defineExtensionMessaging<Protocol>();
