import "../../src/platform/zod-jitless";
import { browser } from "wxt/browser";
import { listenNetwork } from "../../src/network/devtools";

listenNetwork(browser.devtools);
